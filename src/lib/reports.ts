// Types for the JSON the build step writes into src/generated, plus the single
// place those files are imported.
//
// They are declared here rather than inferred from the JSON because the files
// are generated and git-ignored: inference would make the types depend on
// whichever snapshot happened to be on disk, and a fresh clone would have no
// types at all. Run `npm run prepare-data` before building.

import overviewJson from "@/generated/overview.json";
import catalogueJson from "@/generated/catalogue.json";
import llmJson from "@/generated/llm.json";
import pipelineJson from "@/generated/pipeline.json";
import healthJson from "@/generated/health.json";
import bandwidthJson from "@/generated/bandwidth.json";
import accessibilityJson from "@/generated/accessibility.json";
import occasionsJson from "@/generated/occasions.json";
import matchedJson from "@/generated/matched.json";
import movie404Json from "@/generated/movie-404.json";

export type ReleaseInfo = {
  tag: string;
  publishedAt: string;
  sizeBytes?: number;
};

export type MovieSummary = {
  id: string;
  title: string;
  year: string | null;
  categories: string[];
  venues: { id: string; name: string }[];
  showings: number;
  performances: number;
  nextPerformance: number | null;
  // The listing's page on clusterflick.com.
  url: string;
};

export type SilentVenue = {
  id: string;
  name: string;
  type: string | null;
  programming: string | null;
  url: string | null;
};

// A listing with no single film of its own that resolved into several - a
// double bill, a marathon, a shorts block. Matched, despite `isUnmatched`.
export type ResolvedListing = MovieSummary & {
  parts: {
    id: string;
    title: string;
    year: string | null;
    hasPoster: boolean;
  }[];
};

export type FieldCoverage = {
  key: string;
  label: string;
  present: number;
  total: number;
  coverage: number;
  examples: MovieSummary[];
};

// A matched listing whose title normalises differently from the TMDB title it
// matched - so the match came from the LLM (or a forced match), not the
// normaliser. Grouped by the pair.
export type NormaliserPair = {
  key: string;
  venueTitle: string;
  tmdbTitle: string;
  kind: "article" | "spacing" | "extra words" | "different title";
  tmdb: { id: number; title: string };
  listings: number;
  // As the venue wrote it, linking to that venue's listing.
  examples: { title: string; url: string | null }[];
  venues: { id: string; name: string }[];
  url: string | null;
};

// A film a flapping listing sat under in one run or another.
export type FlappingFilm = {
  id: string;
  title: string;
  matched: boolean;
  // Its page on clusterflick.com, while it is still in the latest release.
  url: string | null;
};

// A group of listings flipping between the same films. Each listing's timeline
// has one entry per release: an index into `films`, or null where it was not
// listed.
export type MatchFlapGroup = {
  key: string;
  films: FlappingFilm[];
  kind: "sometimes unmatched" | "between films";
  venues: { id: string; name: string }[];
  listings: {
    id: string;
    venue: { id: string; name: string };
    switches: number;
    lastFlipAt: string | null;
    timeline: (number | null)[];
  }[];
  switches: number;
  lastFlipAt: string | null;
};

// A venue whose listings dropped out of a release and came back, while they
// still had performances to come. Each listing's timeline is "in", "out" for a
// run missed that way, or null for any other run it was not listed in - before
// its first, after its last, or a gap it left with nothing left to show.
export type PresenceFlapGroup = {
  key: string;
  venue: { id: string; name: string; url: string | null };
  listings: {
    id: string;
    film: FlappingFilm;
    timeline: ("in" | "out" | null)[];
    dropouts: number;
    missedRuns: number;
    lastReturnAt: string | null;
    // Still in the latest release with a performance to come.
    live: boolean;
  }[];
  // Per release: how many of these listings were missing, and how many
  // listings the venue carried in all.
  missing: number[];
  venueListings: number[];
  dropouts: number;
  liveListings: number;
  lastReturnAt: string | null;
};

export type FlappingRelease = { tag: string; publishedAt: string };

export type CatalogueReport = {
  release: { combined: ReleaseInfo; matched: ReleaseInfo };
  generatedAt: string;
  totals: {
    movies: number;
    venues: number;
    people: number;
    performances: number;
    upcomingPerformances: number;
    filmListings: number;
    nonFilmListings: number;
  };
  matching: {
    matched: number;
    unmatchedFilms: number;
    unmatchedNonFilms: number;
    resolvedFilms: number;
    resolvedNonFilms: number;
    filmMatchRate: number;
  };
  resolved: ResolvedListing[];
  byCategory: {
    categories: string;
    total: number;
    unmatched: number;
    resolved: number;
  }[];
  unmatchedFilms: MovieSummary[];
  unmatchedOther: MovieSummary[];
  fieldCoverage: FieldCoverage[];
  ratingCoverage: {
    key: string;
    label: string;
    present: number;
    total: number;
    coverage: number;
  }[];
  byVenue: {
    id: string;
    name: string;
    type: string | null;
    url: string | null;
    filmShowings: number;
    unmatched: number;
    missRate: number;
  }[];
  silentVenues: {
    cinemas: SilentVenue[];
    venues: SilentVenue[];
    hosts: SilentVenue[];
    unknown: SilentVenue[];
    total: number;
  };
  normaliser: {
    source: {
      transformed: { tag: string; publishedAt: string; venues: number };
      scripts: { sha: string; committedAt: string };
    };
    checked: number;
    mismatched: number;
    pairs: NormaliserPair[];
  };
  flapping: {
    releases: FlappingRelease[];
    listingsSeen: number;
    match: {
      listings: number;
      settled: number;
      settledRuns: number;
      groups: MatchFlapGroup[];
    };
    presence: {
      listings: number;
      liveListings: number;
      groups: PresenceFlapGroup[];
    };
  };
};

export type LlmDay = {
  date: string;
  runs: number;
  calls: number;
  cacheHits: number;
  cacheMisses: number;
  cacheHitRate: number;
  // Over the runs after the day's first, which is always cold. Null until the
  // day has a second run.
  warmCacheHitRate: number | null;
  promptTokens: number;
  candidatesTokens: number;
  estimatedCostUsd: number;
  unpriced: boolean;
  // A run that day had a transform group fail, so the figures are a floor.
  partial: boolean;
};

export type LlmCallSite = {
  name: string;
  calls: number;
  cacheMisses: number;
  missRate: number;
  estimatedCostUsd: number;
  costPerThousandCalls: number;
  byDay: {
    date: string;
    calls: number;
    cacheMisses: number;
    estimatedCostUsd: number;
  }[];
};

// What one venue asked of the LLM on a single transform run.
export type LlmVenueUsage = {
  venueId: string;
  calls: number;
  cacheMisses: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  maxPromptChars: number;
  callSites: { name: string; calls: number; cacheMisses: number }[];
};

export type LlmReport = {
  empty: boolean;
  window: {
    windowDays: number;
    firstDate: string;
    lastDate: string;
    runs: number;
    days: number;
  };
  totals: {
    estimatedCostUsd: number;
    calls: number;
    promptTokens: number;
    candidatesTokens: number;
  };
  latest: {
    day: LlmDay;
    runAt: string | null;
    runId: number;
    venuesWithLlmUsage: number;
    venueCount: number;
  };
  costPerDay: {
    mean: number;
    median: number;
    p90: number;
    max: number;
    weekOnWeek: number | null;
  };
  projection: {
    month: string;
    daysSoFar: number;
    daysInMonth: number;
    spentSoFar: number;
    projected: number;
  };
  days: LlmDay[];
  months: (LlmDay & { month: string; days: number; costPerDay: number })[];
  callSites: LlmCallSite[];
  largestPrompts: {
    venueId: string;
    appearances: number;
    maxPromptChars: number;
    callSites: string[];
  }[];
  venueUsage:
    | {
        available: true;
        runId: number;
        runAt: string;
        venueCount: number;
        venues: LlmVenueUsage[];
      }
    | { available: false; reason: string; venues: [] };
  runs: {
    runId: number;
    date: string;
    at: string | null;
    calls: number;
    cacheHitRate: number;
    estimatedCostUsd: number;
    promptTokens: number;
    venuesWithLlmUsage: number;
    venueCount: number;
    byProvider: LlmProviderUsage[];
    // The transform groups that didn't finish; empty on a complete run.
    failedGroups: string[];
  }[];
};

// One provider's share of a single transform run. Provider is read from the
// call-site name, since the log does not record it.
export type LlmProviderUsage = {
  provider: "Jev" | "Gemini";
  calls: number;
  cacheMisses: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  callSites: {
    name: string;
    calls: number;
    cacheMisses: number;
    estimatedCostUsd: number;
  }[];
};

export type WorkflowRunRef = {
  id: number;
  attempt: number;
  conclusion: string | null;
  event: string;
  startedAt: string;
  updatedAt: string;
  url: string;
  displayTitle: string;
  didNothing?: boolean;
  queuedMs?: number | null;
  executionMs?: number | null;
};

export type DurationSpread = {
  count: number;
  meanMs: number | null;
  medianMs: number | null;
  p90Ms: number | null;
  maxMs: number | null;
};

// Job durations by the machine that ran them — see `runnerReport` in
// scripts/lib/report-pipeline.mjs.
export type RunnerJob = {
  name: string;
  // Per runner group that ran this job, its median duration each day in
  // `RunnerReport.days`. Null on a day that group didn't run it.
  daily: Record<string, (number | null)[]>;
  latest: {
    startedAt: string;
    ms: number;
    runner: string;
    group: string;
    runUrl: string;
  };
  // The runs before the latest on the same runner group, up to
  // `previousRuns` of them. Null when the latest was its first there.
  previous: { runs: number; meanMs: number } | null;
};

export type RunnerReport = {
  groups: { key: string; runners: number }[];
  days: string[];
  previousRuns: number;
  jobs: RunnerJob[];
};

export type WorkflowReport = {
  key: string;
  name: string;
  repo: string;
  workflow: string;
  reportsUnassisted: boolean;
  // Why the unassisted figure is left blank, when it is.
  unassistedGap: string | null;
  // Whole days between the oldest run collected and the collection; null with
  // no runs. `shortHistory` when that falls well short of the window, so every
  // figure here covers fewer days than the page says.
  historyDays: number | null;
  shortHistory: boolean;
  skippedNoOps: number;
  superseded: number;
  runs: number;
  succeeded: number;
  // Null when no run history came back at all — which is not the same fact as
  // "none of them succeeded", and must not render as 0%.
  successRate: number | null;
  unassisted: number | null;
  unassistedRate: number | null;
  // Whether the flow re-runs itself once on failure, and how many runs that
  // recovered - counted in `unassisted`. Null where there is no re-run.
  reportsAutoRerun: boolean;
  autoRecovered: number | null;
  // Wall-clock, attempt 1's start to the run's end, over the runs the
  // automatic re-run recovered.
  timeToReleaseAfterRerun: DurationSpread;
  assistedRuns: number;
  duration: DurationSpread;
  queue: DurationSpread;
  conclusions: { conclusion: string; count: number }[];
  byDay: {
    date: string;
    runs: number;
    succeeded: number;
    failed: number;
    medianDurationMs: number | null;
  }[];
  // First-attempt successes carry `durationMs`; runs the automatic re-run
  // recovered carry `timeToReleaseMs` instead, and start at attempt 1's start.
  durationSeries: {
    id: number;
    startedAt: string;
    durationMs: number | null;
    timeToReleaseMs: number | null;
    queuedMs: number | null;
  }[];
  byRunner: RunnerReport | null;
  recentFailures: {
    id: number;
    startedAt: string;
    conclusion: string | null;
    attempt: number;
    event: string;
    title: string;
    url: string;
  }[];
  lastRun: WorkflowRunRef | null;
};

export type PipelineReport = {
  windowDays: number;
  collectedAt: string;
  workflows: WorkflowReport[];
};

export type HealthVenue = {
  venue: string;
  granularity: string;
  metric: string | null;
  probes: number;
  failures: number;
  failureRate: number;
  emptyAnswers: number;
  films: {
    latest: number | null;
    median: number | null;
    min: number | null;
    max: number | null;
  };
  dates: number | null;
  metricValue: number | null;
  durationMs: { median: number | null; p90: number | null };
  requests: number | null;
  lastProbedAt: string;
  stillProbed: boolean;
  latestFailed: boolean;
  currentOutage: {
    since: string;
    probes: number;
    lastOkAt: string | null;
    kind: string;
    message: string | null;
  } | null;
  failureSummary: {
    kinds: { kind: string; count: number }[];
    messages: {
      kind: string;
      message: string | null;
      count: number;
      firstAt: string;
      lastAt: string;
    }[];
  };
  series: (number | null)[];
};

export type HealthReport = {
  empty: boolean;
  window: {
    firstDay: string;
    lastDay: string;
    days: number;
    cycles: number;
    probes: number;
    venues: number;
  };
  totals: {
    failures: number;
    failureRate: number;
    venuesWithFailures: number;
    venuesProbedNow: number;
    failingNow: string[];
  };
  byCycle: {
    at: string;
    probes: number;
    failures: number;
    failureRate: number;
  }[];
  cycles: string[];
  venues: HealthVenue[];
  failures: {
    venue: string;
    at: string;
    day: string;
    kind: string;
    message: string | null;
    status: number | null;
    durationMs: number;
  }[];
};

export type OverviewReport = {
  fetchedAt: string;
  dataGeneratedAt: string;
  release: { combined: ReleaseInfo; matched: ReleaseInfo };
  catalogue: {
    movies: number;
    venues: number;
    upcomingPerformances: number;
    filmMatchRate: number;
    unmatchedFilms: number;
    posterCoverage: number | null;
  };
  llm: {
    latestDate: string;
    latestCost: number;
    // The warm rate - see LlmDay.
    latestCacheHitRate: number | null;
    meanCostPerDay: number;
    weekOnWeek: number | null;
    projection: LlmReport["projection"];
    sparkline: number[];
  } | null;
  pipeline: {
    windowDays: number;
    workflows: {
      key: string;
      name: string;
      runs: number;
      successRate: number | null;
      reportsUnassisted: boolean;
      unassistedRate: number | null;
      unassistedGap: string | null;
      historyDays: number | null;
      shortHistory: boolean;
      medianDurationMs: number | null;
      lastRun: WorkflowRunRef | null;
    }[];
  };
  health: {
    days: number;
    venues: number;
    probes: number;
    failureRate: number;
    venuesProbedNow: number;
    failingNow: string[];
  } | null;
  accessibility: {
    lost: number;
    appeared: number;
    sourcesMeasured: number;
    days: number;
    worst: { source: string; tag: AccessibilityTag }[];
  } | null;
  occasions: {
    lost: number;
    appeared: number;
    sourcesMeasured: number;
    days: number;
    flagsFrom: string | null;
    worst: { source: string; occasion: OccasionKey }[];
  } | null;
  matched: {
    flags: { source: MatchedSource; kind: MatchedFlagKind }[];
    sources: number;
    days: number;
  } | null;
  movie404: {
    days: number;
    deploys: number;
    lost: number;
    redirected: number;
    review: number;
    lostFilms: number;
    latestAt: string;
  } | null;
  bandwidth: {
    latestComplete: { date: string; bytes: number } | null;
    meanPerDay: number | null;
    cycle: {
      start: string;
      end: string;
      soFar: number;
      projected: number | null;
      elapsed: number;
      length: number;
    };
    sparkline: (number | null)[];
    latestReadingAt: string | null;
  } | null;
};

// One London day of data usage, from whichever source counted it best: the
// router when its readings cover the whole day, Smarty otherwise, or the two
// joined at a Smarty import made partway through the day. `down` and `up` are
// only known from the router.
export type BandwidthDay = {
  date: string;
  source: "router" | "smarty" | "joined" | null;
  bytes: number | null;
  complete: boolean;
  down: number | null;
  up: number | null;
  // A joined day: Smarty's figure as imported, and when it was imported. The
  // router's part, after the import, is `down` and `up`.
  smartyPart: number | null;
  importedAt: string | null;
  resets: number;
  routerBytes: number | null;
  smartyBytes: number | null;
};

export type BandwidthInterval = {
  from: string;
  at: string;
  minutes: number;
  down: number;
  up: number;
  reset: boolean;
};

// A stretch of Retrieve's self-hosted jobs running, placed along the hourly
// chart: `start` and `end` are in bars, 0 being the first bar's left edge.
export type BandwidthRetrieve = {
  from: string;
  to: string;
  url: string;
  start: number;
  end: number;
};

export type BandwidthReport =
  | { empty: true }
  | {
      empty: false;
      generatedAt: string;
      window: { days: number; firstDate: string; lastDate: string };
      days: BandwidthDay[];
      perDay: {
        mean: number | null;
        max: number | null;
        completeDays: number;
      };
      latestComplete: BandwidthDay | null;
      cycle: {
        start: string;
        end: string;
        startDay: number;
        fromSmarty: boolean;
        length: number;
        elapsed: number;
        soFar: number;
        projected: number | null;
      };
      agreement: { days: number; difference: number } | null;
      router: {
        readings: number;
        firstAt: string;
        latestAt: string;
        resetDay: number | null;
        autoReset: boolean | null;
        recent: BandwidthInterval[];
        retrieves: BandwidthRetrieve[];
      } | null;
      smarty: {
        updatedAt: string;
        cycleStart: string;
        firstDate: string | null;
      } | null;
    };

export type AccessibilityTag =
  | "audioDescription"
  | "babyFriendly"
  | "dogFriendly"
  | "hardOfHearing"
  | "relaxed"
  | "subtitled";

// What happened to a label's share of a source's performances - an
// accessibility tag, an occasion: it is on nothing now, it has fallen to a
// fraction of where it sat, or it has appeared where it was all but absent.
export type ShareFlagKind = "gone" | "fall" | "new";
export type AccessibilityFlagKind = ShareFlagKind;

// A chain's venues share a site and a mapping, so a chain is one source; each
// venue is also a source of its own.
export type ShareSourceRef = {
  key: string;
  kind: "chain" | "venue";
  name: string;
  // The venue's id; null for a chain.
  id: string | null;
  venues: number;
};
export type AccessibilitySourceRef = ShareSourceRef;

export type ShareFlag<Key extends string> = {
  key: string;
  source: ShareSourceRef;
  tag: Key;
  kind: ShareFlagKind;
  // Shares of the source's performances: the median before the last three
  // weeks, and the last week pooled.
  baseline: number;
  current: number;
  // Tagged performances in the latest release, of `performances` listed.
  latest: number;
  performances: number;
  // The release after which the share never got back to half its baseline.
  since: string | null;
  // One share per release; null where the source listed too little to say.
  series: (number | null)[];
};
export type AccessibilityFlag = ShareFlag<AccessibilityTag>;

export type ShareSource<Key extends string> = ShareSourceRef & {
  chain: string | null;
  performances: number;
  tags: Partial<
    Record<
      Key,
      {
        latest: number;
        series: (number | null)[];
        baseline: number | null;
        current: number | null;
        kind: ShareFlagKind | null;
      }
    >
  >;
};
export type AccessibilitySource = ShareSource<AccessibilityTag>;

export type ShareWindow = {
  releases: number;
  firstAt: string;
  lastAt: string;
  days: number;
  recentDays: number;
  baselineGapDays: number;
};

export type AccessibilityReport =
  | { empty: true }
  | {
      empty: false;
      window: ShareWindow;
      releases: { tag: string; publishedAt: string }[];
      tags: {
        tag: AccessibilityTag;
        tagged: number;
        performances: number;
        share: number;
        series: number[];
      }[];
      totals: { lost: number; appeared: number; sourcesMeasured: number };
      flags: AccessibilityFlag[];
      sources: AccessibilitySource[];
    };

// `any` is a performance with any occasion at all; the rest are the
// `performance.occasions` keys the pipeline publishes.
export type OccasionKey =
  | "any"
  | "intro"
  | "qAndA"
  | "inConversation"
  | "panel"
  | "guestAppearance"
  | "liveScore"
  | "premiere"
  | "preview";

// A commit to the rules that read occasions, placed at the first release
// published after it - the release it first reached.
export type OccasionRuleChange = {
  sha: string;
  message: string;
  committedAt: string;
  url: string;
  releaseIndex: number;
};

export type OccasionFlag = ShareFlag<OccasionKey> & {
  // The rule change that reached the release the share changed at, if any.
  rule: { sha: string; message: string; url: string } | null;
};

export type OccasionsReport =
  | { empty: true }
  | {
      empty: false;
      window: ShareWindow & {
        // The first release carrying occasions, where the trend starts.
        publishedFrom: string;
        // Roughly when there will be enough history to flag anything; null
        // once there is.
        flagsFrom: string | null;
      };
      releases: { tag: string; publishedAt: string }[];
      kinds: {
        kind: OccasionKey;
        tagged: number;
        performances: number;
        share: number;
        series: number[];
      }[];
      // Of the performances with an occasion, the share naming who is
      // involved.
      named: {
        occasions: number;
        withNames: number;
        share: number;
        series: number[];
      };
      rules: OccasionRuleChange[];
      totals: { lost: number; appeared: number; sourcesMeasured: number };
      flags: OccasionFlag[];
      sources: ShareSource<OccasionKey>[];
    };

export type MatchedSource =
  | "bechdel"
  | "imdb"
  | "letterboxd"
  | "metacritic"
  | "moviedb"
  | "rottentomatoes";

// What has gone wrong with a source, most severe first: it is not in the
// latest release at all, none of its matches carry a score, the share that do
// has fallen, or it is matching a far smaller share of the films than usual.
export type MatchedFlagKind =
  "missing" | "unscored" | "scores-fell" | "matches-fell";

export type MatchedFlag = {
  key: string;
  source: MatchedSource;
  kind: MatchedFlagKind;
  // The first of the run of releases, ending at the latest, it has held in.
  since: string | null;
};

export type MatchedSourceReport = {
  source: MatchedSource;
  // Null when the source is missing from the latest release.
  // `coverage` is `matched` as a share of the films in the release.
  latest: {
    matched: number;
    scored: number;
    share: number;
    coverage: number;
  } | null;
  // Medians before the last fortnight; null without enough releases to say.
  baseline: { matched: number; share: number; coverage: number | null } | null;
  // One point per release; null where the source was missing.
  matchedSeries: (number | null)[];
  shareSeries: (number | null)[];
  coverageSeries: (number | null)[];
};

export type MatchedReport =
  | { empty: true }
  | {
      empty: false;
      window: {
        releases: number;
        firstAt: string;
        lastAt: string;
        days: number;
        baselineGapDays: number;
        fallRatio: number;
      };
      // `films`: how many films any source matched in the release.
      releases: { tag: string; publishedAt: string; films: number | null }[];
      flags: MatchedFlag[];
      sources: MatchedSourceReport[];
    };

// Why a film URL stopped being a page (`findLostUrls` in
// @clusterflick/catalogue): `retitled` is still a page under a new slug,
// `listing` an unmatched listing that went, `pruned` a departed page the
// registry forgot after a year, `lost` a showing film that left without a
// departed page (a fault), and `unknown` one compared against a map too old to
// say.
export type LostUrlKind =
  "retitled" | "listing" | "pruned" | "lost" | "unknown";

// One lost URL, with what the movie-redirects Worker does with it now.
export type LostUrl = {
  path: string;
  kind: LostUrlKind;
  // Present when it's worth a person's look, saying why.
  review?: string;
} & (
  | {
      outcome: "redirect";
      status: 301 | 302;
      location: string;
      rule: "id" | "title-hash" | "slug" | "fuzzy-slug";
    }
  | {
      outcome: "not-found";
      reason: "not-a-page" | "canonical" | "ambiguous" | "no-match";
    }
);

export type Movie404Deploy = {
  deployedAt: string;
  pages: number;
  lost: number;
  redirected: number;
  notFound: number;
  review: number;
};

export type Movie404Report =
  | { empty: true }
  | {
      empty: false;
      window: {
        days: number;
        deploys: number;
        firstAt: string;
        lastAt: string;
        totalDeploys: number;
      };
      totals: {
        lost: number;
        redirected: number;
        notFound: number;
        review: number;
        lostFilms: number;
      };
      byKind: Partial<Record<LostUrlKind, number>>;
      byOutcome: Record<string, number>;
      deploys: Movie404Deploy[];
      review: (LostUrl & { deployedAt: string })[];
      latest: {
        deployedAt: string;
        generatedAt: string;
        previousGeneratedAt: string;
        pages: { previous: number; current: number };
        lost: number;
        redirected: number;
        review: number;
        urls: LostUrl[];
      };
    };

// The generated JSON is the shape these builders write; the assertion is where
// that contract is stated, and the builders are the only thing that can break it.
export const overview = overviewJson as unknown as OverviewReport;
export const catalogue = catalogueJson as unknown as CatalogueReport;
export const llm = llmJson as unknown as LlmReport;
export const pipeline = pipelineJson as unknown as PipelineReport;
export const health = healthJson as unknown as HealthReport;
export const bandwidth = bandwidthJson as unknown as BandwidthReport;
export const accessibility =
  accessibilityJson as unknown as AccessibilityReport;
export const occasions = occasionsJson as unknown as OccasionsReport;
export const matched = matchedJson as unknown as MatchedReport;
export const movie404 = movie404Json as unknown as Movie404Report;
