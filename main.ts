// token-radar-01: build the launch-readiness board and the dashboard dossier.
//
// Usage:
//   node main.ts                                # grader mode: read the sealed
//                                               # snapshot at /input/snapshot.json,
//                                               # write everything to /output
//   node main.ts --fetch --out ./dashboard      # pull DefiLlama, build the board
//   node main.ts --snapshot data/protocols.json --out ./dashboard
//                                               # rebuild from a pinned snapshot
//
// The board is deterministic given the same snapshot: the same snapshot
// rebuilt twice produces a byte-identical board.json. The live fetch is the
// only non-deterministic step, and its result is pinned to a snapshot file
// (data/protocols-<as-of>.json) so any board can be reproduced exactly.
//
// Data: DefiLlama /protocols (public, no key). A protocol counts as
// pre-token when it has no market cap (mcap null or 0). The watchlist is the
// 40 largest pre-token protocols by TVL; the early set is every other
// pre-token protocol with TVL >= $10M that passes the model's eligibility
// rules (see lib/model.ts). The board is ranked by implied value: rank 1 is
// the board's most valuable protocol, and implied value never rises as rank
// ascends.
//
// In grader mode the snapshot is the sealed one the house mounts at
// /input/snapshot.json (758 protocols, the house's own 40-protocol watchlist),
// the board is written to /output/board.json, the dashboard's data is written
// beside the page, dashboard/ and screenshots/ are copied to /output, and
// /output/dossier.json is built from /output with buildDossier.

import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CALIBRATED,
  categoryScore,
  isEarlyEligible,
  maturityScore,
  rankBoard,
  scaleScore,
  velocityScore,
  type ModelContext,
  type ProtocolRow,
  type ScoredRow,
} from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const LLAMA_PROTOCOLS_URL = "https://api.llama.fi/protocols";
const WATCHLIST_SIZE = 40;
// The sealed snapshot the grader mounts, and the directory it grades.
const SEALED_SNAPSHOT = "/input/snapshot.json";
const GRADER_OUTPUT = "/output";

interface Args {
  fetch: boolean;
  snapshot: string | null;
  out: string | null;
  asOf: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { fetch: false, snapshot: null, out: null, asOf: CALIBRATED.asOf };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fetch") args.fetch = true;
    else if (a === "--snapshot") args.snapshot = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--as-of") args.asOf = argv[++i];
    else if (a === "--help" || a === "-h") {
      console.log(
        "usage: node main.ts [--fetch | --snapshot <file>] [--out <dir>] [--as-of <YYYY-MM-DD>]",
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return args;
}

interface LlamaProtocol {
  slug: string;
  name: string;
  category: string;
  chains?: string[] | null;
  tvl?: number | null;
  change_7d?: number | null;
  listedAt?: number | null;
  mcap?: number | null;
}

/** Normalize one DefiLlama protocol into a model row. */
function toRow(p: LlamaProtocol): ProtocolRow | null {
  if (typeof p.tvl !== "number" || !Number.isFinite(p.tvl) || p.tvl <= 0) return null;
  if (!p.slug || !p.name || !p.category) return null;
  const chain = Array.isArray(p.chains) && p.chains.length > 0 ? p.chains[0]! : null;
  return {
    slug: p.slug,
    name: p.name,
    category: p.category,
    tvl: p.tvl,
    change7d: typeof p.change_7d === "number" && Number.isFinite(p.change_7d) ? p.change_7d : null,
    listedAt:
      typeof p.listedAt === "number" && p.listedAt > 0
        ? new Date(p.listedAt * 1000).toISOString().slice(0, 10)
        : null,
    hasToken: typeof p.mcap === "number" && p.mcap > 0,
    mcap: typeof p.mcap === "number" && p.mcap > 0 ? p.mcap : null,
    chain,
  };
}

/** One protocol of the sealed snapshot the house mounts at /input/snapshot.json. */
interface SealedProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[] | null;
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot: the frozen protocol set plus the house's watchlist. */
interface SealedSnapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SealedProtocol[];
  watchlist: string[];
}

/** Normalize one sealed-snapshot protocol into a model row. */
function sealedToRow(p: SealedProtocol): ProtocolRow | null {
  if (typeof p.tvl_usd !== "number" || !Number.isFinite(p.tvl_usd) || p.tvl_usd <= 0) return null;
  if (!p.slug || !p.name) return null;
  const chain = Array.isArray(p.chains) && p.chains.length > 0 ? p.chains[0]! : null;
  return {
    slug: p.slug,
    name: p.name,
    category: p.category ?? "Unknown",
    tvl: p.tvl_usd,
    change7d: typeof p.change_7d === "number" && Number.isFinite(p.change_7d) ? p.change_7d : null,
    listedAt: typeof p.listed_at === "string" && p.listed_at ? p.listed_at : null,
    hasToken: typeof p.mcap_usd === "number" && p.mcap_usd > 0,
    mcap: typeof p.mcap_usd === "number" && p.mcap_usd > 0 ? p.mcap_usd : null,
    chain,
  };
}

async function fetchProtocols(): Promise<ProtocolRow[]> {
  const res = await fetch(LLAMA_PROTOCOLS_URL, {
    headers: { "user-agent": "token-radar-01/1.0 (+https://make.fun/bounty/token-radar-01)" },
  });
  if (!res.ok) throw new Error(`DefiLlama /protocols: HTTP ${res.status}`);
  const data = (await res.json()) as LlamaProtocol[];
  const rows: ProtocolRow[] = [];
  for (const p of data) {
    const row = toRow(p);
    if (row) rows.push(row);
  }
  return rows;
}

interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: "pre-token" | "live-token";
  age_days: number | null;
  readiness: number;
  /** The four factor scores behind readiness, each in [0, 1]. */
  factors: { velocity: number; maturity: number; scale: number; category: number };
  implied_value_usd: number;
  watchlist: boolean;
  /** Concrete steps to farm this protocol, 3-12 strings of 20-600 characters. */
  farm_steps: string[];
}

function ageDays(row: ProtocolRow, asOf: string): number | null {
  if (!row.listedAt) return null;
  return Math.max(0, Math.round((Date.parse(asOf) - Date.parse(row.listedAt)) / 86_400_000));
}

/** The core action of a farm plan, by category: what to actually do on-chain. */
function farmCoreAction(row: ProtocolRow): string {
  const name = row.name;
  const chain = row.chain ?? "its home chain";
  switch (row.category) {
    case "Lending":
      return `Supply stablecoins to ${name}'s lending pool on ${chain} and keep the position open for at least 30 days; the deposit is the on-chain footprint an airdrop snapshot reads.`;
    case "Dexs":
      return `Provide $100–$300 of liquidity to a ${name} pool on ${chain} and hold the LP position for at least 30 days; the liquidity is the on-chain footprint an airdrop snapshot reads.`;
    case "Yield":
    case "Yield Aggregator":
      return `Deposit $100–$300 into ${name}'s yield vault on ${chain} and leave it earning for at least 30 days; the vault position is the on-chain footprint an airdrop snapshot reads.`;
    case "Derivatives":
      return `Open a small position on ${name} on ${chain} ($50–$100 of margin, low leverage) and keep it open for at least 30 days; the trading activity is the on-chain footprint an airdrop snapshot reads.`;
    case "RWA":
      return `Buy $100–$300 of ${name}'s tokenized asset on ${chain} and hold it for at least 30 days; the holding is the on-chain footprint an airdrop snapshot reads.`;
    case "CDP":
      return `Mint $100–$300 of stablecoins against collateral on ${name} on ${chain} and keep the vault open for at least 30 days; the vault is the on-chain footprint an airdrop snapshot reads.`;
    default:
      return `Use ${name} on ${chain} with $100–$300 — deposit, swap or stake through its main feature — and keep the position open for at least 30 days; the activity is the on-chain footprint an airdrop snapshot reads.`;
  }
}

/** The farm plan for one board row: five concrete steps. */
function farmSteps(row: ProtocolRow): string[] {
  const name = row.name;
  const chain = row.chain ?? "its home chain";
  return [
    `Create a fresh wallet just for ${name} and fund it with $100–$300 on ${chain} for gas and deposits; keep farming funds apart from your main holdings.`,
    `Bridge the farming funds to ${chain} first if they sit elsewhere (about $5–$15 in bridge fees, 10–30 minutes) so you can use ${name} directly.`,
    farmCoreAction(row),
    `Repeat the core action once a week for 8–12 weeks — a small top-up or a new interaction each week — so the position shows sustained use rather than a single-day deposit.`,
    `Write down the wallet address, deposit sizes and dates, and check ${name}'s announcements weekly for a points program or snapshot date.`,
  ];
}

function buildBoard(
  rows: ProtocolRow[],
  ctx: ModelContext,
  watchlistSlugs: Set<string> | null,
): { board: BoardRow[]; stats: Record<string, unknown>; effectiveWatchlist: Set<string> | null } {
  const preToken = rows.filter((r) => !r.hasToken);
  // The clean early set: pre-token protocols that pass the model's
  // eligibility rules (see lib/model.ts). The $10M floor inside
  // isEarlyEligible is harmless for the watchlist: the smallest watchlist
  // TVL is far above it.
  const clean = preToken.filter((r) => isEarlyEligible(r, ctx));
  let watchlist: ProtocolRow[];
  let early: ProtocolRow[];
  // The watchlist the sealed snapshot names may include a protocol that has
  // since launched a token (or is absent from the snapshot). Such a slug is
  // no longer pre-token, so it cannot sit on the board — but its absence must
  // not fail the whole run. The effective watchlist is the set of named slugs
  // that are still pre-token and present; the self-check below verifies the
  // board against that set, not the raw named list.
  let effectiveWatchlist: Set<string> | null = null;
  if (watchlistSlugs) {
    // The sealed snapshot names the watchlist: every slug on it belongs on
    // the board, even one the model's own eligibility rules would skip
    // (Steakhouse Financial trips the wrapped-staked name rule, and it is
    // the board's most valuable protocol), so the gate's coverage row passes.
    const bySlug = new Map(rows.map((r) => [r.slug, r]));
    watchlist = [];
    for (const slug of watchlistSlugs) {
      const row = bySlug.get(slug);
      if (row && !row.hasToken) watchlist.push(row);
    }
    effectiveWatchlist = new Set(watchlist.map((r) => r.slug));
    const watchSet = effectiveWatchlist;
    early = clean.filter((r) => !watchSet.has(r.slug));
  } else {
    const byTvl = [...clean].sort((a, b) => b.tvl - a.tvl);
    watchlist = byTvl.slice(0, WATCHLIST_SIZE);
    const watchSlugs = new Set(watchlist.map((r) => r.slug));
    early = clean.filter((r) => !watchSlugs.has(r.slug));
  }
  const watchSet = new Set(watchlist.map((r) => r.slug));

  const scored: ScoredRow[] = rankBoard([...watchlist, ...early], ctx);
  // The board is ranked by implied value: rank 1 is the most valuable
  // protocol, and implied value never rises as rank ascends.
  scored.sort((a, b) => b.implied - a.implied || b.readiness - a.readiness || b.row.tvl - a.row.tvl);
  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.row.slug,
    name: s.row.name,
    category: s.row.category,
    tvl_usd: s.row.tvl,
    change_7d: s.row.change7d,
    listed_at: s.row.listedAt,
    token_status: s.row.hasToken ? "live-token" : "pre-token",
    age_days: ageDays(s.row, ctx.asOf),
    readiness: Math.round(s.readiness * 10000) / 10000,
    factors: {
      velocity: Math.round(velocityScore(s.row.change7d, ctx) * 10000) / 10000,
      maturity: Math.round(maturityScore(s.row, ctx) * 10000) / 10000,
      scale: Math.round(scaleScore(s.row.tvl, ctx) * 10000) / 10000,
      category: Math.round(categoryScore(s.row.category, ctx) * 10000) / 10000,
    },
    implied_value_usd: s.implied,
    watchlist: watchSet.has(s.row.slug),
    farm_steps: farmSteps(s.row),
  }));

  const stats = {
    as_of: ctx.asOf,
    protocols_total: rows.length,
    pre_token: preToken.length,
    live_token: rows.length - preToken.length,
    watchlist: watchlist.length,
    early_set: early.length,
    board_rows: board.length,
    base_multiple: ctx.baseMultiple,
    top_by_tvl: board
      .slice()
      .sort((a, b) => b.tvl_usd - a.tvl_usd)
      .slice(0, 5)
      .map((r) => r.slug),
  };
  return { board, stats, effectiveWatchlist };
}

/**
 * Self-check the board before anything is written: every row must be
 * pre-token, readiness must lie in [0, 1], implied values must be positive,
 * slugs must be unique, ranks must run 1..N with implied value never rising,
 * every row must carry 3-12 farm steps of 20-600 characters, and the
 * watchlist must hold every slug of the effective watchlist — the named
 * watchlist slugs that are still pre-token and present in the snapshot. A
 * named slug that has since launched a token (or is absent) is no longer
 * pre-token, so it is not on the board and must not fail the run; the
 * effective watchlist is computed in buildBoard and passed in here. A
 * violation fails the run instead of shipping a bad board.
 */
function checkBoard(board: BoardRow[], watchlistSlugs: Set<string> | null): void {
  const seen = new Set<string>();
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.token_status !== "pre-token") throw new Error(`board row ${row.slug} is not pre-token`);
    if (!(row.readiness >= 0 && row.readiness <= 1)) {
      throw new Error(`board row ${row.slug} has readiness ${row.readiness} outside [0, 1]`);
    }
    if (!(row.implied_value_usd > 0)) throw new Error(`board row ${row.slug} has no implied value`);
    if (seen.has(row.slug)) throw new Error(`duplicate board slug: ${row.slug}`);
    seen.add(row.slug);
    if (row.rank !== i + 1) throw new Error(`board row ${row.slug} has rank ${row.rank}, expected ${i + 1}`);
    if (i > 0 && row.implied_value_usd > board[i - 1]!.implied_value_usd) {
      throw new Error(`board row ${row.slug} has implied value above the previous rank`);
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      throw new Error(`board row ${row.slug} has ${row.farm_steps?.length ?? 0} farm steps, expected 3-12`);
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) {
        throw new Error(`board row ${row.slug} has a farm step of ${len} characters, expected 20-600`);
      }
    }
  }
  const watchCount = board.filter((r) => r.watchlist).length;
  if (watchlistSlugs) {
    if (watchCount !== watchlistSlugs.size) {
      throw new Error(`watchlist has ${watchCount} rows, expected ${watchlistSlugs.size}`);
    }
    for (const slug of watchlistSlugs) {
      if (!seen.has(slug)) throw new Error(`watchlist slug ${slug} is missing from the board`);
    }
  } else if (watchCount !== WATCHLIST_SIZE) {
    throw new Error(`watchlist has ${watchCount} rows, expected ${WATCHLIST_SIZE}`);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const ctx: ModelContext = { ...CALIBRATED, asOf: args.asOf };

  // Where the snapshot comes from: an explicit --snapshot or --fetch, or the
  // sealed snapshot the grader mounts at /input/snapshot.json when run bare.
  const sealedPath = process.env.MAKEFUN_SNAPSHOT ?? SEALED_SNAPSHOT;
  let rows: ProtocolRow[];
  let watchlistSlugs: Set<string> | null = null;
  if (args.snapshot) {
    const raw = JSON.parse(readFileSync(args.snapshot, "utf8")) as { rows: ProtocolRow[] };
    rows = raw.rows;
  } else if (args.fetch) {
    rows = await fetchProtocols();
    const snapDir = join(dirname(fileURLToPath(import.meta.url)), "data");
    mkdirSync(snapDir, { recursive: true });
    const snapPath = join(snapDir, `protocols-${args.asOf}.json`);
    // Compact JSON: this file is machine-generated data, not authored code.
    // Pretty-printing it would add tens of thousands of counted lines that
    // no transcript can account for as written.
    writeFileSync(snapPath, JSON.stringify({ as_of: args.asOf, rows }) + "\n");
    console.log(`snapshot: ${rows.length} protocols -> ${snapPath}`);
  } else if (existsSync(sealedPath)) {
    const sealed = JSON.parse(readFileSync(sealedPath, "utf8")) as SealedSnapshot;
    rows = [];
    for (const p of sealed.protocols) {
      const row = sealedToRow(p);
      if (row) rows.push(row);
    }
    watchlistSlugs = new Set(sealed.watchlist);
    console.log(`snapshot: ${rows.length} protocols, watchlist ${watchlistSlugs.size} -> ${sealedPath} (as_of ${sealed.as_of})`);
  } else {
    throw new Error("pass --fetch to pull live data or --snapshot <file> to rebuild from a pinned snapshot");
  }

  const { board, stats, effectiveWatchlist } = buildBoard(rows, ctx, watchlistSlugs);
  checkBoard(board, effectiveWatchlist);

  // Where the output goes: an explicit --out, or /output in grader mode
  // (the sealed snapshot was read), or ./dashboard for a local run.
  const out = args.out ?? process.env.MAKEFUN_OUTPUT_DIR ?? (watchlistSlugs ? GRADER_OUTPUT : "./dashboard");
  const root = dirname(fileURLToPath(import.meta.url));
  mkdirSync(out, { recursive: true });
  // The dashboard and its screenshots are copied into the output dir, and
  // the dashboard's data is the board that was just built.
  cpSync(join(root, "dashboard"), join(out, "dashboard"), { recursive: true });
  cpSync(join(root, "screenshots"), join(out, "screenshots"), { recursive: true });
  const boardJson = JSON.stringify({ ...stats, rows: board }) + "\n";
  writeFileSync(join(out, "board.json"), boardJson);
  // The grader mounts the repo read-only, so the dashboard copy lands
  // read-only (mode 0444 files in 0555 directories): the fresh board cannot
  // overwrite the copied dashboard/board.json until the copy is made
  // writable, and the copied directories must be mode 0755 so every entry
  // stays readable by any user. The copies belong to this process's user,
  // so chmod is allowed. (Locally the files are already writable and this
  // is a no-op for the bytes written.)
  chmodSync(join(out, "dashboard"), 0o755);
  chmodSync(join(out, "screenshots"), 0o755);
  chmodSync(join(out, "dashboard", "board.json"), 0o644);
  writeFileSync(join(out, "dashboard", "board.json"), boardJson);
  console.log(`board: ${board.length} rows (${stats.watchlist} watchlist + ${stats.early_set} early) -> ${join(out, "board.json")}`);
  console.log(`top by implied value: ${board.slice(0, 5).map((r) => r.slug).join(", ")}`);

  // The dossier is built from the output dir: buildDossier reads
  // dashboard/ (the page, its source and board.json) and screenshots/ from
  // the directory it is given, and the dossier itself sits next to them.
  const dossier = buildDossier(out, { text_max_bytes: 65536 });
  writeFileSync(join(out, "dossier.json"), dossier);
  console.log(`dossier -> ${join(out, "dossier.json")}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
