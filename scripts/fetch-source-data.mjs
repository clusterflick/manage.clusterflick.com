// Pulls everything the site reports on into ./source-data.
//
// Nothing here interprets the data - that is build-report.mjs's job. Keeping
// the download separate means a report can be rebuilt against an unchanged
// snapshot without spending the API budget again, which is most of what you do
// while working on the reports themselves.
//
// Usage: node scripts/fetch-source-data.mjs
//
// Env:
//   PAT / GH_TOKEN / GITHUB_TOKEN - raises the API rate limit. Every repo read
//                                   here is public, so this runs without one;
//                                   it just runs out of budget sooner.
//   HEALTH_DAYS  - how many daily venue-health releases to pull (default 14)
//   LLM_MONTHS   - how many monthly LLM usage releases to pull (default 6)
//   BANDWIDTH_MONTHS - how many monthly bandwidth releases to pull (default 3)
//   MOVIE_404_MONTHS - how many monthly film 404 log releases to pull (default 2)
//   RUN_WINDOW_DAYS - how far back to read workflow runs (default 30)
//   FLAP_RELEASES - how many data-combined releases to compare for flapping
//                   (default 30, about ten days)
//   ACCESSIBILITY_WEEKS - how far back the accessibility and occasions
//                         trends read, a release a week (default 26)
//   ACCESSIBILITY_DAILY_DAYS - the most recent days it reads a release a day
//                              for (default 14)
//   MATCHED_DAYS - how many days of data-matched releases the matching trend
//                  reads, the last of each day (default 90)
//   SKIP_EXISTING - reuse anything already in ./source-data

import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { WORKFLOWS } from "./lib/workflows.mjs";
import {
  ACCESSIBILITY_SNAPSHOT_VERSION,
  accessibilitySnapshotOf,
  pickAccessibilityReleases,
} from "./lib/accessibility-history.mjs";
import {
  OCCASIONS_SNAPSHOT_VERSION,
  occasionsSnapshotOf,
} from "./lib/occasions-history.mjs";
import {
  MATCHED_SNAPSHOT_VERSION,
  MATCHED_SOURCES,
  matchedSnapshotOf,
  pickMatchedReleases,
} from "./lib/matched-history.mjs";
import {
  RUN_HISTORY_VERSION,
  loadRunHistory,
  mergeRuns,
} from "./lib/run-history.mjs";
import {
  api,
  downloadAsset,
  downloadFile,
  getRunAttempt,
  hasToken,
  latestRelease,
  listAttemptJobs,
  listReleases,
  listReleasesSince,
  listRunJobs,
  listWorkflowRuns,
  parseJsonl,
  readJson,
  writeJson,
} from "./lib/github.mjs";

const OUT = path.join(process.cwd(), "source-data");
const HEALTH_DAYS = Number(process.env.HEALTH_DAYS || 14);
const LLM_MONTHS = Number(process.env.LLM_MONTHS || 6);
const BANDWIDTH_MONTHS = Number(process.env.BANDWIDTH_MONTHS || 3);
const MOVIE_404_MONTHS = Number(process.env.MOVIE_404_MONTHS || 2);
const RUN_WINDOW_DAYS = Number(process.env.RUN_WINDOW_DAYS || 30);
// How long a run stays in the site's own record of runs - see
// lib/run-history.mjs. Longer than the window, so the window can be widened
// without waiting for the record to fill.
const RUN_HISTORY_DAYS = Math.max(
  Number(process.env.RUN_HISTORY_DAYS || 90),
  RUN_WINDOW_DAYS,
);
// The repo whose `run-history` release holds that record: this one.
const RUN_HISTORY_REPO =
  process.env.GITHUB_REPOSITORY || "clusterflick/manage.clusterflick.com";
const FLAP_RELEASES = Number(process.env.FLAP_RELEASES || 30);
const ACCESSIBILITY_WEEKS = Number(process.env.ACCESSIBILITY_WEEKS || 26);
const ACCESSIBILITY_DAILY_DAYS = Number(
  process.env.ACCESSIBILITY_DAILY_DAYS || 14,
);
const MATCHED_DAYS = Number(process.env.MATCHED_DAYS || 90);
const SKIP_EXISTING = process.env.SKIP_EXISTING === "true";
// How long to wait before asking again for a flow's runs when the first answer
// held none - see `fetchWorkflowRuns`.
const EMPTY_RETRY_MS = 5000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const unzip = promisify(execFile).bind(null, "unzip");

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function step(label, file, work) {
  if (SKIP_EXISTING && (await exists(file))) {
    console.log(`· ${label} — reusing ${path.relative(process.cwd(), file)}`);
    return;
  }
  process.stdout.write(`· ${label} … `);
  const result = await work();
  console.log(result ?? "done");
}

// data-combined and data-matched: the current state of the catalogue.
async function fetchPipelineOutput() {
  await step(
    "combined data",
    path.join(OUT, "combined-data.json"),
    async () => {
      const release = await latestRelease("clusterflick/data-combined");
      const asset = release.assets.find((a) => a.name === "combined-data.json");
      if (!asset)
        throw new Error("data-combined has no combined-data.json asset");
      await downloadAsset(asset, path.join(OUT, "combined-data.json"));
      await writeJson(path.join(OUT, "combined-release.json"), {
        tag: release.tag_name,
        publishedAt: release.published_at,
        sizeBytes: asset.size,
      });
      return `${release.tag_name} (${(asset.size / 1048576).toFixed(1)}MB)`;
    },
  );

  await step(
    "matched data",
    path.join(OUT, "matched", "imdb.json"),
    async () => {
      const release = await latestRelease("clusterflick/data-matched");
      // moviedb.json is the poster/metadata source; the rest are the rating
      // providers. All of them are small enough to take whole.
      for (const asset of release.assets) {
        await downloadAsset(asset, path.join(OUT, "matched", asset.name));
      }
      await writeJson(path.join(OUT, "matched-release.json"), {
        tag: release.tag_name,
        publishedAt: release.published_at,
        assets: release.assets.map(({ name, size }) => ({ name, size })),
      });
      return `${release.tag_name} (${release.assets.length} providers)`;
    },
  );
}

// Earlier data-combined releases, for spotting a listing that flaps between
// runs - matching one film, then another, then the first again, or dropping out
// of a release and coming back in the next.
//
// Each release is around 20MB and only three things in it matter here: which
// movie every showing sat under, what that movie was called, and when the
// showing's last performance is. So each is reduced to that as it arrives -
// around 850KB - and the reduction is kept in .cache by tag. A release never
// changes once published, so an hourly rebuild downloads only the releases it
// has not seen, usually none or one.
const HISTORY_CACHE = path.join(process.cwd(), ".cache", "combined-history");
// Bumped whenever snapshotOf keeps something new, so a cached snapshot missing
// it is rebuilt rather than read as though the field were empty.
const SNAPSHOT_VERSION = 2;

function snapshotOf(combined) {
  const showings = {};
  const movies = {};
  for (const movie of Object.values(combined.movies)) {
    // A listing whose last performance has passed drops out of the next
    // release, and comes back under the same id if the venue adds a date - a
    // monthly event does exactly this. Keeping the last time is what lets the
    // report tell that apart from a listing dropped while it still had dates.
    const lastPerformance = {};
    for (const performance of movie.performances) {
      lastPerformance[performance.showingId] = Math.max(
        lastPerformance[performance.showingId] ?? 0,
        performance.time,
      );
    }
    // Matched the way the catalogue report counts it: outright, or resolved
    // into the films of a double bill.
    const matched =
      !movie.isUnmatched || (movie.includedMovies?.length ?? 0) > 0;
    movies[movie.id] = { title: movie.title, matched };
    for (const showing of Object.values(movie.showings)) {
      showings[showing.id] = {
        movieId: movie.id,
        venueId: showing.venueId,
        lastPerformance: lastPerformance[showing.id] ?? null,
      };
    }
  }
  return {
    version: SNAPSHOT_VERSION,
    generatedAt: combined.generatedAt,
    showings,
    movies,
  };
}

async function fetchCombinedHistory() {
  const dir = path.join(OUT, "combined-history");
  await step("combined history", path.join(dir, "index.json"), async () => {
    const releases = (await listReleases("clusterflick/data-combined"))
      .filter((release) =>
        release.assets.some((a) => a.name === "combined-data.json"),
      )
      .sort((a, b) => a.published_at.localeCompare(b.published_at))
      .slice(-FLAP_RELEASES);
    // The newest is usually the one fetchPipelineOutput just downloaded.
    const latest = await readJson(
      path.join(OUT, "combined-release.json"),
    ).catch(() => null);

    await rm(dir, { recursive: true, force: true });
    let downloaded = 0;
    for (const release of releases) {
      const cached = path.join(HISTORY_CACHE, `${release.tag_name}.json`);
      const current =
        (await exists(cached)) &&
        (await readJson(cached)).version === SNAPSHOT_VERSION;
      if (!current) {
        let combinedFile = path.join(OUT, "combined-data.json");
        if (latest?.tag !== release.tag_name) {
          combinedFile = path.join(OUT, "combined-history.tmp.json");
          const asset = release.assets.find(
            (a) => a.name === "combined-data.json",
          );
          await downloadAsset(asset, combinedFile);
          downloaded += 1;
        }
        await writeJson(cached, snapshotOf(await readJson(combinedFile)));
        if (latest?.tag !== release.tag_name) await rm(combinedFile);
      }
      await mkdir(dir, { recursive: true });
      await copyFile(cached, path.join(dir, `${release.tag_name}.json`));
    }

    // Releases that have aged out of the window drop out of the cache too.
    const wanted = new Set(
      releases.map((release) => `${release.tag_name}.json`),
    );
    for (const file of await readdir(HISTORY_CACHE).catch(() => [])) {
      if (!wanted.has(file)) await rm(path.join(HISTORY_CACHE, file));
    }

    await writeJson(
      path.join(dir, "index.json"),
      releases.map((release) => ({
        tag: release.tag_name,
        publishedAt: release.published_at,
      })),
    );
    return `${releases.length} releases (${downloaded} downloaded)`;
  });
}

// A sparser, much longer run of data-combined releases, for the accessibility
// and occasions trends - see scripts/lib/accessibility-history.mjs for why it
// is shaped this way. Each release is reduced to per-venue counts for each
// trend (around 20KB apiece) and kept in .cache by tag, like the flapping
// history beside it. Both trends read the same releases, so a release either
// is missing is downloaded once and reduced to both.
//
// The first build after these caches are lost downloads every release in the
// window, around 40 of them at 25MB apiece. After that it is the same none or
// one a build as the flapping history.
const SPARSE_HISTORIES = [
  {
    name: "accessibility",
    dir: "accessibility-history",
    cache: path.join(process.cwd(), ".cache", "accessibility-history"),
    version: ACCESSIBILITY_SNAPSHOT_VERSION,
    snapshotOf: accessibilitySnapshotOf,
  },
  {
    name: "occasions",
    dir: "occasions-history",
    cache: path.join(process.cwd(), ".cache", "occasions-history"),
    version: OCCASIONS_SNAPSHOT_VERSION,
    snapshotOf: occasionsSnapshotOf,
  },
];

async function fetchSparseHistory() {
  await step(
    "accessibility and occasions history",
    path.join(OUT, "occasions-history", "index.json"),
    async () => {
      const since =
        Date.now() - (ACCESSIBILITY_WEEKS * 7 + 1) * 24 * 60 * 60 * 1000;
      const releases = pickAccessibilityReleases(
        (await listReleasesSince("clusterflick/data-combined", since)).filter(
          (release) =>
            release.assets.some((a) => a.name === "combined-data.json"),
        ),
        { dailyDays: ACCESSIBILITY_DAILY_DAYS, weeks: ACCESSIBILITY_WEEKS },
      );
      // The newest is usually the one fetchPipelineOutput just downloaded.
      const latest = await readJson(
        path.join(OUT, "combined-release.json"),
      ).catch(() => null);

      for (const history of SPARSE_HISTORIES) {
        await rm(path.join(OUT, history.dir), { recursive: true, force: true });
      }
      let downloaded = 0;
      for (const release of releases) {
        const stale = [];
        for (const history of SPARSE_HISTORIES) {
          const cached = path.join(history.cache, `${release.tag_name}.json`);
          const current =
            (await exists(cached)) &&
            (await readJson(cached)).version === history.version;
          if (!current) stale.push({ history, cached });
        }
        if (stale.length) {
          let combinedFile = path.join(OUT, "combined-data.json");
          if (latest?.tag !== release.tag_name) {
            combinedFile = path.join(OUT, "sparse-history.tmp.json");
            const asset = release.assets.find(
              (a) => a.name === "combined-data.json",
            );
            await downloadAsset(asset, combinedFile);
            downloaded += 1;
          }
          const combined = await readJson(combinedFile);
          for (const { history, cached } of stale) {
            await writeJson(cached, history.snapshotOf(combined));
          }
          if (latest?.tag !== release.tag_name) await rm(combinedFile);
        }
        for (const history of SPARSE_HISTORIES) {
          await mkdir(path.join(OUT, history.dir), { recursive: true });
          await copyFile(
            path.join(history.cache, `${release.tag_name}.json`),
            path.join(OUT, history.dir, `${release.tag_name}.json`),
          );
        }
      }

      // Releases that have aged out of the window, or been replaced as their
      // day's or week's latest, drop out of the caches too.
      const wanted = new Set(
        releases.map((release) => `${release.tag_name}.json`),
      );
      const index = releases.map((release) => ({
        tag: release.tag_name,
        publishedAt: release.published_at,
      }));
      for (const history of SPARSE_HISTORIES) {
        for (const file of await readdir(history.cache).catch(() => [])) {
          if (!wanted.has(file)) await rm(path.join(history.cache, file));
        }
        await writeJson(path.join(OUT, history.dir, "index.json"), index);
      }
      return `${releases.length} releases (${downloaded} downloaded)`;
    },
  );
}

// Every change to the rules that read occasions out of a listing, over the
// occasions trend's window. A share can move because we changed how it is
// read as much as because a venue changed what it says, so the page marks
// each one against the trend.
const OCCASION_RULE_PATHS = ["common/occasions.js"];

async function fetchOccasionRules() {
  await step(
    "occasion rule changes",
    path.join(OUT, "occasion-rules.json"),
    async () => {
      const since = new Date(
        Date.now() - (ACCESSIBILITY_WEEKS * 7 + 1) * 24 * 60 * 60 * 1000,
      ).toISOString();
      const commits = new Map();
      for (const file of OCCASION_RULE_PATHS) {
        for (let page = 1; page <= 10; page += 1) {
          const batch = await api(
            `https://api.github.com/repos/clusterflick/scripts/commits?sha=main&path=${encodeURIComponent(file)}&since=${since}&per_page=100&page=${page}`,
            `clusterflick/scripts commits to ${file} (page ${page})`,
          );
          for (const commit of batch) {
            commits.set(commit.sha, {
              sha: commit.sha,
              message: commit.commit.message.split("\n")[0],
              committedAt: commit.commit.committer.date,
              url: commit.html_url,
            });
          }
          if (batch.length < 100) break;
        }
      }
      const rules = [...commits.values()].sort((a, b) =>
        a.committedAt.localeCompare(b.committedAt),
      );
      await writeJson(path.join(OUT, "occasion-rules.json"), rules);
      return `${rules.length} commits`;
    },
  );
}

// A day's data-matched release per day, for the matching trend - see
// scripts/lib/matched-history.mjs. A release's assets come to around 1.6MB
// together and are reduced to two numbers per source, kept in .cache by tag.
// Losing the cache costs one build the whole window, around 150MB; after that
// it is none or one release a build.
const MATCHED_CACHE = path.join(process.cwd(), ".cache", "matched-history");

async function fetchMatchedHistory() {
  const dir = path.join(OUT, "matched-history");
  await step("matched history", path.join(dir, "index.json"), async () => {
    const since = Date.now() - (MATCHED_DAYS + 1) * 24 * 60 * 60 * 1000;
    const releases = pickMatchedReleases(
      await listReleasesSince("clusterflick/data-matched", since),
      { days: MATCHED_DAYS },
    );
    // The newest is usually the one fetchPipelineOutput just downloaded.
    const latest = await readJson(path.join(OUT, "matched-release.json")).catch(
      () => null,
    );

    await rm(dir, { recursive: true, force: true });
    let downloaded = 0;
    for (const release of releases) {
      const cached = path.join(MATCHED_CACHE, `${release.tag_name}.json`);
      const current =
        (await exists(cached)) &&
        (await readJson(cached)).version === MATCHED_SNAPSHOT_VERSION;
      if (!current) {
        const files = {};
        for (const asset of release.assets) {
          const name = asset.name.replace(/\.json$/, "");
          if (!MATCHED_SOURCES[name]) continue;
          let file = path.join(OUT, "matched", asset.name);
          if (latest?.tag !== release.tag_name) {
            file = path.join(OUT, "matched-history.tmp.json");
            await downloadAsset(asset, file);
          }
          files[name] = await readJson(file);
          if (latest?.tag !== release.tag_name) await rm(file);
        }
        if (latest?.tag !== release.tag_name) downloaded += 1;
        await writeJson(cached, matchedSnapshotOf(files));
      }
      await mkdir(dir, { recursive: true });
      await copyFile(cached, path.join(dir, `${release.tag_name}.json`));
    }

    // Releases that have aged out of the window, or been replaced as their
    // day's latest, drop out of the cache too.
    const wanted = new Set(
      releases.map((release) => `${release.tag_name}.json`),
    );
    for (const file of await readdir(MATCHED_CACHE).catch(() => [])) {
      if (!wanted.has(file)) await rm(path.join(MATCHED_CACHE, file));
    }

    await writeJson(
      path.join(dir, "index.json"),
      releases.map((release) => ({
        tag: release.tag_name,
        publishedAt: release.published_at,
      })),
    );
    return `${releases.length} releases (${downloaded} downloaded)`;
  });
}

// The LLM usage log lives one release per month, tagged llm-usage-YYYYMM, with
// one JSONL row per transform run. Months are stitched into a single series;
// rows carry their own date so nothing depends on which release they came from.
async function fetchLlmUsage() {
  await step("llm usage log", path.join(OUT, "llm-usage.json"), async () => {
    const releases = await listReleases("clusterflick/data-analysed");
    const months = releases
      .filter((release) => /^llm-usage-\d{6}$/.test(release.tag_name))
      .sort((a, b) => a.tag_name.localeCompare(b.tag_name))
      .slice(-LLM_MONTHS);

    const rows = [];
    for (const release of months) {
      const asset = release.assets.find(
        (a) => a.name === "llm-usage-log.jsonl",
      );
      if (!asset) continue;
      const file = path.join(OUT, "llm", `${release.tag_name}.jsonl`);
      await downloadAsset(asset, file);
      rows.push(...parseJsonl(await readFile(file, "utf8"), release.tag_name));
    }

    // Keyed by run, so a backfilled row replacing an earlier collection of the
    // same run cannot show up twice in the stitched series.
    const byRun = new Map(rows.map((row) => [row.runId, row]));
    const ordered = [...byRun.values()].sort(
      (a, b) =>
        (a.at ?? a.date).localeCompare(b.at ?? b.date) || a.runId - b.runId,
    );
    await writeJson(path.join(OUT, "llm-usage.json"), ordered);
    return `${ordered.length} runs across ${months.length} months`;
  });
}

// The film 404 log lives one release per month, tagged movie-404-log-YYYYMM,
// with one JSONL row per deploy of clusterflick.com: every film URL the deploy
// left behind and what the movie-redirects Worker does with it now. Months are
// stitched into one series, keyed by deploy, so a re-run's row replacing an
// earlier one can't show up twice.
async function fetchMovie404Log() {
  await step("film 404 log", path.join(OUT, "movie-404.json"), async () => {
    const releases = await listReleases("clusterflick/data-analysed");
    const months = releases
      .filter((release) => /^movie-404-log-\d{6}$/.test(release.tag_name))
      .sort((a, b) => a.tag_name.localeCompare(b.tag_name))
      .slice(-MOVIE_404_MONTHS);

    const rows = [];
    for (const release of months) {
      const asset = release.assets.find(
        (a) => a.name === "movie-404-log.jsonl",
      );
      if (!asset) continue;
      const file = path.join(OUT, "movie-404", `${release.tag_name}.jsonl`);
      await downloadAsset(asset, file);
      rows.push(...parseJsonl(await readFile(file, "utf8"), release.tag_name));
    }

    // `id` is the pair of maps the row compared, so a re-run's row replaces
    // the first. Rows logged before it existed fall back to their time.
    const byDeploy = new Map(
      rows.map((row) => [row.id ?? row.deployedAt, row]),
    );
    const ordered = [...byDeploy.values()].sort((a, b) =>
      a.deployedAt.localeCompare(b.deployedAt),
    );
    await writeJson(path.join(OUT, "movie-404.json"), ordered);
    return `${ordered.length} deploys across ${months.length} months`;
  });
}

// Data usage on the 5G router the self-hosted runners share. Two sources: the
// router's own counters, read hourly into one release per month tagged
// bandwidth-YYYYMM, and Smarty's daily history, imported by hand onto the
// bandwidth-smarty release to cover the days before the readings started.
// Smarty's is looked up by tag rather than found in the release list: it is
// created once, and the daily venue-health releases push it off the first page
// within a few months.
async function fetchBandwidth() {
  await step("bandwidth log", path.join(OUT, "bandwidth.json"), async () => {
    const releases = await listReleases("clusterflick/data-analysed");
    const months = releases
      .filter((release) => /^bandwidth-\d{6}$/.test(release.tag_name))
      .sort((a, b) => a.tag_name.localeCompare(b.tag_name))
      .slice(-BANDWIDTH_MONTHS);

    const readings = [];
    for (const release of months) {
      const asset = release.assets.find(
        (a) => a.name === "bandwidth-log.jsonl",
      );
      if (!asset) continue;
      const file = path.join(OUT, "bandwidth", `${release.tag_name}.jsonl`);
      await downloadAsset(asset, file);
      readings.push(
        ...parseJsonl(await readFile(file, "utf8"), release.tag_name),
      );
    }
    readings.sort((a, b) => a.at.localeCompare(b.at));

    let smarty = null;
    try {
      const release = await api(
        "https://api.github.com/repos/clusterflick/data-analysed/releases/tags/bandwidth-smarty",
        "bandwidth-smarty release",
      );
      const asset = release.assets.find((a) => a.name === "smarty-usage.json");
      if (asset) {
        const file = path.join(OUT, "bandwidth", asset.name);
        await downloadAsset(asset, file);
        smarty = await readJson(file);
      }
    } catch (error) {
      // Not imported yet is a page with only router days on it, not a failed
      // build. Anything other than a missing release still fails.
      if (!/ 404 /.test(error.message)) throw error;
    }

    await writeJson(path.join(OUT, "bandwidth.json"), { readings, smarty });
    const smartyDays = smarty ? Object.keys(smarty.days).length : 0;
    return `${readings.length} router readings across ${months.length} months, ${smartyDays} Smarty days`;
  });
}

// Venue health is one release per London day, each holding that day's cycles.
// The releases are tagged YYYYMMDD alongside other daily tags, so the asset
// name is what identifies them rather than the tag shape.
async function fetchVenueHealth() {
  await step("venue health log", path.join(OUT, "health.json"), async () => {
    const releases = await listReleases("clusterflick/data-analysed");
    const days = releases
      .filter((release) => /^\d{8}$/.test(release.tag_name))
      .sort((a, b) => a.tag_name.localeCompare(b.tag_name))
      .slice(-HEALTH_DAYS);

    const rows = [];
    for (const release of days) {
      const asset = release.assets.find((a) => a.name === "health-log.jsonl");
      if (!asset) continue;
      const file = path.join(OUT, "health", `${release.tag_name}.jsonl`);
      await downloadAsset(asset, file);
      const day = release.tag_name;
      // `at` is UTC while the release tag is London, so through BST a day's
      // first cycle carries the previous date. The release it came from is the
      // grouping key - same call as analyse-health-log.js makes.
      for (const row of parseJsonl(await readFile(file, "utf8"), day)) {
        rows.push({ ...row, day });
      }
    }
    await writeJson(path.join(OUT, "health.json"), rows);
    return `${rows.length} probes across ${days.length} days`;
  });
}

// data-transformed: every venue's listings as the transform left them. It is
// the one place a matched listing still carries the title the venue gave it
// next to the TMDB title it matched - combine keeps the venue's title only when
// it differs from the one it picks to display, so the normaliser report cannot
// be built from combined-data. One asset per venue, around 20MB in all.
async function fetchTransformed() {
  await step(
    "transformed data",
    path.join(OUT, "transformed-release.json"),
    async () => {
      const release = await latestRelease("clusterflick/data-transformed");
      const dir = path.join(OUT, "transformed");
      // Cleared first so a venue dropped from the pipeline doesn't linger here
      // from an older release.
      await rm(dir, { recursive: true, force: true });
      await mapWithConcurrency(release.assets, 8, (asset) =>
        downloadAsset(asset, path.join(dir, asset.name)),
      );
      await writeJson(path.join(OUT, "transformed-release.json"), {
        tag: release.tag_name,
        publishedAt: release.published_at,
        venues: release.assets.length,
      });
      return `${release.tag_name} (${release.assets.length} venues)`;
    },
  );
}

// The title normaliser the matcher runs, taken from clusterflick/scripts at the
// head of main so the report judges titles exactly as the next match run will.
// Its local requires are followed, so a new helper file doesn't break the build;
// npm packages resolve from this project's node_modules, which is why
// `diacritics` is a dependency here.
async function fetchNormaliser() {
  await step(
    "title normaliser",
    path.join(OUT, "normaliser", "source.json"),
    async () => {
      const commit = await api(
        "https://api.github.com/repos/clusterflick/scripts/commits/main",
        "clusterflick/scripts head",
      );
      const dir = path.join(OUT, "normaliser");
      await rm(dir, { recursive: true, force: true });
      const queue = ["normalize-title.js"];
      const seen = new Set();
      while (queue.length) {
        const file = queue.shift();
        if (seen.has(file)) continue;
        seen.add(file);
        const destination = path.join(dir, file);
        await downloadFile(
          `https://raw.githubusercontent.com/clusterflick/scripts/${commit.sha}/common/${file}`,
          destination,
          `common/${file}`,
        );
        const source = await readFile(destination, "utf8");
        for (const [, local] of source.matchAll(/require\("\.\/([^"]+)"\)/g)) {
          queue.push(local.endsWith(".js") ? local : `${local}.js`);
        }
      }
      await writeJson(path.join(dir, "source.json"), {
        sha: commit.sha,
        committedAt: commit.commit.committer.date,
        files: [...seen],
      });
      return `${commit.sha.slice(0, 7)} (${seen.size} files)`;
    },
  );
}

// What each venue asked of the LLM on the latest transform run. The monthly log
// drops the per-venue breakdown, so this comes from the run's own artifacts:
// the usage report (cost per venue) and the raw per-call records it was built
// from (which call sites each venue hit). Artifacts expire after a fortnight
// and can only be downloaded with a token, so without one this records that it
// is unavailable rather than failing the build.
async function fetchLlmVenueUsage() {
  const file = path.join(OUT, "llm-venues.json");
  await step("llm usage by venue", file, async () => {
    if (!hasToken) {
      await writeJson(file, { available: false, reason: "no-token" });
      return "skipped — artifact downloads need a token";
    }
    const repo = "clusterflick/data-transformed";
    const { artifacts: reports } = await api(
      `https://api.github.com/repos/${repo}/actions/artifacts?name=llm-usage-report&per_page=10`,
      `${repo} usage reports`,
    );
    const report = reports.find((artifact) => !artifact.expired);
    if (!report) {
      await writeJson(file, { available: false, reason: "expired" });
      return "no unexpired usage report";
    }

    const runId = report.workflow_run.id;
    const { artifacts } = await api(
      `https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`,
      `${repo} run ${runId} artifacts`,
    );
    const dir = path.join(OUT, "llm-venues");
    await rm(dir, { recursive: true, force: true });
    const wanted = [
      { artifact: report, into: path.join(dir, "report") },
      ...artifacts
        .filter(
          (artifact) =>
            artifact.name.startsWith("llm_usage_") && !artifact.expired,
        )
        .map((artifact) => ({ artifact, into: path.join(dir, "venues") })),
    ];
    await mapWithConcurrency(wanted, 6, async ({ artifact, into }) => {
      const zip = path.join(dir, `${artifact.name}.zip`);
      await downloadFile(artifact.archive_download_url, zip, artifact.name, {
        accept: "application/vnd.github+json",
      });
      // Venue artifacts share one directory, and concurrent unzips racing to
      // create it fail with "File exists" - so make sure it's there first.
      await mkdir(into, { recursive: true });
      await unzip(["-o", "-q", zip, "-d", into]);
      await rm(zip);
    });

    const summary = await readJson(
      path.join(dir, "report", "llm-usage-report.json"),
    );
    const venues = {};
    for (const venue of (await readdir(path.join(dir, "venues"))).sort()) {
      venues[venue] = await readJson(path.join(dir, "venues", venue));
    }
    await writeJson(file, {
      available: true,
      runId,
      runAt: report.created_at,
      venueCount: summary.metadata.venueCount,
      byVenue: summary.byVenue,
      records: venues,
    });
    return `run ${runId} (${Object.keys(summary.byVenue).length} venues used the LLM)`;
  });
}

// Every run's jobs are fetched, because `updated_at - run_started_at` is not a
// build time.
//
// GitHub sets `run_started_at` when the run is created and `updated_at` when
// the run record last changed, so the gap between them includes however long
// the run sat waiting for a runner. One data-diffed run queued for 53 minutes
// and then executed in 2m20s; the subtraction called it a 55-minute build, and
// GitHub's own `run_duration_ms` agrees, because it is measuring the same span.
// That is a real number, but it describes runner availability, not the build -
// and averaged into "how long does diff take" it says something false.
//
// So: queue is `run_started_at` -> the first job actually starting, and
// execution is the first job starting -> the last job finishing. They answer
// different questions and the site reports them apart.
//
// Skipped jobs are ignored throughout. They carry timestamps but never ran, and
// a trailing skipped job would otherwise extend execution past the real end.
// Each successful job on its own: which runner took it and how long it ran.
// A run's duration is its slowest job, so a machine slowing down barely moves
// it; per job it shows plainly. Taken from every attempt of the run - a job
// that succeeded is a clean measurement whichever attempt it was in, unlike the
// run around it. A job carried into a later attempt keeps its id, so it is
// counted once.
async function jobDurations(target, run, latestJobs) {
  const earlier = [];
  for (let attempt = 1; attempt < run.attempt; attempt += 1) {
    earlier.push(...(await listAttemptJobs(target.repo, run.id, attempt)));
  }
  const byId = new Map([...earlier, ...latestJobs].map((job) => [job.id, job]));
  return [...byId.values()]
    .filter(
      (job) =>
        job.conclusion === "success" &&
        job.runner_name &&
        job.started_at &&
        job.completed_at,
    )
    .map((job) => ({
      name: job.name,
      runner: job.runner_name,
      startedAt: job.started_at,
      ms: Math.max(
        new Date(job.completed_at).getTime() -
          new Date(job.started_at).getTime(),
        0,
      ),
    }));
}

function timingsFor(run, jobs) {
  const ran = jobs.filter(
    (job) => job.conclusion !== "skipped" && job.started_at && job.completed_at,
  );
  if (!ran.length) return { queuedMs: null, executionMs: null };

  const startedAt = Math.min(
    ...ran.map((job) => new Date(job.started_at).getTime()),
  );
  const completedAt = Math.max(
    ...ran.map((job) => new Date(job.completed_at).getTime()),
  );
  const dispatchedAt = new Date(run.startedAt).getTime();

  return {
    // Clamped at zero: a job can report starting a second before the run
    // record's own timestamp, and a negative wait is not a thing.
    queuedMs: Math.max(startedAt - dispatchedAt, 0),
    executionMs: Math.max(completedAt - startedAt, 0),
  };
}

// A run whose guard job succeeded and whose every other job was skipped did no
// work.
function didNothing(jobs, guardJob) {
  const guard = jobs.find((job) => job.name === guardJob);
  if (!guard || guard.conclusion !== "success") return false;
  const rest = jobs.filter((job) => job.name !== guardJob);
  return rest.length > 0 && rest.every((job) => job.conclusion === "skipped");
}

// One jobs call per run, a few hundred across the window. Run with a small
// amount of concurrency so the collection takes seconds rather than minutes,
// but well under any secondary rate limit.
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

// A finished run's jobs never change, so their timings are kept between builds
// in .cache (restored by actions/cache in CI) and only new runs are looked up.
// Without it every build makes a jobs call per run - around 600 - which is fine
// nightly and a real share of the token's hourly limit when the site rebuilds
// after every health cycle.
const TIMINGS_CACHE = path.join(process.cwd(), ".cache", "run-timings.json");

async function readTimingsCache() {
  try {
    return JSON.parse(await readFile(TIMINGS_CACHE, "utf8"));
  } catch {
    return {};
  }
}

async function fetchWorkflowRuns() {
  const timingsCache = await readTimingsCache();
  // Everything in this window, cached or new. Written back as the whole cache,
  // so runs that have aged out of the window drop out of it too.
  const seen = {};
  const fetched = {};
  let lookups = 0;
  const since = Date.now() - RUN_WINDOW_DAYS * 86400000;
  const sinceIso = new Date(since).toISOString();
  const collected = {};
  const empty = [];

  // The site's own record of runs, for the ones GitHub has since deleted - see
  // lib/run-history.mjs.
  const history = await loadRunHistory(
    RUN_HISTORY_REPO,
    path.join(process.cwd(), ".cache"),
  );
  const historySince = Date.now() - RUN_HISTORY_DAYS * 86400000;
  const recorded = {};
  const keptFromHistory = {};
  console.log(
    `· run history … ${
      history.state === "loaded"
        ? `${Object.values(history.runs).flat().length} runs recorded`
        : history.state === "none"
          ? "none yet, starting one"
          : `could not be read (${history.reason}) - going on with what GitHub lists, and not saving`
    }`,
  );

  for (const target of WORKFLOWS) {
    await step(
      `${target.name} runs`,
      path.join(OUT, "runs", `${target.key}.json`),
      async () => {
        // `listWorkflowRuns` reads a margin past the window, by creation; the
        // window itself is measured on `run_started_at`, so it is applied here.
        const readWindow = async () =>
          (
            await listWorkflowRuns(target.repo, target.workflow, {
              since: sinceIso,
            })
          )
            .filter(
              (run) =>
                new Date(run.run_started_at ?? run.created_at).getTime() >=
                since,
            )
            .map((run) => ({
              id: run.id,
              attempt: run.run_attempt,
              // The latest attempt's: on a run that succeeded, the one that
              // succeeded. Tells an automatic re-run from a person's.
              triggeredBy: run.triggering_actor?.login ?? null,
              conclusion: run.conclusion,
              event: run.event,
              startedAt: run.run_started_at ?? run.created_at,
              updatedAt: run.updated_at,
              url: run.html_url,
              displayTitle: run.display_title,
            }));

        // Every flow here runs at least daily, so an empty window is GitHub
        // failing to answer rather than a flow that stopped - see
        // `listWorkflowRuns`. Asked once more after a pause before it is
        // believed; a second empty answer is reported as no data below.
        let inWindow = await readWindow();
        let retried = false;
        if (!inWindow.length) {
          retried = true;
          await sleep(EMPTY_RETRY_MS);
          inWindow = await readWindow();
        }

        await mapWithConcurrency(inWindow, 6, async (run) => {
          const key = `${run.id}-${run.attempt}`;
          let timings = timingsCache[key];
          // Cached before job durations were kept, so looked up once more.
          if (timings && target.byRunner && !timings.jobs) timings = undefined;
          // A run an automatic re-run may have recovered needs attempt 1's
          // start, for its time to release; cached before that was kept, so
          // looked up once more.
          const mayBeRecovered =
            target.autoRerun &&
            run.conclusion === "success" &&
            run.attempt === target.autoRerun.attempt;
          if (timings && mayBeRecovered && !timings.firstAttemptStartedAt) {
            timings = undefined;
          }
          if (!timings) {
            const jobs = await listRunJobs(target.repo, run.id);
            timings = timingsFor(run, jobs);
            if (target.byRunner) {
              timings.jobs = await jobDurations(target, run, jobs);
            }
            if (mayBeRecovered) {
              const first = await getRunAttempt(target.repo, run.id, 1);
              if (!first.run_started_at) {
                throw new Error(
                  `${target.repo} run ${run.id} attempt 1 has no run_started_at`,
                );
              }
              timings.firstAttemptStartedAt = first.run_started_at;
            }
            if (target.guardJob && run.conclusion === "success") {
              timings.didNothing = didNothing(jobs, target.guardJob);
            }
            // Only a finished attempt's jobs are final.
            if (run.conclusion) fetched[key] = timings;
            lookups += 1;
          }
          seen[key] = timings;
          Object.assign(run, timings);
        });

        // Runs GitHub no longer lists come back from the record, enriched as
        // they were when it was written: they can't be looked up again, as
        // their jobs went with them.
        const listedIds = new Set(inWindow.map((run) => run.id));
        recorded[target.key] = mergeRuns(
          inWindow,
          history.runs[target.key],
          historySince,
        );
        inWindow = recorded[target.key].filter(
          (run) => Date.parse(run.startedAt) >= since,
        );
        const kept = inWindow.filter((run) => !listedIds.has(run.id)).length;
        keptFromHistory[target.key] = kept;
        const skipped = inWindow.filter((run) => run.didNothing).length;

        await writeJson(path.join(OUT, "runs", `${target.key}.json`), inWindow);
        collected[target.key] = inWindow.length;

        // Every flow here runs at least daily, so an empty window is the run
        // history failing to come back rather than a flow that stopped. It is
        // carried through to the report as "no data" instead of as a zero,
        // because a zero renders as 0% succeeded - a flow that reported nothing
        // reading as a flow that failed everything.
        if (!inWindow.length) empty.push(target.name);

        return `${inWindow.length} in ${RUN_WINDOW_DAYS}d${skipped ? ` (${skipped} did nothing)` : ""}${
          kept ? `, ${kept} of them kept from the run history` : ""
        }${
          retried ? " after an empty first answer" : ""
        }${inWindow.length ? "" : " — nothing came back, reporting as no data"}`;
      },
    );
  }

  if (empty.length) {
    console.warn(
      `  ! no run history came back for ${empty.join(", ")} — reported as missing, not as zero`,
    );
  }

  if (Object.keys(seen).length) {
    await writeJson(
      TIMINGS_CACHE,
      Object.fromEntries(
        Object.entries(seen).filter(
          ([key]) => timingsCache[key] || fetched[key],
        ),
      ),
    );
    console.log(
      `  ${lookups} job lookups, ${Object.keys(seen).length - lookups} from cache`,
    );
  }

  // Saved by the workflow's `save-run-history` job, and only when this build
  // read the record or found there wasn't one. A flow `step` skipped carries
  // its recorded runs forward untouched.
  const historyFile = path.join(OUT, "run-history.json");
  if (history.state === "unavailable") {
    await rm(historyFile, { force: true });
  } else {
    await writeJson(historyFile, {
      version: RUN_HISTORY_VERSION,
      savedAt: new Date().toISOString(),
      days: RUN_HISTORY_DAYS,
      runs: { ...history.runs, ...recorded },
    });
  }

  await writeJson(path.join(OUT, "runs", "meta.json"), {
    windowDays: RUN_WINDOW_DAYS,
    collectedAt: new Date().toISOString(),
    counts: collected,
    history: { state: history.state, kept: keptFromHistory },
  });
}

async function main() {
  await mkdir(OUT, { recursive: true });
  console.log(
    `Fetching source data into ./source-data${hasToken ? "" : " (no token — public rate limit)"}`,
  );
  await fetchPipelineOutput();
  await fetchCombinedHistory();
  await fetchSparseHistory();
  await fetchOccasionRules();
  await fetchMatchedHistory();
  await fetchTransformed();
  await fetchNormaliser();
  await fetchLlmUsage();
  await fetchLlmVenueUsage();
  await fetchVenueHealth();
  await fetchBandwidth();
  await fetchMovie404Log();
  await fetchWorkflowRuns();
  await writeFile(
    path.join(OUT, "fetched-at.json"),
    JSON.stringify({ fetchedAt: new Date().toISOString() }),
  );
  console.log("Source data ready.");
}

await main();
