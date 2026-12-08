// How reliably the pipeline runs, workflow by workflow.
//
// Two questions, kept apart because they answer to different things:
//
//   Did it work?     - the conclusion of every completed run in the window.
//   Did it work
//   without help?    - `run_attempt === 1 && success`, or a success on the
//                      attempt an automatic re-run makes when that re-run
//                      started it. Only meaningful on retrieve, transform and
//                      match. The `nick-fields/retry` wrappers inside their
//                      jobs retry *within* a step; transform has no
//                      auto-rerun workflow, so `run_attempt` only goes past 1
//                      there because a person clicked re-run. Retrieve and
//                      match do (`autoRerun` in lib/workflows.mjs), and their
//                      attempt is told from a person's by `triggering_actor`. The rest
//                      carry rerun-on-failure workflows or
//                      `cancel-in-progress`, where a later attempt says nothing
//                      about whether anyone was involved.
//
// Duration averages first-attempt successes only. GitHub rewrites
// `run_started_at` to the latest attempt when a run is re-run, so a retried
// run's elapsed time doesn't describe anything real - most of the gap is time
// spent waiting for someone to notice.
//
// An automatic re-run is the exception: its gap is set by the re-run workflow,
// not by anyone noticing, so the runs it recovered get a figure of their own -
// time to release, attempt 1's start to the run's end. That one is wall-clock,
// not execution: the point is how long the release took to arrive, and the
// re-run's wait is part of that. It is kept apart from duration, which answers
// how long a run takes.
//
// And duration means *execution*, measured across the jobs that actually ran,
// not `updated_at - run_started_at`. That subtraction includes time queued for
// a runner: one data-diffed run waited 53 minutes and then built in 2m20s, and
// reporting 55 minutes as its build time says something false about the build.
// Queue wait is reported alongside, because it is worth knowing - it just
// answers a question about runner availability rather than about this flow.
//
// This mirrors the reasoning in data-analysed/scripts/workflow-run-stats.js,
// which writes the README badges from the same API. The site is the place that
// shows the runs behind the badge.

import {
  groupBy,
  londonDay,
  mean,
  median,
  percentile,
  rate,
  round,
} from "./stats.mjs";

// Bands for the unassisted percentage, chosen so that "needs a hand more than
// once a week" stops being green. Same thresholds as the badges.
const GOOD_PERCENT = 0.9;
const OK_PERCENT = 0.75;

// How far short of the window a flow's runs may start before the page says so.
// Every flow here runs at least daily, so a window that is full reaches back
// to within a day of its start; two days allows for a quiet day at the edge.
const HISTORY_SLACK_DAYS = 2;

// True when a run succeeded on the attempt the flow's automatic re-run makes,
// and that re-run started it. A run on that attempt with no record of who
// started it can't be told either way, and throws rather than being guessed.
function isAutoRecovered(run, autoRerun) {
  if (!autoRerun) return false;
  if (run.conclusion !== "success" || run.attempt !== autoRerun.attempt) {
    return false;
  }
  if (!run.triggeredBy) {
    throw new Error(
      `Run ${run.id} (attempt ${run.attempt}) has no triggeredBy - cannot tell an automatic re-run from a person's. Re-fetch the runs.`,
    );
  }
  return run.triggeredBy === autoRerun.actor;
}

function timeToRelease(run) {
  if (!run.firstAttemptStartedAt) {
    throw new Error(
      `Run ${run.id} was recovered by an automatic re-run but has no firstAttemptStartedAt.`,
    );
  }
  return Date.parse(run.updatedAt) - Date.parse(run.firstAttemptStartedAt);
}

export function statusFor(value) {
  if (value >= GOOD_PERCENT) return "good";
  if (value >= OK_PERCENT) return "warning";
  return "critical";
}

// `executionMs` is collected per run from its jobs. A run whose jobs all
// skipped has none, and is left out of the duration figures rather than
// counted as instantaneous.
const executionOf = (run) => run.executionMs;
const queueOf = (run) => run.queuedMs;

function spread(values) {
  const present = values.filter((value) => typeof value === "number");
  if (!present.length) {
    return { count: 0, meanMs: null, medianMs: null, p90Ms: null, maxMs: null };
  }
  return {
    count: present.length,
    meanMs: Math.round(mean(present)),
    medianMs: Math.round(percentile(present, 0.5)),
    p90Ms: Math.round(percentile(present, 0.9)),
    maxMs: Math.max(...present),
  };
}

// Runners are named per worker - self-hosted-macos-3, self-hosted-pi4-5 - and
// the workers on one machine share its network and its CPU, so they are read
// together. GitHub's own runners are numbered per job and have nothing in
// common with each other but being GitHub's.
export function runnerGroup(runner) {
  if (/^GitHub Actions \d+$/.test(runner)) return "github-hosted";
  return runner.replace(/^self-hosted-/, "").replace(/-\d+$/, "");
}

// How many of a job's earlier runs its latest is compared against.
const PREVIOUS_RUNS = 10;

// A job with no successful run in this long has been dropped from the flow.
const CURRENT_JOB_MS = 7 * 24 * 60 * 60 * 1000;

// How long each of a flow's jobs takes, by the machine that ran it.
//
// Per job rather than per run: a run lasts as long as its slowest job, so one
// machine slowing down barely moves it, and per job it shows plainly. Per
// machine because which machine picked a job up is down to which was free,
// and the same job can take twice as long on one as on another.
//
// Two views of each job. A daily median per machine, for the shape over the
// window. And its latest run against the mean of the `PREVIOUS_RUNS` before it
// on the same machine, for whether that run was in line - same machine, so a
// job that happened to land on the slower one isn't read as having slowed.
//
// Jobs dropped from the flow are left out altogether, and a machine that only
// ran those goes with them. "Recent" is measured back from the newest job here
// rather than from the clock: GitHub's run list intermittently answers from a
// stale index, months behind, and that must not read as every job being gone.
function runnerReport(runs) {
  const allExecutions = runs
    .flatMap((run) =>
      (run.jobs ?? []).map((job) => ({
        ...job,
        group: runnerGroup(job.runner),
        day: londonDay(job.startedAt),
        runUrl: run.url,
      })),
    )
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  if (!allExecutions.length) return null;

  const cutoff = Date.parse(allExecutions.at(-1).startedAt) - CURRENT_JOB_MS;
  // Sorted oldest first, so each job's entry ends up as its latest run.
  const lastRun = new Map(
    allExecutions.map((job) => [job.name, Date.parse(job.startedAt)]),
  );
  const executions = allExecutions.filter(
    (job) => lastRun.get(job.name) >= cutoff,
  );

  const groups = [...groupBy(executions, (job) => job.group)]
    .map(([key, jobs]) => ({
      key,
      runners: new Set(jobs.map((job) => job.runner)).size,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const days = [...new Set(executions.map((job) => job.day))].sort();

  const jobs = [...groupBy(executions, (job) => job.name)]
    .map(([name, jobRuns]) => {
      const daily = Object.fromEntries(
        groups
          .filter(({ key }) => jobRuns.some((job) => job.group === key))
          .map(({ key }) => [
            key,
            days.map((day) => {
              const onDay = jobRuns
                .filter((job) => job.group === key && job.day === day)
                .map((job) => job.ms);
              return onDay.length ? median(onDay) : null;
            }),
          ]),
      );

      const latest = jobRuns.at(-1);
      const previous = jobRuns
        .slice(0, -1)
        .filter((job) => job.group === latest.group)
        .slice(-PREVIOUS_RUNS)
        .map((job) => job.ms);

      return {
        name,
        daily,
        latest: {
          startedAt: latest.startedAt,
          ms: latest.ms,
          runner: latest.runner,
          group: latest.group,
          runUrl: latest.runUrl,
        },
        previous: previous.length
          ? { runs: previous.length, meanMs: Math.round(mean(previous)) }
          : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { groups, days, previousRuns: PREVIOUS_RUNS, jobs };
}

function withoutJobs(run) {
  const copy = { ...run };
  delete copy.jobs;
  return copy;
}

export default function buildPipelineReport(targets, runsByKey, meta) {
  const workflows = targets.map((target) => {
    const collected = runsByKey[target.key] ?? [];
    // Guarded no-ops are dropped entirely rather than counted as fast
    // successes - see `guardJob` in lib/workflows.mjs. Reported alongside the
    // window so the run count on the page is never a silent subset.
    const active = collected.filter((run) => !run.didNothing);
    const skippedNoOps = collected.length - active.length;
    // Superseded runs likewise - see `supersedesInFlight`. Only on flows that
    // cancel in flight: anywhere else a cancellation is a person or a timeout,
    // and that is worth counting against the flow.
    const runs = target.supersedesInFlight
      ? active.filter((run) => run.conclusion !== "cancelled")
      : active;
    const superseded = active.length - runs.length;
    // Nothing collected is not the same fact as nothing succeeded. `rate`
    // answers 0 for 0 of 0, and that zero rendered as "0% succeeded" in
    // critical red - a flow whose run history failed to come back reading as a
    // flow that failed every run. Every flow here runs at least daily, so an
    // empty window is a collection failure; the rates go null and the page
    // prints a dash. See `listWorkflowRuns` for what does the failing.
    const nothingCollected = runs.length === 0;

    // How many days the runs actually span, against the window they're
    // reported over. Counted over everything collected, no-ops included: they
    // are runs, and the question is how far back the record reaches. From
    // October to December 2026 GitHub deleted runs past 14 days and every
    // window here quietly held 14 days labelled 30 - see lib/run-history.mjs.
    // Said on the page whenever it happens again, for whatever reason.
    const oldest = collected.reduce(
      (min, run) => (min === null || run.startedAt < min ? run.startedAt : min),
      null,
    );
    const historyDays =
      oldest === null
        ? null
        : Math.max(
            (Date.parse(meta.collectedAt) - Date.parse(oldest)) / 86400000,
            0,
          );
    const shortHistory =
      historyDays !== null &&
      historyDays < meta.windowDays - HISTORY_SLACK_DAYS;
    const succeeded = runs.filter((run) => run.conclusion === "success");
    const firstAttemptSuccesses = succeeded.filter((run) => run.attempt === 1);
    const autoRecovered = succeeded.filter((run) =>
      isAutoRecovered(run, target.autoRerun),
    );
    const unassistedCount = firstAttemptSuccesses.length + autoRecovered.length;

    const failures = runs
      .filter(
        (run) => run.conclusion !== "success" && run.conclusion !== "skipped",
      )
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

    // Runs needing a person: either they ended badly, or they only succeeded on
    // a later attempt somebody triggered.
    const assisted = runs.filter(
      (run) =>
        run.conclusion !== "success" ||
        (run.attempt > 1 && !isAutoRecovered(run, target.autoRerun)),
    );

    const byDay = [...groupBy(runs, (run) => londonDay(run.startedAt))]
      .map(([date, dayRuns]) => {
        const dayFirstAttempt = dayRuns.filter(
          (run) => run.conclusion === "success" && run.attempt === 1,
        );
        const dayExecutions = dayFirstAttempt
          .map(executionOf)
          .filter((ms) => typeof ms === "number");
        return {
          date,
          runs: dayRuns.length,
          succeeded: dayRuns.filter((run) => run.conclusion === "success")
            .length,
          failed: dayRuns.filter(
            (run) =>
              run.conclusion !== "success" && run.conclusion !== "skipped",
          ).length,
          medianDurationMs: dayExecutions.length
            ? Math.round(percentile(dayExecutions, 0.5))
            : null,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    const conclusions = [...groupBy(runs, (run) => run.conclusion ?? "unknown")]
      .map(([conclusion, group]) => ({ conclusion, count: group.length }))
      .sort((a, b) => b.count - a.count);

    return {
      key: target.key,
      name: target.name,
      repo: target.repo,
      workflow: target.workflow,
      // Said on the page rather than assumed: where this column is absent, it
      // is absent because it would not have meant anything.
      reportsUnassisted: Boolean(target.unassisted),
      unassistedGap: target.unassistedGap ?? null,
      historyDays: historyDays === null ? null : Math.floor(historyDays),
      shortHistory,
      skippedNoOps,
      superseded,
      runs: runs.length,
      succeeded: succeeded.length,
      successRate: nothingCollected
        ? null
        : round(rate(succeeded.length, runs.length)),
      unassisted:
        target.unassisted && !nothingCollected ? unassistedCount : null,
      unassistedRate:
        target.unassisted && !nothingCollected
          ? round(rate(unassistedCount, runs.length))
          : null,
      // Null where the flow has no automatic re-run, so the page can tell "none
      // recovered" from "nothing to recover them".
      reportsAutoRerun: Boolean(target.autoRerun),
      autoRecovered: target.autoRerun ? autoRecovered.length : null,
      timeToReleaseAfterRerun: spread(autoRecovered.map(timeToRelease)),
      assistedRuns: assisted.length,
      // What the flow takes to run, jobs only.
      duration: spread(firstAttemptSuccesses.map(executionOf)),
      // How long runs waited for a runner. Taken over every completed run, not
      // just first-attempt successes: a run that queued for an hour and then
      // failed still waited an hour, and dropping it would hide exactly the
      // contention worth knowing about.
      queue: spread(runs.map(queueOf)),
      conclusions,
      byDay,
      // The per-run series the duration chart plots, oldest first. A run the
      // automatic re-run recovered sits among them with its time to release
      // in place of a duration: its execution is only the jobs attempt 2
      // re-ran, which would drag the line down, but leaving it out hides a
      // day that released without anyone. The page draws it as a marker.
      durationSeries: [
        ...firstAttemptSuccesses
          .filter((run) => typeof run.executionMs === "number")
          .map((run) => ({
            id: run.id,
            startedAt: run.startedAt,
            durationMs: run.executionMs,
            timeToReleaseMs: null,
            queuedMs: run.queuedMs,
          })),
        ...autoRecovered.map((run) => ({
          id: run.id,
          // Attempt 1's start: the run's own was moved to attempt 2's.
          startedAt: run.firstAttemptStartedAt ?? run.startedAt,
          durationMs: null,
          timeToReleaseMs: timeToRelease(run),
          queuedMs: run.queuedMs,
        })),
      ].sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
      byRunner: target.byRunner ? runnerReport(runs) : null,
      recentFailures: failures.slice(0, 12).map((run) => ({
        id: run.id,
        startedAt: run.startedAt,
        conclusion: run.conclusion,
        attempt: run.attempt,
        event: run.event,
        title: run.displayTitle,
        url: run.url,
      })),
      // Without its per-job durations, which the overview would otherwise
      // carry along for nothing.
      lastRun: runs.length
        ? withoutJobs(
            [...runs].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0],
          )
        : null,
    };
  });

  return {
    windowDays: meta.windowDays,
    collectedAt: meta.collectedAt,
    workflows,
  };
}
