// The site's own record of workflow runs, kept because GitHub's is not one.
//
// Since 1 October 2026 GitHub deletes a workflow run outright once it is older
// than the org's "check, workflow run, status, artifact and log retention"
// setting. Before then that setting only cleared logs and artifacts, and this
// org's was 14 days - set for logs, long before it meant anything else. Nothing
// failed when the meaning changed: the run list simply got shorter, and for
// most of November every flow's 30-day window held 14 days of runs, labelled
// 30. See https://github.blog/changelog/2026-08-27-actions-retention-will-cover-checks-workflow-runs-and-statuses/
//
// So every build merges the runs GitHub still lists into this record and
// carries the result forward. A run GitHub has deleted stays in the window for
// as long as it belongs there, whatever the retention setting becomes. The
// record lives as a release asset on this repo - durable, unlike the Actions
// cache, which GitHub also evicts - and is written by the build workflow's
// `save-run-history` job, the only part of it allowed to write.
//
// It is replaced the way data-analysed's rolling-log.sh replaces its logs: the
// new copy is uploaded under a staged name first and only renamed into place
// once it is there, so a failed upload costs one build's additions, never the
// record. A build that dies between deleting the old copy and renaming the new
// one leaves only the staged copy, which already holds everything, so `load`
// picks that up instead.

import path from "node:path";
import { api, downloadAsset, readJson } from "./github.mjs";

export const RUN_HISTORY_TAG = "run-history";
export const RUN_HISTORY_ASSET = "run-history.json";
export const RUN_HISTORY_STAGED_PREFIX = "run-history.staged-";
export const RUN_HISTORY_VERSION = 1;
// Set by Actions; overridable so the save can be tried against a stand-in.
export const GITHUB_API =
  process.env.GITHUB_API_URL || "https://api.github.com";

export function stagedName(runId) {
  return `${RUN_HISTORY_STAGED_PREFIX}${runId}.json`;
}

// The asset to read: the settled copy if there is one, otherwise the newest
// staged copy a broken publish left behind.
export function pickHistoryAsset(assets) {
  const settled = assets.find((asset) => asset.name === RUN_HISTORY_ASSET);
  if (settled) return settled;
  return (
    assets
      .filter((asset) => asset.name.startsWith(RUN_HISTORY_STAGED_PREFIX))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
  );
}

// `state` says whether what came back can be built on:
//
//   loaded       - the record, read whole.
//   none         - there is no record yet. The first build starts one.
//   unavailable  - there is a record and it could not be read. The build goes
//                  on with what GitHub lists, but must not save: a record
//                  rebuilt from the list alone would quietly drop every run
//                  GitHub has already deleted.
export async function loadRunHistory(repo, cacheDir) {
  let release;
  try {
    release = await api(
      `${GITHUB_API}/repos/${repo}/releases/tags/${RUN_HISTORY_TAG}`,
      `${repo} ${RUN_HISTORY_TAG} release`,
    );
  } catch (error) {
    if (error.status === 404) return { state: "none", runs: {} };
    return { state: "unavailable", runs: {}, reason: error.message };
  }

  const asset = pickHistoryAsset(release.assets ?? []);
  if (!asset) return { state: "none", runs: {} };

  try {
    const file = await downloadAsset(
      asset,
      path.join(cacheDir, "run-history-download.json"),
    );
    const record = await readJson(file);
    if (record?.version !== RUN_HISTORY_VERSION || !record.runs) {
      throw new Error(
        `${asset.name} is version ${record?.version}, expected ${RUN_HISTORY_VERSION}`,
      );
    }
    return { state: "loaded", runs: record.runs, asset: asset.name };
  } catch (error) {
    return { state: "unavailable", runs: {}, reason: error.message };
  }
}

// What GitHub lists now, plus every recorded run it no longer does. A run in
// both is taken from the list: it may have been re-run since it was recorded,
// and the list has its latest attempt. Recorded runs from before `sinceMs` are
// dropped. Oldest first, as the record is kept.
export function mergeRuns(listed, recorded = [], sinceMs = 0) {
  const byId = new Map();
  for (const run of recorded) byId.set(run.id, run);
  for (const run of listed) byId.set(run.id, run);
  return [...byId.values()]
    .filter((run) => Date.parse(run.startedAt) >= sinceMs)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
