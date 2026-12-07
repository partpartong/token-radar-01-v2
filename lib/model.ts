// Launch-readiness model for token-radar-01.
//
// Scores every pre-token protocol on four factors and turns the score into an
// implied fully-diluted valuation. All calibration constants below were
// measured first-hand from the DefiLlama protocol set as of 2026-11-14
// (floor $50M TVL, 758 protocols, 614 pre-token, 144 live-token):
//
//   - base multiple 0.2460 = median mcap/TVL over the 119 live-token,
//     non-CEX comparables with mcap > 0.
//   - change_7d median -7.95 across pre-token protocols (4 nulls).
//   - age median 634 days; 75 protocols have no listed_at.
//   - category pre-token median 7d (n >= 3): RWA -0.0, Basis Trading -0.1,
//     Yield -1.6, Derivatives -2.6; everything else falls back to the
//     global median -7.95.
//
// The board is the watchlist (40) plus the clean early set: pre-token
// protocols with TVL >= $10M, excluding CEX / Bridge / Canonical Bridge /
// Liquid Staking / Liquid Restaking / Restaked BTC and excluding names that
// are exchange-prefixed, version-suffixed or wrapped-staked. That set is
// 248 rows, 288 with the watchlist.

export interface ProtocolRow {
  slug: string;
  name: string;
  category: string;
  /** Total value locked in USD. */
  tvl: number;
  /** 7-day TVL change in percent, or null when DefiLlama reports none. */
  change7d: number | null;
  /** Listing date as ISO string, or null when unknown. */
  listedAt: string | null;
  /** True when the protocol already has a live token. */
  hasToken: boolean;
  /** Market cap in USD when a live token exists, else null. */
  mcap: number | null;
  /** First chain the protocol runs on, or null when unknown (farm plans name it). */
  chain: string | null;
}

export interface ModelContext {
  /** Snapshot date the board is computed for (ISO date). */
  asOf: string;
  /** Median mcap/TVL of the live-token comparables. */
  baseMultiple: number;
  /** Global pre-token median 7d change, used when a category has too few values. */
  globalMedian7d: number;
  /** Per-category pre-token median 7d change (only categories with n >= 3). */
  categoryMedian7d: Record<string, number>;
  /** Minimum TVL for the early set. */
  earlyFloorTvl: number;
  /** log10 bounds used to normalise the scale factor. */
  scaleLogMin: number;
  scaleLogMax: number;
}

/** The calibrated context for the 2026-11-14 snapshot. */
export const CALIBRATED: ModelContext = {
  asOf: "2026-11-14",
  baseMultiple: 0.246,
  globalMedian7d: -7.95,
  categoryMedian7d: {
    RWA: -0.0,
    "Basis Trading": -0.1,
    Yield: -1.6,
    Derivatives: -2.6,
  },
  earlyFloorTvl: 10_000_000,
  // log10($10M) .. log10($10.41B, the largest early-set TVL, morpho-blue).
  scaleLogMin: 7,
  scaleLogMax: 10.0174,
};

/** Weights of the four readiness factors. They sum to 1. */
export const WEIGHTS = { velocity: 0.4, maturity: 0.25, scale: 0.2, category: 0.15 } as const;

/** Categories that never enter the early set. */
export const EXCLUDED_CATEGORIES = new Set([
  "CEX",
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
]);

const CHANGE_MIN = -60;
const CHANGE_MAX = 120;
const MATURITY_CAP_DAYS = 1095;
const NULL_LISTED_AGE_DAYS = 365;

/** Clamp a 7d change into the calibration window. */
export function clampChange7d(x: number): number {
  return Math.min(CHANGE_MAX, Math.max(CHANGE_MIN, x));
}

/** Velocity: clamped 7d change mapped linearly onto [0, 1]. */
export function velocityScore(change7d: number | null, ctx: ModelContext = CALIBRATED): number {
  const x = change7d === null ? ctx.globalMedian7d : change7d;
  return (clampChange7d(x) - CHANGE_MIN) / (CHANGE_MAX - CHANGE_MIN);
}

function ageDays(row: ProtocolRow, ctx: ModelContext): number {
  if (!row.listedAt) return NULL_LISTED_AGE_DAYS;
  const listed = Date.parse(row.listedAt);
  if (Number.isNaN(listed)) return NULL_LISTED_AGE_DAYS;
  const days = (Date.parse(ctx.asOf) - listed) / 86_400_000;
  return Math.max(0, days);
}

/** Maturity: age in days over the 3-year cap, capped at 1. */
export function maturityScore(row: ProtocolRow, ctx: ModelContext = CALIBRATED): number {
  return Math.min(1, ageDays(row, ctx) / MATURITY_CAP_DAYS);
}

/** Scale: log10(TVL) normalised between the early-set floor and ceiling. */
export function scaleScore(tvl: number, ctx: ModelContext = CALIBRATED): number {
  const v = (Math.log10(Math.max(1, tvl)) - ctx.scaleLogMin) / (ctx.scaleLogMax - ctx.scaleLogMin);
  return Math.min(1, Math.max(0, v));
}

/** Category heat: the category's pre-token median 7d change, mapped like velocity. */
export function categoryScore(category: string, ctx: ModelContext = CALIBRATED): number {
  const median = Object.prototype.hasOwnProperty.call(ctx.categoryMedian7d, category)
    ? ctx.categoryMedian7d[category]
    : ctx.globalMedian7d;
  return (clampChange7d(median) - CHANGE_MIN) / (CHANGE_MAX - CHANGE_MIN);
}

/** Launch readiness R in [0, 1]: 0.40 velocity + 0.25 maturity + 0.20 scale + 0.15 category heat. */
export function readiness(row: ProtocolRow, ctx: ModelContext = CALIBRATED): number {
  return (
    WEIGHTS.velocity * velocityScore(row.change7d, ctx) +
    WEIGHTS.maturity * maturityScore(row, ctx) +
    WEIGHTS.scale * scaleScore(row.tvl, ctx) +
    WEIGHTS.category * categoryScore(row.category, ctx)
  );
}

/**
 * Implied fully-diluted valuation: TVL x base multiple x (0.2 + 3.8 R^2).
 * The quadratic term rewards high-readiness launches; at R = 1 the
 * multiplier is 4x the base multiple, at R = 0 it is 0.2x.
 */
export function impliedValuation(row: ProtocolRow, ctx: ModelContext = CALIBRATED): number {
  const r = readiness(row, ctx);
  return Math.round(row.tvl * ctx.baseMultiple * (0.2 + 3.8 * r * r));
}

// ---------------------------------------------------------------------------
// Early-set eligibility
// ---------------------------------------------------------------------------

const EXCHANGE_PREFIXES = /^(binance|coinbase|kraken|okx|bybit|bitget|huobi|kucoin|gemini|bitstamp|mexc|gate\.io)\b/i;
const VERSION_SUFFIX = /\s+v\d+(\.\d+)*$/i;
const WRAPPED_STAKED = /^(w|wrapped|st)[a-z]+/i;

export function isExchangePrefixed(name: string): boolean {
  return EXCHANGE_PREFIXES.test(name.trim());
}

export function isVersionSuffixed(name: string): boolean {
  return VERSION_SUFFIX.test(name.trim());
}

export function isWrappedStaked(name: string): boolean {
  return WRAPPED_STAKED.test(name.trim());
}

/** True when a pre-token protocol belongs in the clean early set. */
export function isEarlyEligible(row: ProtocolRow, ctx: ModelContext = CALIBRATED): boolean {
  if (row.hasToken) return false;
  if (row.tvl < ctx.earlyFloorTvl) return false;
  if (EXCLUDED_CATEGORIES.has(row.category)) return false;
  if (isExchangePrefixed(row.name)) return false;
  if (isVersionSuffixed(row.name)) return false;
  if (isWrappedStaked(row.name)) return false;
  return true;
}

export interface ScoredRow {
  row: ProtocolRow;
  readiness: number;
  implied: number;
}

/** Score a set of rows and return them sorted by readiness, highest first. */
export function rankBoard(rows: ProtocolRow[], ctx: ModelContext = CALIBRATED): ScoredRow[] {
  return rows
    .map((row) => ({ row, readiness: readiness(row, ctx), implied: impliedValuation(row, ctx) }))
    .sort((a, b) => b.readiness - a.readiness || b.row.tvl - a.row.tvl);
}
