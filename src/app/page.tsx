import Link from "next/link";
import Panel from "@/components/panel";
import PageHeader from "@/components/page-header";
import StatTile from "@/components/stat-tile";
import StatGrid from "@/components/stat-tile/grid";
import StatusPill from "@/components/status-pill";
import RelativeTime from "@/components/relative-time";
import { PipelineStrip } from "@/components/pipeline-live";
import Sparkline from "@/components/charts/sparkline";
import { overview } from "@/lib/reports";
import { cacheStatus, failureStatus, rateStatus } from "@/lib/status";
import {
  bytes,
  count,
  dateLabel,
  dateTimeLabel,
  duration,
  money,
  percent,
  signedPercent,
} from "@/lib/format";
import { KIND_LABEL, SOURCE_LABEL } from "./matching/labels";
import { OCCASION_LABEL } from "./occasions/labels";
import styles from "./page.module.scss";

export default function OverviewPage() {
  const {
    catalogue,
    llm,
    pipeline,
    health,
    bandwidth,
    accessibility,
    occasions,
    matched,
    movie404,
  } = overview;
  const builtAt = new Date(overview.fetchedAt);

  const unassisted = pipeline.workflows.filter(
    (workflow) => workflow.reportsUnassisted,
  );
  const worstUnassisted = unassisted.reduce(
    (worst, workflow) =>
      (workflow.unassistedRate ?? 1) < (worst.unassistedRate ?? 1)
        ? workflow
        : worst,
    unassisted[0],
  );

  return (
    <>
      <PageHeader
        title="Overview"
        meta={
          <>
            Built {dateTimeLabel(builtAt.toISOString())} from data-combined{" "}
            <span className="mono">{overview.release.combined.tag}</span>,
            generated{" "}
            <RelativeTime
              value={overview.dataGeneratedAt}
              builtAt={builtAt.getTime()}
            />
          </>
        }
      />

      <PipelineStrip />

      <h2 className={styles.sectionHeading}>Catalogue</h2>
      <StatGrid>
        <StatTile
          label="Film match rate"
          value={percent(catalogue.filmMatchRate, 1)}
          detail={`${count(catalogue.unmatchedFilms)} film listings unmatched. Shorts, talks and events are excluded — they have no film to match to.`}
          severity={rateStatus(catalogue.filmMatchRate)}
          href="/catalogue"
        />
        <StatTile
          label="Poster coverage"
          value={percent(catalogue.posterCoverage, 1)}
          detail="Of movies that matched. A matched movie with no poster renders as a blank on the site."
          severity={rateStatus(catalogue.posterCoverage)}
          href="/catalogue#coverage"
        />
        <StatTile
          label="Movies tracked"
          value={count(catalogue.movies)}
          detail={`Across ${count(catalogue.venues)} venues`}
          href="/catalogue"
        />
        <StatTile
          label="Upcoming performances"
          value={count(catalogue.upcomingPerformances)}
          detail="Still ahead of the build time"
        />
      </StatGrid>

      {llm && (
        <>
          <h2 className={styles.sectionHeading}>LLM usage</h2>
          <StatGrid>
            <StatTile
              label={`Spend on ${llm.latestDate}`}
              value={money(llm.latestCost)}
              detail={`Mean ${money(llm.meanCostPerDay)}/day over the window${
                llm.weekOnWeek === null
                  ? ""
                  : ` · ${signedPercent(llm.weekOnWeek)} week on week`
              }`}
              href="/llm-usage"
            />
            <StatTile
              label="Cache hit rate"
              value={percent(llm.latestCacheHitRate)}
              detail={
                llm.latestCacheHitRate === null
                  ? "Only the day's first run so far, which is always cold. Judged once a second run lands."
                  : "Runs after the day's first, which is always cold. A cold cache is what makes a day expensive."
              }
              severity={
                llm.latestCacheHitRate === null
                  ? undefined
                  : cacheStatus(llm.latestCacheHitRate)
              }
              href="/llm-usage"
            />
            <StatTile
              label={`${llm.projection.month} projected`}
              value={money(llm.projection.projected)}
              detail={`${money(llm.projection.spentSoFar)} over ${llm.projection.daysSoFar} of ${llm.projection.daysInMonth} days, at the current rate`}
              href="/llm-usage"
            />
            <div className={styles.sparkTile}>
              <span className={styles.sparkLabel}>Daily spend</span>
              <Sparkline
                values={llm.sparkline}
                label={`Daily LLM spend over ${llm.sparkline.length} days`}
                width={170}
                height={46}
                showGaps={false}
              />
              <span className={styles.sparkDetail}>
                {llm.sparkline.length} days to {llm.latestDate}
              </span>
            </div>
          </StatGrid>
        </>
      )}

      <h2 className={styles.sectionHeading}>Pipeline</h2>
      <Panel
        note={`Completed runs over the last ${pipeline.windowDays} days.`}
        flush
      >
        <div className={styles.scroll}>
          <table className={styles.flowTable}>
            <thead>
              <tr>
                <th>Flow</th>
                <th className={styles.right}>Runs</th>
                <th className={styles.right}>Succeeded</th>
                <th className={styles.right}>Unassisted</th>
                <th className={styles.right}>Median run</th>
                <th>Last run</th>
              </tr>
            </thead>
            <tbody>
              {pipeline.workflows.map((workflow) => (
                <tr key={workflow.key}>
                  <td>
                    <Link
                      href={`/pipeline#${workflow.key}`}
                      className={styles.flowName}
                    >
                      {workflow.name}
                    </Link>
                  </td>
                  {/* No runs collected is GitHub failing to answer, not a
                      flow that did nothing - see the pipeline page. */}
                  <td className={styles.right}>
                    {workflow.runs === 0 ? "—" : count(workflow.runs)}
                    {workflow.shortHistory && (
                      <span
                        className={styles.na}
                        title={`These runs reach back ${workflow.historyDays} days, not ${pipeline.windowDays} - see the pipeline page`}
                      >
                        {" "}
                        in {workflow.historyDays}d
                      </span>
                    )}
                  </td>
                  <td className={styles.right}>
                    {workflow.successRate === null ? (
                      <span
                        className={styles.na}
                        title="No run history came back from GitHub for this build"
                      >
                        —
                      </span>
                    ) : (
                      <StatusPill severity={rateStatus(workflow.successRate)}>
                        {percent(workflow.successRate)}
                      </StatusPill>
                    )}
                  </td>
                  <td className={styles.right}>
                    {workflow.reportsUnassisted &&
                    workflow.unassistedRate !== null ? (
                      <StatusPill
                        severity={rateStatus(workflow.unassistedRate)}
                      >
                        {percent(workflow.unassistedRate)}
                      </StatusPill>
                    ) : (
                      <span
                        className={styles.na}
                        title="A later attempt on this flow may be its own automation rather than a person, so first-attempt success can't be read as unaided"
                      >
                        {workflow.unassistedGap ?? "—"}
                      </span>
                    )}
                  </td>
                  <td className={styles.right}>
                    {duration(workflow.medianDurationMs)}
                  </td>
                  <td className={styles.lastRun}>
                    {workflow.lastRun ? (
                      <a
                        href={workflow.lastRun.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <RelativeTime
                          value={workflow.lastRun.startedAt}
                          builtAt={builtAt.getTime()}
                        />
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {health && (
        <>
          <h2 className={styles.sectionHeading}>Venue health</h2>
          <StatGrid>
            <StatTile
              label="Probe failure rate"
              value={percent(health.failureRate, 2)}
              detail={`${count(health.probes)} probes across ${health.venues} sources over ${health.days} days`}
              severity={failureStatus(health.failureRate)}
              href="/venues"
            />
            <StatTile
              label="Failing now"
              value={`${health.failingNow.length} / ${health.venuesProbedNow}`}
              detail={
                health.failingNow.length
                  ? health.failingNow.join(", ")
                  : "Every source answered its latest probe"
              }
              severity={health.failingNow.length ? "warning" : "good"}
              href="/venues"
            />
            {worstUnassisted && (
              <StatTile
                label="Least reliable flow"
                value={worstUnassisted.name}
                detail={`${percent(worstUnassisted.unassistedRate)} of runs finished without a person`}
                severity={rateStatus(worstUnassisted.unassistedRate)}
                href={`/pipeline#${worstUnassisted.key}`}
              />
            )}
          </StatGrid>
        </>
      )}

      {/* Single-tile sections, paired so each tile isn't stretched across
          the page. An absent section leaves its partner alone in the row. */}
      <div className={styles.pair}>
        <div>
          {accessibility && (
            <>
              <h2 className={styles.sectionHeading}>Accessibility</h2>
              <StatGrid>
                <StatTile
                  label="Tags fallen away"
                  value={count(accessibility.lost)}
                  detail={
                    accessibility.lost
                      ? `${accessibility.worst
                          .map(({ source }) => source)
                          .join(
                            ", ",
                          )}${accessibility.lost > accessibility.worst.length ? " and more" : ""} — a source that has stopped carrying a tag it used to`
                      : `Every tag is near its usual share across ${accessibility.sourcesMeasured} sources over ${accessibility.days} days`
                  }
                  severity={accessibility.lost ? "serious" : "good"}
                  severityLabel={accessibility.lost ? "Check" : undefined}
                  href="/accessibility"
                />
              </StatGrid>
            </>
          )}
        </div>
        <div>
          {occasions && (
            <>
              <h2 className={styles.sectionHeading}>Occasions</h2>
              <StatGrid>
                <StatTile
                  label="Occasions to check"
                  value={
                    occasions.flagsFrom
                      ? "—"
                      : count(occasions.lost + occasions.appeared)
                  }
                  detail={
                    occasions.flagsFrom
                      ? `Collecting history: flags start around ${dateLabel(occasions.flagsFrom)}`
                      : occasions.lost + occasions.appeared
                        ? `${occasions.worst
                            .map(
                              ({ source, occasion }) =>
                                `${source}: ${OCCASION_LABEL[occasion]}`,
                            )
                            .join(", ")}${
                            occasions.lost + occasions.appeared >
                            occasions.worst.length
                              ? " and more"
                              : ""
                          } — an occasion that has fallen away or newly appeared`
                        : `Every occasion is near its usual share across ${occasions.sourcesMeasured} sources over ${occasions.days} days`
                  }
                  severity={
                    occasions.flagsFrom
                      ? undefined
                      : occasions.lost
                        ? "serious"
                        : occasions.appeared
                          ? "warning"
                          : "good"
                  }
                  severityLabel={
                    !occasions.flagsFrom && occasions.lost + occasions.appeared
                      ? "Check"
                      : undefined
                  }
                  href="/occasions"
                />
              </StatGrid>
            </>
          )}
        </div>
      </div>

      <div className={styles.pair}>
        <div>
          {matched && (
            <>
              <h2 className={styles.sectionHeading}>Matching</h2>
              <StatGrid>
                <StatTile
                  label="Rating sources to check"
                  value={count(matched.flags.length)}
                  detail={
                    matched.flags.length
                      ? matched.flags
                          .map(
                            ({ source, kind }) =>
                              `${SOURCE_LABEL[source]}: ${KIND_LABEL[kind]}`,
                          )
                          .join(", ")
                      : `All ${matched.sources} sources matching and scoring as usual over ${matched.days} days`
                  }
                  severity={matched.flags.length ? "critical" : "good"}
                  severityLabel={matched.flags.length ? "Check" : undefined}
                  href="/matching"
                />
              </StatGrid>
            </>
          )}
        </div>
        <div>
          {movie404 && (
            <>
              <h2 className={styles.sectionHeading}>Film URLs</h2>
              <StatGrid>
                <StatTile
                  label="Lost film URLs to check"
                  value={count(movie404.review)}
                  detail={
                    movie404.lostFilms
                      ? `${count(movie404.lostFilms)} showing films left without a departed page`
                      : `Of ${count(movie404.lost)} that stopped being pages over ${count(movie404.deploys)} ${movie404.deploys === 1 ? "deploy" : "deploys"} in ${movie404.days} days; ${count(movie404.redirected)} now redirect`
                  }
                  severity={
                    movie404.lostFilms
                      ? "critical"
                      : movie404.review
                        ? "warning"
                        : "good"
                  }
                  severityLabel={movie404.lostFilms ? "Check" : undefined}
                  href="/film-urls"
                />
              </StatGrid>
            </>
          )}
        </div>
      </div>

      {bandwidth && (
        <>
          <h2 className={styles.sectionHeading}>Bandwidth</h2>
          <StatGrid>
            <StatTile
              label={
                bandwidth.latestComplete
                  ? `Used on ${dateLabel(`${bandwidth.latestComplete.date}T12:00:00Z`)}`
                  : "Latest full day"
              }
              value={bytes(bandwidth.latestComplete?.bytes)}
              detail={`Mean ${bytes(bandwidth.meanPerDay)}/day over the window`}
              href="/bandwidth"
            />
            <StatTile
              label="This cycle so far"
              value={bytes(bandwidth.cycle.soFar)}
              detail={`Day ${bandwidth.cycle.elapsed} of ${bandwidth.cycle.length} · ${bytes(bandwidth.cycle.projected)} projected`}
              href="/bandwidth"
            />
            <StatTile
              label="Latest router reading"
              value={
                bandwidth.latestReadingAt ? (
                  <RelativeTime
                    value={bandwidth.latestReadingAt}
                    builtAt={builtAt.getTime()}
                  />
                ) : (
                  "—"
                )
              }
              detail="Read hourly. Days without a full set of readings fall back to Smarty's history."
              severity={
                bandwidth.latestReadingAt === null
                  ? "warning"
                  : builtAt.getTime() -
                        new Date(bandwidth.latestReadingAt).getTime() >
                      3 * 3600000
                    ? "warning"
                    : "good"
              }
              severityLabel={
                bandwidth.latestReadingAt === null ? "none yet" : undefined
              }
              href="/bandwidth"
            />
            <div className={styles.sparkTile}>
              <span className={styles.sparkLabel}>Daily usage</span>
              <Sparkline
                values={bandwidth.sparkline}
                label={`Daily data usage over ${bandwidth.sparkline.length} days`}
                width={170}
                height={46}
                showGaps={false}
              />
              <span className={styles.sparkDetail}>
                {bandwidth.sparkline.length} days, the last a part day
              </span>
            </div>
          </StatGrid>
        </>
      )}
    </>
  );
}
