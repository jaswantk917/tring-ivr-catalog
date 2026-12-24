/**
 * Tring IVR Catalog — Cloudflare Worker + D1 SQLite backend (free tier: 100k req/day).
 *
 * Endpoints:
 *   GET  /catalog.json   ETag-cached consensus catalog merged with verified seed helplines
 *   POST /donate         Anonymous 1-tap menu donation (strictly public helplines, PII-stripped)
 *   POST /vote           Anonymous "Worked" / "Changed" signal for confidence scoring
 */

export interface Env {
  DB: D1Database;
}

type ActionWire = "sub" | "back" | "main" | "repeat" | "agent";

interface WireOption {
  d: string;
  l: string;
  a: ActionWire;
}

interface DonateBody {
  number: string;
  brand?: string;
  installHash: string;
  paths: Record<string, WireOption[]>;
}

interface VoteBody {
  number: string;
  worked: boolean;
  installHash: string;
}

const VALID_ACTIONS = new Set<ActionWire>(["sub", "back", "main", "repeat", "agent"]);
const VALID_DIGITS = new Set(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "#"]);
const MIN_CONSENSUS_SUBMISSIONS = 3;
const HALF_LIFE_DAYS = 60;
const DAY_MS = 86_400_000;

/** Mirrors Tring & Tring++ canonical normalizer. */
export function normalizeNumber(raw: string): string | null {
  let digits = (raw || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("911800") || digits.startsWith("911860") || (digits.length > 10 && digits.startsWith("91"))) {
    digits = digits.slice(2);
  }
  if (digits.startsWith("01800") || digits.startsWith("01860")) {
    digits = digits.slice(1);
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  return digits.length >= 3 && digits.length <= 12 ? digits : null;
}

/**
 * Hard privacy boundary: NEVER accept personal 10-digit Indian mobile numbers (6xxx–9xxx).
 * Accepts toll-free (1800/1860), public shortcodes (3–6 digits), or known seeded STD helplines.
 */
export function isAllowedPublicHelpline(normalized: string, knownSeedNumbers: Set<string>): boolean {
  if (knownSeedNumbers.has(normalized)) return true;
  if (normalized.startsWith("1800") || normalized.startsWith("1860")) {
    return normalized.length >= 7 && normalized.length <= 12;
  }
  if (normalized.length >= 3 && normalized.length <= 6) return true;
  return false;
}

function sanitizeLabel(raw: string): string {
  return (raw || "")
    .replace(/[0-9०-९]{4,}/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "")
    .slice(0, 40);
}

function sanitizeOptions(raw: unknown): WireOption[] {
  if (!Array.isArray(raw)) return [];
  const byDigit = new Map<string, WireOption>();
  for (const item of raw.slice(0, 14)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const d = typeof obj.d === "string" ? obj.d.trim() : "";
    if (!VALID_DIGITS.has(d)) continue;
    const l = sanitizeLabel(typeof obj.l === "string" ? obj.l : "");
    if (l.length < 2) continue;
    const aRaw = typeof obj.a === "string" ? obj.a.trim() : "sub";
    const a: ActionWire = VALID_ACTIONS.has(aRaw as ActionWire) ? (aRaw as ActionWire) : "sub";
    byDigit.set(d, { d, l, a });
  }
  return [...byDigit.values()].sort((x, y) => x.d.localeCompare(y.d));
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      ...extraHeaders,
    },
  });
}

function decayWeight(ageMs: number): number {
  const days = Math.max(0, ageMs / DAY_MS);
  return Math.pow(0.5, days / HALF_LIFE_DAYS);
}

async function loadKnownSeedNumbers(db: D1Database): Promise<Set<string>> {
  const rows = await db.prepare("SELECT number, aliases_json FROM helplines").all<{ number: string; aliases_json: string }>();
  const set = new Set<string>();
  for (const r of rows.results) {
    set.add(r.number);
    try {
      const aliases = JSON.parse(r.aliases_json || "[]");
      if (Array.isArray(aliases)) aliases.forEach((a) => typeof a === "string" && set.add(a));
    } catch {
      // ignore malformed alias json
    }
  }
  return set;
}

async function handleDonate(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as DonateBody | null;
  if (!body || typeof body.number !== "string" || typeof body.installHash !== "string" || !body.paths) {
    return jsonResponse({ error: "invalid_payload" }, 400);
  }
  const number = normalizeNumber(body.number);
  const known = await loadKnownSeedNumbers(env.DB);
  if (!number || !isAllowedPublicHelpline(number, known)) {
    return jsonResponse({ error: "only_public_helplines_allowed" }, 403);
  }
  const contributorDayHash = await sha256Hex(`${body.installHash.slice(0, 64)}:${todayUtc()}`);
  const brand = body.brand ? sanitizeLabel(body.brand).slice(0, 36) : null;
  const now = Date.now();
  let acceptedPaths = 0;

  for (const [path, rawOptions] of Object.entries(body.paths).slice(0, 16)) {
    if (path.length > 8 || !/^[0-9*#]*$/.test(path)) continue;
    const options = sanitizeOptions(rawOptions);
    if (options.length === 0) continue;
    const canonicalJson = JSON.stringify(options);
    const optionsHash = await sha256Hex(canonicalJson);
    await env.DB.prepare(
      `INSERT INTO submissions (number, brand, path, options_json, options_hash, contributor_day_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(number, path, contributor_day_hash)
       DO UPDATE SET options_json = excluded.options_json, options_hash = excluded.options_hash, brand = COALESCE(excluded.brand, submissions.brand), created_at = excluded.created_at`,
    )
      .bind(number, brand, path, canonicalJson, optionsHash, contributorDayHash, now)
      .run();
    acceptedPaths++;
  }

  if (acceptedPaths === 0) {
    return jsonResponse({ error: "no_valid_menu_options" }, 400);
  }
  return jsonResponse({ ok: true, number, acceptedPaths });
}

async function handleVote(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => null)) as VoteBody | null;
  if (!body || typeof body.number !== "string" || typeof body.worked !== "boolean" || typeof body.installHash !== "string") {
    return jsonResponse({ error: "invalid_payload" }, 400);
  }
  const number = normalizeNumber(body.number);
  const known = await loadKnownSeedNumbers(env.DB);
  if (!number || !isAllowedPublicHelpline(number, known)) {
    return jsonResponse({ error: "only_public_helplines_allowed" }, 403);
  }
  const contributorDayHash = await sha256Hex(`${body.installHash.slice(0, 64)}:${todayUtc()}`);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO votes (number, worked, contributor_day_hash, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(number, contributor_day_hash)
     DO UPDATE SET worked = excluded.worked, created_at = excluded.created_at`,
  )
    .bind(number, body.worked ? 1 : 0, contributorDayHash, now)
    .run();
  return jsonResponse({ ok: true, number });
}

async function handleCatalog(request: Request, env: Env): Promise<Response> {
  const now = Date.now();
  const [seedRows, subRows, voteRows] = await Promise.all([
    env.DB.prepare("SELECT number, name, category, aliases_json, seed_paths_json, updated_at FROM helplines").all<{
      number: string;
      name: string;
      category: string;
      aliases_json: string;
      seed_paths_json: string;
      updated_at: number;
    }>(),
    env.DB.prepare("SELECT number, brand, path, options_json, options_hash, created_at FROM submissions").all<{
      number: string;
      brand: string | null;
      path: string;
      options_json: string;
      options_hash: string;
      created_at: number;
    }>(),
    env.DB.prepare("SELECT number, worked, created_at FROM votes").all<{
      number: string;
      worked: number;
      created_at: number;
    }>(),
  ]);

  const helplines: Record<string, Record<string, unknown>> = {};

  // 1) Start with curated seed helplines
  for (const s of seedRows.results) {
    helplines[s.number] = {
      name: s.name,
      category: s.category,
      aliases: JSON.parse(s.aliases_json || "[]"),
      confidence: 0.78,
      votes: 3,
      updatedAt: new Date(s.updated_at).toISOString().slice(0, 10),
      paths: JSON.parse(s.seed_paths_json || "{}"),
    };
  }

  // 2) Aggregate community submissions: require >= MIN_CONSENSUS_SUBMISSIONS per (number, path, options_hash)
  const grouped = new Map<string, Map<string, { optionsJson: string; weight: number; count: number; latestAt: number; brand: string | null }>>();
  for (const row of subRows.results) {
    const key = `${row.number}\t${row.path}`;
    let buckets = grouped.get(key);
    if (!buckets) {
      buckets = new Map();
      grouped.set(key, buckets);
    }
    const w = decayWeight(now - row.created_at);
    const cur = buckets.get(row.options_hash) ?? {
      optionsJson: row.options_json,
      weight: 0,
      count: 0,
      latestAt: 0,
      brand: null,
    };
    cur.weight += w;
    cur.count += 1;
    if (row.created_at > cur.latestAt) cur.latestAt = row.created_at;
    if (row.brand && !cur.brand) cur.brand = row.brand;
    buckets.set(row.options_hash, cur);
  }

  for (const [key, buckets] of grouped.entries()) {
    const [number, path] = key.split("\t");
    const winner = [...buckets.values()].sort((a, b) => b.weight - a.weight)[0];
    if (!winner || winner.count < MIN_CONSENSUS_SUBMISSIONS) continue;

    const entry =
      helplines[number] ??
      (helplines[number] = {
        name: winner.brand || `Helpline ${number}`,
        category: "Helpline",
        aliases: [],
        confidence: 0.75,
        votes: winner.count,
        updatedAt: new Date(winner.latestAt).toISOString().slice(0, 10),
        paths: {},
      });
    const paths = entry.paths as Record<string, unknown>;
    paths[path] = JSON.parse(winner.optionsJson);
    entry.votes = Math.max(Number(entry.votes || 0), winner.count);
    entry.updatedAt = new Date(winner.latestAt).toISOString().slice(0, 10);
  }

  // 3) Apply time-decayed Worked / Changed votes to confidence
  const voteTotals = new Map<string, { up: number; down: number; total: number }>();
  for (const v of voteRows.results) {
    const w = decayWeight(now - v.created_at);
    const cur = voteTotals.get(v.number) ?? { up: 0, down: 0, total: 0 };
    if (v.worked) cur.up += w;
    else cur.down += w;
    cur.total += 1;
    voteTotals.set(v.number, cur);
  }
  for (const [number, score] of voteTotals.entries()) {
    const entry = helplines[number];
    if (!entry) continue;
    // Prior of 3 positive / 0.5 negative prevents a single stale click from nuking a verified menu
    const confidence = (score.up + 2.4) / (score.up + score.down + 3.0);
    entry.confidence = Math.round(Math.max(0.15, Math.min(0.99, confidence)) * 100) / 100;
    entry.votes = Number(entry.votes || 0) + score.total;
  }

  const payload = JSON.stringify({
    version: 1,
    updatedAt: todayUtc(),
    helplines,
  });
  const etag = `"${(await sha256Hex(payload)).slice(0, 16)}"`;
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return new Response(payload, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      ETag: etag,
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
        },
      });
    }
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/catalog.json") {
      return handleCatalog(request, env);
    }
    if (request.method === "POST" && url.pathname === "/donate") {
      return handleDonate(request, env);
    }
    if (request.method === "POST" && url.pathname === "/vote") {
      return handleVote(request, env);
    }
    return jsonResponse({ error: "not_found" }, 404);
  },
};
