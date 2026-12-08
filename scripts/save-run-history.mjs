// Publishes source-data/run-history.json, written by the fetch step, as the
// `run-history` release asset on this repo - see lib/run-history.mjs for why
// the record exists and how it is replaced.
//
//   node scripts/save-run-history.mjs <file>
//
// Run by the build workflow's `save-run-history` job, which alone holds
// `contents: write`; the build job runs `npm ci` and keeps read-only. Needs
// GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID. Dependency-free, so that
// job needs no install.

import { readFile } from "node:fs/promises";
import {
  GITHUB_API,
  RUN_HISTORY_ASSET,
  RUN_HISTORY_STAGED_PREFIX,
  RUN_HISTORY_TAG,
  RUN_HISTORY_VERSION,
  stagedName,
} from "./lib/run-history.mjs";

const file = process.argv[2];
const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const runId = process.env.GITHUB_RUN_ID ?? "local";
if (!file || !token || !repo) {
  console.error(
    "usage: GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/save-run-history.mjs <file>",
  );
  process.exit(2);
}

const API = `${GITHUB_API}/repos/${repo}`;
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(method, url, { body, contentType, allow404 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "clusterflick-manage-site",
          Authorization: `Bearer ${token}`,
          ...(contentType ? { "Content-Type": contentType } : {}),
        },
        body,
      });
    } catch (error) {
      if (attempt === 4) throw error;
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    if (response.ok) {
      return response.status === 204 ? null : response.json();
    }
    if (response.status === 404 && allow404) return null;
    const text = await response.text();
    if (!RETRYABLE.has(response.status) || attempt === 4) {
      throw new Error(`${method} ${url} answered ${response.status}: ${text}`);
    }
    await sleep(2000 * 2 ** attempt);
  }
}

const contents = await readFile(file);
const record = JSON.parse(contents);
if (record.version !== RUN_HISTORY_VERSION || !record.runs) {
  throw new Error(
    `${file} is not a version ${RUN_HISTORY_VERSION} run history`,
  );
}

const release =
  (await request("GET", `${API}/releases/tags/${RUN_HISTORY_TAG}`, {
    allow404: true,
  })) ??
  (await request("POST", `${API}/releases`, {
    contentType: "application/json",
    body: JSON.stringify({
      tag_name: RUN_HISTORY_TAG,
      name: "Workflow run history",
      body: "This site's own record of pipeline workflow runs, kept because GitHub deletes runs older than the org's retention setting. Written by every build; see scripts/lib/run-history.mjs.",
      make_latest: "false",
    }),
  }));

// 1. The new copy, under a name nothing reads while a settled copy exists.
const staged = stagedName(runId);
for (const asset of release.assets ?? []) {
  if (asset.name === staged) {
    await request("DELETE", `${API}/releases/assets/${asset.id}`, {
      allow404: true,
    });
  }
}
const uploadUrl = release.upload_url.replace(/\{.*\}$/, "");
const uploaded = await request(
  "POST",
  `${uploadUrl}?name=${encodeURIComponent(staged)}`,
  { body: contents, contentType: "application/json" },
);

// 2. Only once it's there: the old settled copy, and staged copies earlier
// publishes left behind, go.
for (const asset of release.assets ?? []) {
  if (
    asset.id !== uploaded.id &&
    (asset.name === RUN_HISTORY_ASSET ||
      asset.name.startsWith(RUN_HISTORY_STAGED_PREFIX))
  ) {
    await request("DELETE", `${API}/releases/assets/${asset.id}`, {
      allow404: true,
    });
  }
}

// 3. The new copy takes the settled name.
await request("PATCH", `${API}/releases/assets/${uploaded.id}`, {
  contentType: "application/json",
  body: JSON.stringify({ name: RUN_HISTORY_ASSET }),
});

const runs = Object.values(record.runs).flat().length;
console.log(
  `Saved ${runs} runs (${Math.round(contents.length / 1024)}KB) to ${repo}@${RUN_HISTORY_TAG}/${RUN_HISTORY_ASSET}`,
);
