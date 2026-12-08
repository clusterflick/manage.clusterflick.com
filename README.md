# manage.clusterflick.com

> **[Clusterflick](https://clusterflick.com)** is the most complete guide to
> film in London: every listing from 500+ venues, from multiplexes to pub back
> rooms, in one search. Free and open source.
>
> This repository is the internal review site used to keep an eye on the data
> pipeline. See the [Clusterflick organisation](https://github.com/clusterflick)
> for how the pieces fit together.

An internal review site for the Clusterflick pipeline. It answers ten questions
in one place:

- **Live** — where the pipeline is right now, and whether anything needs a
  person.
- **Catalogue** — what is in the current data, what failed to match, what the
  matches are missing, and which listings flap from one run to the next.
- **LLM usage** — what the transform pipeline spends on the LLM, and where it
  goes.
- **Pipeline** — how reliably retrieve, transform, match and the rest actually
  run.
- **Venues** — which sources have stopped answering, and why.
- **Accessibility** — which sources have stopped carrying an accessibility tag
  they used to.
- **Occasions** — which sources have stopped carrying the intros, Q&As and
  other occasions they used to, or started carrying them where they didn't.
- **Matching** — which rating sources have stopped matching films, or stopped
  giving us their scores.
- **Film URLs** — which film URLs each deploy of clusterflick.com stopped
  serving, and whether the movie-redirects Worker now sends them somewhere or
  leaves them a 404.
- **Bandwidth** — how much data the self-hosted runners use on the 5G router,
  day by day and against the billing cycle, with Retrieve's runs shaded on the
  hour-by-hour chart.

The overview page puts the headline figure from each on one screen.

## How it gets its data

Everything is fetched and reduced at build time, and the site is a static export
— no tokens in the browser, and nothing to run.

```
npm ci
npm run prepare-data   # fetch-source-data + build-report
npm run dev
```

| Step                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run fetch-source-data` | Downloads into `./source-data`: the latest `data-combined` (and the listings from each of its recent releases), `data-matched` and `data-transformed` releases, the title normaliser from `clusterflick/scripts`, the monthly LLM usage logs, daily venue health logs and monthly bandwidth logs (with the Smarty seed) and monthly film 404 logs from `data-analysed`, the latest transform run's per-venue LLM usage artifacts, and the workflow run history for every pipeline repo. |
| `npm run build-report`      | Reduces those into one JSON file per page under `src/generated`.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `npm run build`             | Static export into `./out`.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Both directories are git-ignored — the reports are derived, and regenerating
them is a command rather than a commit. `prepare-data` must run before `build`,
`dev` or `lint`, because the pages import the generated JSON directly.

Useful environment variables for the fetch step:

| Variable                            | Default | Purpose                                                                                                                   |
| ----------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `PAT` / `GH_TOKEN` / `GITHUB_TOKEN` | —       | Raises the API rate limit. Every repo read is public, so this is optional; without one you just run out of budget sooner. |
| `SKIP_EXISTING`                     | `false` | Reuse anything already in `./source-data`. What you want while working on the reports themselves.                         |
| `HEALTH_DAYS`                       | `14`    | How many daily venue-health releases to pull.                                                                             |
| `LLM_MONTHS`                        | `6`     | How many monthly LLM usage releases to pull.                                                                              |
| `BANDWIDTH_MONTHS`                  | `3`     | How many monthly bandwidth releases (hourly router readings) to pull.                                                     |
| `MOVIE_404_MONTHS`                  | `2`     | How many monthly film 404 log releases (a row per deploy of clusterflick.com) to pull.                                    |
| `RUN_WINDOW_DAYS`                   | `30`    | How far back to read workflow runs.                                                                                       |
| `FLAP_RELEASES`                     | `30`    | How many `data-combined` releases to compare when looking for flapping listings — about ten days.                         |
| `ACCESSIBILITY_WEEKS`               | `26`    | How far back the accessibility and occasions trends read, at a release a week.                                            |
| `ACCESSIBILITY_DAILY_DAYS`          | `14`    | The most recent days the accessibility trend reads a release a day for.                                                   |
| `MATCHED_DAYS`                      | `90`    | How many days of data-matched releases the matching trend reads, the last of each day.                                    |

## The live page

`/live` is the one page read in the browser rather than built: a diagram of the
pipeline's stages as they run, from the
[api-pipeline](https://github.com/clusterflick/api-pipeline) Worker, which
sweeps GitHub Actions every two minutes and serves the result at
`https://pipeline.clusterflick.com/status`. The page polls it every 30 seconds
while the tab is visible, and the overview carries a one-line summary of it.
Everything else here is a build-time snapshot, which is no use for "is
transform running yet?".

What each state means, and which failures are left to an automatic re-run, is
the Worker's call and documented in its README; the page draws what it says.
The types in `src/lib/pipeline-live.ts` copy the Worker's `formatVersion` 1,
and a version the page doesn't know is refused rather than misread. If the
Worker can't be reached the page says so and keeps showing what it last said;
if its last sweep is more than ten minutes old, it says the picture is old.

To work on it against a local Worker, set
`NEXT_PUBLIC_PIPELINE_STATUS_URL=http://localhost:8791/status` for `npm run
dev`, and add `http://localhost:3000` to the Worker's `ALLOWED_ORIGINS` in its
`.dev.vars`.

## Deployment

`generate_site.yml` builds and deploys to GitHub Pages on a `release_event`
dispatch, on a `venue_health` dispatch sent by `data-analysed` after each hourly
health cycle, on every push to `main`, and nightly. The nightly run matters: the
run history, the usage log and the health log all move on their own schedules,
so a site that only rebuilt on a data release would show a stale pipeline page
on exactly the day the pipeline was too broken to publish one. The push trigger
is what publishes a change to the site itself — the data dispatch only fires
when the data moves, so without it a merge waited for the next nightly run.

Job timings for finished runs are kept in `./.cache` between builds (restored by
`actions/cache` in CI), so an hourly rebuild looks up only the runs it has not
seen rather than making ~600 jobs calls against the token's rate limit.

Flapping is found by following each venue listing through the recent
`data-combined` releases. Each release is around 20MB, and all that matters here
is which film every listing sat under and when its last performance is, so each
is reduced to that (around 850KB) and kept in `./.cache/combined-history` by
tag. Releases never change once published, so a rebuild downloads only the ones
it hasn't seen.

The accessibility trend follows the share of each source's performances that
carry each accessibility tag. A mapping that stops matching fails nothing — the
tag just stops appearing — so a falling share is the only trace it leaves. That
needs a longer window than flapping does, and can make do with a sparser one:
the last `data-combined` release of each of the most recent 14 days, and the
last of each week for 26 weeks before that, around 38 in all. Each is reduced to
per-venue tag counts (around 20KB) and kept in `./.cache/accessibility-history`
by tag. Losing that cache costs one build a download of every release in the
window, around 800MB; after that it is none or one a build.

A flag there is a prompt to look rather than a verdict: a share moves with the
programme as well as with the mapping. The thresholds, and what they are tuned
against, are at the top of `scripts/lib/report-accessibility.mjs`.

The occasions trend is the same method over `performance.occasions` (an intro,
a Q&A, a live score), read from the same releases: each is reduced to both
snapshots from one download and kept in `./.cache/occasions-history` beside the
accessibility one. The two differ in what can break. Only two venues pass
occasions as structured tags; the rest are read from the listing's own words by
`common/occasions.js` in `clusterflick/scripts`, so a share can fall because a
venue reworded its pages, because a retrieve stopped fetching descriptions, or
because we changed the rules. The page draws every commit to those rules at the
release it first reached, and names one beside any flag that started there. A
share that appears from nothing is flagged as prominently as one that falls: a
rule that starts reading synopses as intros puts those films on the website's
home page. The rules were merged into the pipeline on 9 November 2026, and the trend
starts at the first release carrying any - a release before that carries none,
which would read as every occasion having gone - so it has no baseline to flag
against until about six weeks after; until then the page says when to expect
one. The thresholds are at the top of `scripts/lib/report-occasions.mjs`.

The matching trend follows, per rating source, how many films matched and how
many of those carry the score the website shows. A source can break without
failing - Rotten Tomatoes renamed its score field and every film went out with
none - so `match` refuses to publish a source with no matches or no scores, and
this catches anything short of that. It reads the last `data-matched` release
of each day for 90 days, each reduced to two numbers per source and kept in
`./.cache/matched-history` by tag; the thresholds, and the history they were
set against, are at the top of `scripts/lib/report-matched.mjs`.

The per-venue LLM breakdown comes from workflow artifacts, which need a token to
download and expire after a fortnight. Without one, the LLM page says so in
place of the table.

## Figures that are easy to misread

Three numbers on this site would say the wrong thing if taken at face value, and
the pages that carry them say so too:

- **Match rate** counts _film listings only_, and treats a listing that resolved
  into its parts as a match. 454 of 1,840 entries carry `isUnmatched`, but most
  are shorts programmes, Q&As, quiz nights and gigs — listings with no film to
  match to. And `isUnmatched` is not the same as unmatched: a double bill has no
  single film to resolve to, so the wrapper carries the flag while the match
  sits in `includedMovies`, a list of fully resolved films with their own TMDB
  ids and posters. 106 listings are matched that way. Reading the flag alone
  gives 91.7%; counting properly gives **94.8%**, with **79** genuine misses
  rather than 126.
- **Run duration** is execution time across the jobs that actually ran, not
  `updated_at - run_started_at`. That subtraction includes time queued for a
  runner — one `data-diffed` run waited 53 minutes and then built in 2m20s, and
  GitHub's own `run_duration_ms` calls that a 55-minute run. Queue wait is
  reported alongside, because runner contention is worth seeing; it just is not
  a fact about the build.
- **Unassisted run rate** is only meaningful for retrieve, transform and match.
  Transform has no auto-rerun workflow, so `run_attempt > 1` can only mean a
  person clicked re-run. Retrieve and match re-run their failed jobs once by
  themselves (`rerun-failed-retrieve.yml` and `rerun-failed-match.yml`,
  attempt 2, as `github-actions[bot]`), so a run
  that succeeded on that attempt counts as unassisted, and its time to release -
  attempt 1's start to the run's end - is reported on its own, and marked on
  the duration chart in place of a duration. The rest carry a rerun-on-failure workflow or
  `cancel-in-progress`, where a later attempt says nothing about whether anyone
  was involved. It is left blank there rather than computed.
- **Run history is the site's own, not only GitHub's.** Since 1 October 2026
  GitHub deletes workflow runs older than the org's "check, workflow run,
  status, artifact and log retention" setting, which had been 14 days since it
  only covered logs - and for most of November every 30-day window here held 14
  days of runs without saying so. Each build now merges the runs GitHub lists
  into a record kept as the `run-history` release asset on this repo (90 days,
  written by the workflow's `save-run-history` job), so a deleted run stays in
  the window. Any flow whose runs still reach back less than the window gets a
  "N of 30 days" pill on the pipeline page. See `scripts/lib/run-history.mjs`.
- **Venues with no listings** is split by `programming`. Of 414 venues, 268 are
  occasional hosts — community centres, pubs, parks — which are empty almost all
  of the time by their nature. Only a silent _cinema_ means something is wrong.

The run history is also read a particular way, because the obvious way returns
wrong answers. GitHub's workflow-runs endpoint answers a `status`-filtered query
out of the Actions search index, and when that index is behind it serves the
stale contents as though they were current — a full page of runs, correctly
ordered, `200 OK`, with a `total_count` that agrees with the body, and nothing
saying the answer is months old. Measured on `data-retrieved/retrieve.yml`, 40
calls per query shape: **5 of 40 stale with `status=completed`, 0 of 40 with the
`created` form, 0 of 40 unfiltered**. Every stale answer held no run inside the
window, which is how this site once published "Retrieve: 0 runs, 0% succeeded"
for a flow that had run 68 times. So the window goes to the server as `created`,
the pages are followed to `total_count` rather than to the first short page, and
the status is filtered here off a field every run already carries. A flow that
still comes back empty is reported as missing rather than as zero — every flow
here runs at least daily, so an empty window is the history failing to arrive.
See
[community discussion #24626](https://github.com/orgs/community/discussions/24626).

`match` runs are also filtered: the flow is dispatched by every `data-combined`
release but only builds once a day, and the runs where its opening guard skipped
everything finish in seconds having done nothing. Averaging those in reported a
median build time of about nine seconds against a real one of three and a half
hours.

## Related

The badges in `clusterflick/data-analysed` are generated from the same GitHub
API and the same reasoning (`scripts/workflow-run-stats.js`,
`scripts/append-llm-usage-log.js`, `scripts/analyse-health-log.js`). This site
is where the runs behind a badge can actually be looked at.
