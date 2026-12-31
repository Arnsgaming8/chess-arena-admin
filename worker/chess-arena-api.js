/*!
 * Chess Arena — API Worker (Cloudflare Worker + Neon Postgres)
 * Stores site accounts, account sessions, fixed admin emails, player groups,
 * player ratings edits and moderation data (bans, role badges, site notice).
 * Secret: NEON_DATABASE_URL (Neon pooled connection string).
 * Uses Neon SQL over HTTP via fetch; no npm dependencies.
 *
 * Accounts (all accounts made on the site are stored in Neon):
 *   POST /api/accounts/signup  { name, email?, password, profile? } -> { token, profile, account }
 *   POST /api/accounts/login   { name, password }                   -> { token, profile, account }
 *   POST /api/accounts/logout  (Bearer token)
 *   GET  /api/accounts/me      (Bearer token)                       -> { account, profile }
 *   POST /api/accounts/sync    (Bearer token) { profile }           -> { profile }
 * Admin (fixed list in the admins table; no API can add or remove admins):
 *   GET  /api/admin/check      (Bearer token)                       -> { admin, signedIn, email, name }
 * Moderation (bans, role badges, site notice; saved in Neon):
 *   GET  /api/moderation       (public, active data only)           -> { data, meta }
 *   GET  /api/admin/moderation (Bearer admin token)                 -> { data, meta } (full ban history)
 *   POST /api/moderation       (Bearer admin token) { data }        -> { data, meta }
 * Ratings (Bearer admin token; changes save to the account profiles in Neon):
 *   GET  /api/admin/players?q= (search by username / player ID / name) -> { players }
 *   POST /api/admin/ratings    { target, controls, mode, value }    -> { updated, unmatched, historyId }
 *   GET  /api/admin/ratings/history?limit= (every admin sees the same list) -> { history }
 *   POST /api/admin/ratings/undo { id }                            -> { restored, skipped }
 *   Rating changes are kept in the rating_history table (who, when, which accounts, before/after).
 * Groups:
 *   GET  /api/groups?player= | POST /api/groups/create | /join | /leave | /delete | /result
 */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, PLAYER_RE = /^[0-9a-f]{16}$/, USERNAME_RE = /^[\w-]{3,18}$/;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", MAX_OWNED = 5, MAX_MEMBERS = 100, MAX_LIST = 100;
const PBKDF2_ITERATIONS = 25000, PASSWORD_MIN = 6, PASSWORD_MAX = 200, SESSION_DAYS = 30, MAX_PROFILE_CHARS = 60000;
const MOD_ROLES = ["Verified", "Owner", "CEO", "COO", "CIO", "CTO", "Co-CEO", "Co-COO", "Lead Dev", "Admin"];
const BAN_TYPES = ["username", "playerid", "email"];
const RATING_KEYS = ["bullet", "blitz", "rapid", "daily"];
const RATING_MIN = 0, RATING_MAX = 5000, RATING_DEFAULT = 800, RATING_REV_MAX = 1000000000;
const MAX_MODERATION_CHARS = 200000, MAX_GRANTS = 500, MAX_BANS = 500, TS_MAX = 9007199254740991;
const textEncoder = new TextEncoder();

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const fail = (error, status = 400) => json({ error }, status);
const normEmail = v => String(v || "").trim().toLowerCase();
const cleanName = (v, max) => String(v || "").replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);

function sqlUrl(uri) { return "https://" + new URL(uri).hostname.replace(/^[^.]+\./, "api.") + "/sql"; }
async function query(env, text, params = []) {
  const uri = env.NEON_DATABASE_URL;
  if (!uri) throw new Error("Database is not configured.");
  const res = await fetch(sqlUrl(uri), {
    method: "POST",
    headers: { "Content-Type": "application/json", "Neon-Connection-String": uri, "Neon-Raw-Text-Output": "true", "Neon-Array-Mode": "true" },
    body: JSON.stringify({ query: text, params })
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body && (body.message || body.error)) || `database request failed (${res.status})`);
  const names = (body.fields || []).map(f => f.name);
  return (body.rows || []).map(row => Object.fromEntries(names.map((n, i) => [n, row[i]])));
}
async function readBody(req) { try { const b = await req.json(); return b && typeof b === "object" ? b : {}; } catch (e) { return {}; } }
function newCode() { let c = ""; for (const b of crypto.getRandomValues(new Uint8Array(6))) c += CODE_CHARS[b % CODE_CHARS.length]; return c; }
function playerFrom(body) {
  const playerId = String(body.playerId || "").trim().toLowerCase();
  return PLAYER_RE.test(playerId) ? { playerId, name: cleanName(body.playerName || body.name, 24) || "Player" } : null;
}

/* ---------- accounts: passwords, tokens, profile data ---------- */
function toBase64(bytes) { let s = ""; const u = new Uint8Array(bytes); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); }
function fromBase64(text) { const bin = atob(String(text || "")); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
function hex(bytes) { return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join(""); }
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, key, 256);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(bits)}`;
}
async function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 200000) return false;
  let salt, want;
  try { salt = fromBase64(parts[2]); want = fromBase64(parts[3]); } catch (e) { return false; }
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  const got = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256));
  if (got.length !== want.length) return false;
  let diff = 0; for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}
function newToken() { return hex(crypto.getRandomValues(new Uint8Array(32))); }
async function tokenHash(token) { return hex(await crypto.subtle.digest("SHA-256", textEncoder.encode(String(token)))); }
function parseProfile(value) {
  if (!value) return {};
  if (typeof value === "string") { try { const p = JSON.parse(value); return p && typeof p === "object" && !Array.isArray(p) ? p : {}; } catch (e) { return {}; } }
  return typeof value === "object" && !Array.isArray(value) ? value : {};
}
function clampInt(v, min, max, fallback) { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback; }
/* The account row owns the username and email. Everything else is the player's
   saved game data and is cleaned to known fields before it is stored. */
function cleanProfile(raw, account) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out = {
    name: account.name,
    email: normEmail(account.email),
    ratings: {},
    wins: clampInt(src.wins, 0, 10000000, 0),
    losses: clampInt(src.losses, 0, 10000000, 0),
    draws: clampInt(src.draws, 0, 10000000, 0),
    completed: {},
    games: [],
    online: clampInt(src.online, 0, 10000000, 0),
    ratingRev: clampInt(src.ratingRev, 0, RATING_REV_MAX, 0)
  };
  const ratings = src.ratings && typeof src.ratings === "object" ? src.ratings : {};
  for (const k of RATING_KEYS) out.ratings[k] = clampInt(ratings[k], RATING_MIN, RATING_MAX, RATING_DEFAULT);
  if (src.completed && typeof src.completed === "object") {
    for (const [k, v] of Object.entries(src.completed).slice(0, 60)) if (/^[\w-]{1,24}$/.test(k) && v) out.completed[k] = true;
  }
  if (Array.isArray(src.games)) {
    out.games = src.games.slice(0, 20).map(g => ({
      result: cleanName(g && g.result, 40), opponent: cleanName(g && g.opponent, 40),
      date: cleanName(g && g.date, 24), moves: clampInt(g && g.moves, 0, 100000, 0)
    }));
  }
  if (Array.isArray(src.friends)) {
    out.friends = src.friends.slice(0, 100)
      .map(f => ({ name: cleanName(f && f.name, 24), id: String((f && f.id) || "").trim().toLowerCase() }))
      .filter(f => f.name && PLAYER_RE.test(f.id));
  }
  const id = String(src.id || "").trim().toLowerCase();
  if (PLAYER_RE.test(id)) out.id = id;
  for (const k of ["pub", "priv"]) {
    const v = src[k];
    if (v && typeof v === "object" && !Array.isArray(v)) { const s = JSON.stringify(v); if (s.length <= 2000) out[k] = JSON.parse(s); }
  }
  return out;
}
async function createSession(env, key) {
  const token = newToken();
  await query(env, `insert into account_sessions (token_hash, account_key, expires_at) values ($1, $2, now() + interval '${SESSION_DAYS} days')`, [await tokenHash(token), key]);
  await query(env, "delete from account_sessions where expires_at < now()");
  return token;
}
async function bearerToken(request) {
  const m = String(request.headers.get("Authorization") || "").match(/^Bearer\s+([0-9a-f]{64})$/i);
  return m ? m[1].toLowerCase() : "";
}
async function sessionAccount(env, request) {
  const token = await bearerToken(request);
  if (!token) return null;
  const hash = await tokenHash(token);
  const r = (await query(env, "select a.key, a.name, a.email, a.profile from account_sessions s join accounts a on a.key = s.account_key where s.token_hash = $1 and s.expires_at > now()", [hash]))[0];
  if (!r) return null;
  return { key: r.key, name: r.name, email: normEmail(r.email), profile: parseProfile(r.profile) };
}

/* ---------- admins (fixed list; read only) ---------- */
const adminExists = async (env, email) => !!email && (await query(env, "select 1 from admins where email = $1", [email])).length > 0;
async function adminSession(env, request) {
  const sess = await sessionAccount(env, request);
  if (!sess) return { status: 401, error: "Log in with an admin account to continue." };
  if (!(await adminExists(env, sess.email))) return { status: 403, error: "Admin access is required." };
  return { sess };
}

/* ---------- moderation data (bans, role badges, site notice) ---------- */
function parseJsonValue(v, fallback) {
  if (v === null || v === undefined) return fallback;
  if (typeof v !== "string") return v;
  try { const x = JSON.parse(v); return x === null || x === undefined ? fallback : x; } catch (e) { return fallback; }
}
function cleanReason(v) { return String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160); }
function cleanModeration(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const grants = {};
  if (src.grants && typeof src.grants === "object" && !Array.isArray(src.grants)) {
    for (const [id, roles] of Object.entries(src.grants).slice(0, MAX_GRANTS)) {
      const key = String(id).trim().toLowerCase();
      if (!PLAYER_RE.test(key) || !Array.isArray(roles)) continue;
      const clean = MOD_ROLES.filter(r => roles.includes(r));
      if (clean.length) grants[key] = clean;
    }
  }
  const now = Date.now();
  const bans = [];
  if (Array.isArray(src.bans)) {
    for (const b of src.bans.slice(0, MAX_BANS)) {
      if (!b || typeof b !== "object") continue;
      const rawType = String(b.type || "").toLowerCase();
      if (!BAN_TYPES.includes(rawType)) continue;
      const type = rawType === "playerid" ? "playerId" : rawType;
      const value = String(b.value || "").trim().toLowerCase();
      if (type === "username" && !USERNAME_RE.test(value)) continue;
      if (type === "playerId" && !PLAYER_RE.test(value)) continue;
      if (type === "email" && !/^[0-9a-f]{64}$/.test(value)) continue;
      const createdAt = clampInt(b.createdAt, 0, TS_MAX, now) || now;
      bans.push({
        id: cleanName(b.id, 32) || ("b" + hex(crypto.getRandomValues(new Uint8Array(4)))),
        type, value,
        label: cleanName(b.label, 80) || value,
        reason: cleanReason(b.reason) || "No reason was given.",
        createdAt,
        createdBy: cleanName(b.createdBy, 24),
        expiresAt: b.expiresAt ? clampInt(b.expiresAt, 0, TS_MAX, null) : null,
        liftedAt: b.liftedAt ? clampInt(b.liftedAt, 0, TS_MAX, null) : null,
        liftedBy: b.liftedBy ? cleanName(b.liftedBy, 24) : null
      });
    }
  }
  let notice = null;
  if (src.notice && typeof src.notice === "object" && src.notice.enabled) {
    const text = cleanReason(src.notice.text).slice(0, 240);
    if (text) notice = { enabled: true, text, updatedAt: clampInt(src.notice.updatedAt, 0, TS_MAX, now) || now, updatedBy: cleanName(src.notice.updatedBy, 24) };
  }
  return { grants, bans, notice };
}
function activeModeration(full) {
  const now = Date.now();
  return {
    grants: full.grants || {},
    bans: (full.bans || []).filter(b => !b.liftedAt && (!b.expiresAt || Number(b.expiresAt) > now)),
    notice: full.notice && full.notice.enabled && full.notice.text ? full.notice : null
  };
}
async function readModeration(env) {
  const r = (await query(env, "select grants, bans, notice, floor(extract(epoch from updated_at) * 1000)::bigint as updated_at_ms, updated_by from moderation where id = 1"))[0];
  if (!r) return { data: { grants: {}, bans: [], notice: null }, meta: { updatedAt: null, updatedBy: "" } };
  const data = cleanModeration({ grants: parseJsonValue(r.grants, {}), bans: parseJsonValue(r.bans, []), notice: parseJsonValue(r.notice, null) });
  return { data, meta: { updatedAt: Number(r.updated_at_ms) || null, updatedBy: r.updated_by || "" } };
}

/* ---------- admin: player ratings ---------- */
async function findRatingRows(env, target) {
  const type = String(target.type || "").toLowerCase();
  if (type === "player") {
    const value = cleanName(target.value, 40).toLowerCase();
    if (!value) return { error: "Enter a username or player ID." };
    if (PLAYER_RE.test(value)) {
      /* A 16-character hex string can be a player ID or a username, so check both. */
      const rows = await query(env, "select key, name, email, profile from accounts where profile->>'id' = $1 or key = $1 order by key limit 5", [value]);
      return { rows, unmatched: [], targetType: "player", label: rows[0] ? rows[0].name : value };
    }
    if (!USERNAME_RE.test(value)) return { error: "Enter a valid username (3–18 letters, numbers, _ or -) or a 16-character player ID." };
    const rows = await query(env, "select key, name, email, profile from accounts where key = $1", [value]);
    return { rows, unmatched: [], targetType: "player", label: rows[0] ? rows[0].name : value };
  }
  if (type === "group") {
    const groupId = Number(target.groupId);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return { error: "Pick a group." };
    const group = await getGroup(env, groupId);
    if (!group) return { error: "That group was not found.", status: 404 };
    const rows = await query(env, "select a.key, a.name, a.email, a.profile from accounts a join group_members m on m.player_id = a.profile->>'id' where m.group_id = $1 order by a.key", [groupId]);
    if (!rows.length) return { error: "No account in that group has a player ID yet. Group members must open Chess Arena while logged in to get a player ID.", status: 404 };
    const total = (await query(env, "select count(*)::int as n from group_members where group_id = $1", [groupId]))[0];
    return { rows, unmatched: [], skipped: Math.max(0, Number(total && total.n || 0) - rows.length), targetType: "group", label: group.name || "Group" };
  }
  if (type === "players") {
    const values = Array.isArray(target.values) ? target.values : [];
    const wanted = [], unmatched = [];
    for (const raw of values) {
      const value = cleanName(raw, 40).toLowerCase();
      if (!value) continue;
      if (USERNAME_RE.test(value) || PLAYER_RE.test(value)) { if (!wanted.includes(value)) wanted.push(value); }
      else unmatched.push(value);
    }
    if (!wanted.length) return { error: "Enter at least one username or player ID.", unmatched };
    const conds = [], args = [];
    for (const v of wanted) { args.push(v); const n = args.length; args.push(v); conds.push(`(key = $${n} or profile->>'id' = $${n + 1})`); }
    const rows = await query(env, `select key, name, email, profile from accounts where ${conds.join(" or ")} order by key limit 200`, args);
    const hit = new Set();
    for (const r of rows) { hit.add(r.key); const id = String(parseProfile(r.profile).id || "").toLowerCase(); if (id) hit.add(id); }
    for (const v of wanted) if (!hit.has(v)) unmatched.push(v);
    return { rows, unmatched, targetType: "players", label: rows.length === 1 ? rows[0].name : `${rows.length} players` };
  }
  return { error: "Choose a player, a group or a list of players." };
}

/* ---------- admin: rating change history (saved in Neon so every admin sees it) ---------- */
let ratingHistoryReady = false;
async function ensureRatingHistory(env) {
  if (ratingHistoryReady) return;
  try {
    await query(env, "create table if not exists rating_history (id bigserial primary key, created_at timestamptz not null default now(), actor text not null, target_type text not null, target_label text not null, mode text not null, value integer not null, controls jsonb not null, changes jsonb not null, undone_at timestamptz, undone_by text)");
  } catch (e) {
    if (!/already exists|duplicate key/i.test(String(e && e.message))) throw e;
  }
  ratingHistoryReady = true;
}
const HISTORY_COLUMNS = "id::text as id, floor(extract(epoch from created_at) * 1000)::bigint as created_at_ms, actor, target_type, target_label, mode, value, controls, changes, floor(extract(epoch from undone_at) * 1000)::bigint as undone_at_ms, undone_by";
function cleanRatingsSnap(v) {
  const s = v && typeof v === "object" && !Array.isArray(v) ? v : {};
  const out = {};
  for (const k of RATING_KEYS) out[k] = clampInt(s[k], RATING_MIN, RATING_MAX, RATING_DEFAULT);
  return out;
}
function historyEntry(r) {
  const rawControls = Array.isArray(r.controls) ? r.controls : parseJsonValue(r.controls, []);
  const rawChanges = Array.isArray(r.changes) ? r.changes : parseJsonValue(r.changes, []);
  const changes = (Array.isArray(rawChanges) ? rawChanges : []).slice(0, 500).map(c => {
    const pid = String((c && c.playerId) || "").toLowerCase();
    return {
      key: cleanName(c && c.key, 24).toLowerCase(), username: cleanName(c && c.username, 24),
      playerId: PLAYER_RE.test(pid) ? pid : "", before: cleanRatingsSnap(c && c.before), after: cleanRatingsSnap(c && c.after)
    };
  }).filter(c => c.key);
  return {
    id: Number(r.id) || 0, createdAt: Number(r.created_at_ms) || 0, actor: cleanName(r.actor, 24) || "admin",
    targetType: ["player", "group", "players"].includes(r.target_type) ? r.target_type : "player",
    targetLabel: cleanName(r.target_label, 60) || "player",
    mode: r.mode === "add" ? "add" : "set", value: clampInt(r.value, -RATING_MAX, RATING_MAX, 0),
    controls: (Array.isArray(rawControls) ? rawControls : []).filter(k => RATING_KEYS.includes(k)),
    changes, undoneAt: Number(r.undone_at_ms) || null, undoneBy: cleanName(r.undone_by, 24)
  };
}

/* ---------- groups ---------- */
async function listGroups(env, playerId, limit = MAX_LIST) {
  const groups = await query(env, "select g.id, g.name, g.code, g.owner_id, coalesce(sum(m.wins),0)::int as wins, coalesce(sum(m.losses),0)::int as losses, coalesce(sum(m.draws),0)::int as draws, count(m.player_id)::int as member_count from groups g left join group_members m on m.group_id = g.id group by g.id order by (coalesce(sum(m.wins),0) - coalesce(sum(m.losses),0)) desc, coalesce(sum(m.wins),0) desc, g.created_at asc limit " + Number(limit || MAX_LIST));
  const members = await query(env, "select group_id, player_id, name, wins, losses, draws from group_members order by (wins - losses) desc, wins desc, joined_at asc");
  const map = new Map();
  for (const m of members) { if (!map.has(m.group_id)) map.set(m.group_id, []); map.get(m.group_id).push(m); }
  return groups.map(g => {
    const roster = map.get(g.id) || [], mine = !!playerId && roster.some(m => m.player_id === playerId);
    return {
      id: Number(g.id), name: g.name, score: Number(g.wins) - Number(g.losses), wins: Number(g.wins), losses: Number(g.losses), draws: Number(g.draws),
      memberCount: Number(g.member_count), mine, isOwner: mine && g.owner_id === playerId, ...(mine ? { code: g.code } : {}),
      members: roster.map(m => {
        const wins = Number(m.wins), losses = Number(m.losses), draws = Number(m.draws);
        return { name: m.name, wins, losses, draws, points: wins - losses, you: m.player_id === playerId };
      })
    };
  });
}
const getGroup = async (env, id) => (await query(env, "select id, name, code, owner_id from groups where id = $1", [id]))[0] || null;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      if ((path === "/" || path === "/health") && request.method === "GET") {
        const rows = await query(env, "select now()::text as now");
        return json({ ok: true, service: "chess-arena-api", database: "ok", now: rows[0]?.now });
      }

      /* ---------- accounts ---------- */
      if (path === "/api/accounts/signup" && request.method === "POST") {
        const body = await readBody(request);
        const name = cleanName(body.name, 18);
        if (!USERNAME_RE.test(name)) return fail("Use 3–18 letters, numbers, _ or - for your username.");
        const key = name.toLowerCase();
        const password = typeof body.password === "string" ? body.password : "";
        if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return fail(`Use at least ${PASSWORD_MIN} characters for your password.`);
        const email = normEmail(body.email);
        if (email && (!EMAIL_RE.test(email) || email.length > 254)) return fail("Enter a valid email address, or leave it empty.");
        if ((await query(env, "select 1 from accounts where key = $1", [key])).length) return fail("That username is already taken. Pick another username or log in.", 409);
        if (email && (await query(env, "select 1 from accounts where lower(email) = $1", [email])).length) return fail("That email address is already used by another account.", 409);
        const passwordHash = await hashPassword(password);
        const profile = cleanProfile(body.profile, { name, email });
        let row;
        try {
          row = (await query(env, "insert into accounts (key, name, email, password_hash, profile) values ($1, $2, $3, $4, $5::jsonb) returning key, name, email, profile, created_at", [key, name, email, passwordHash, JSON.stringify(profile)]))[0];
        } catch (e) {
          if (/duplicate key|unique/i.test(String(e.message))) return fail("That username or email is already in use.", 409);
          throw e;
        }
        if (!row) return fail("Could not create the account. Try again.", 500);
        const token = await createSession(env, key);
        const account = { name: row.name, email: normEmail(row.email) };
        return json({ ok: true, token, profile: cleanProfile(parseProfile(row.profile), account), account: { name: account.name, email: account.email, createdAt: row.created_at || null } }, 201);
      }
      if (path === "/api/accounts/login" && request.method === "POST") {
        const body = await readBody(request);
        const key = cleanName(body.name, 18).toLowerCase();
        const password = typeof body.password === "string" ? body.password : "";
        if (!key || !password) return fail("Enter your username and password.");
        const acc = (await query(env, "select key, name, email, password_hash, profile from accounts where key = $1", [key]))[0];
        if (!acc || !(await verifyPassword(password, acc.password_hash))) return fail("Username or password is incorrect.", 401);
        const token = await createSession(env, acc.key);
        const account = { name: acc.name, email: normEmail(acc.email) };
        return json({ ok: true, token, profile: cleanProfile(parseProfile(acc.profile), account), account: { name: account.name, email: account.email } });
      }
      if (path === "/api/accounts/logout" && request.method === "POST") {
        const token = await bearerToken(request);
        if (token) await query(env, "delete from account_sessions where token_hash = $1", [await tokenHash(token)]);
        return json({ ok: true });
      }
      if (path === "/api/accounts/me" && request.method === "GET") {
        const sess = await sessionAccount(env, request);
        if (!sess) return fail("Log in again to continue.", 401);
        return json({ ok: true, account: { name: sess.name, email: sess.email }, profile: cleanProfile(sess.profile, sess) });
      }
      if (path === "/api/accounts/sync" && request.method === "POST") {
        const sess = await sessionAccount(env, request);
        if (!sess) return fail("Log in again to continue.", 401);
        const body = await readBody(request);
        const rawProfile = body.profile && typeof body.profile === "object" ? body.profile : {};
        if (JSON.stringify(rawProfile).length > MAX_PROFILE_CHARS) return fail("This account's saved data is too large.", 413);
        let profile = cleanProfile(rawProfile, sess);
        /* Only the admin ratings route raises ratingRev. If the browser copy has a
           different revision, it is stale (lower) or forged (higher): keep the ratings
           stored on the server so admin rating changes always stay. */
        const stored = cleanProfile(sess.profile, sess);
        if (profile.ratingRev !== stored.ratingRev) {
          profile = { ...profile, ratings: stored.ratings, ratingRev: stored.ratingRev };
        }
        await query(env, "update accounts set profile = $2::jsonb, updated_at = now() where key = $1", [sess.key, JSON.stringify(profile)]);
        return json({ ok: true, profile });
      }

      /* ---------- admin check (uses the account's session; admins are fixed) ---------- */
      if (path === "/api/admin/check" && request.method === "GET") {
        const sess = await sessionAccount(env, request);
        if (!sess) return json({ admin: false, signedIn: false });
        const admin = !!sess.email && (await adminExists(env, sess.email));
        return json({ admin, signedIn: true, email: sess.email, name: sess.name });
      }
      /* ---------- moderation data (bans, role badges, site notice) ---------- */
      if (path === "/api/moderation" && request.method === "GET") {
        const full = await readModeration(env);
        return json({ ok: true, data: activeModeration(full.data), meta: full.meta });
      }
      if (path === "/api/admin/moderation" && request.method === "GET") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        const full = await readModeration(env);
        return json({ ok: true, data: full.data, meta: full.meta });
      }
      if (path === "/api/moderation" && request.method === "POST") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        const body = await readBody(request);
        const raw = body && body.data && typeof body.data === "object" && !Array.isArray(body.data) ? body.data : body;
        if (JSON.stringify(raw).length > MAX_MODERATION_CHARS) return fail("Moderation data is too large.", 413);
        const data = cleanModeration(raw);
        const by = cleanName(auth.sess.name || auth.sess.email || "admin", 24);
        const saved = (await query(env, "insert into moderation (id, grants, bans, notice, updated_at, updated_by) values (1, $1::jsonb, $2::jsonb, $3::jsonb, now(), $4) on conflict (id) do update set grants = excluded.grants, bans = excluded.bans, notice = excluded.notice, updated_at = now(), updated_by = excluded.updated_by returning floor(extract(epoch from updated_at) * 1000)::bigint as updated_at_ms, updated_by", [JSON.stringify(data.grants), JSON.stringify(data.bans), data.notice ? JSON.stringify(data.notice) : null, by]))[0];
        return json({ ok: true, data, meta: { updatedAt: Number(saved && saved.updated_at_ms) || Date.now(), updatedBy: (saved && saved.updated_by) || by } });
      }
      /* ---------- admin ratings (search players and change account ratings) ---------- */
      if (path === "/api/admin/players" && request.method === "GET") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        const q = cleanName(url.searchParams.get("q") || "", 40);
        let rows;
        if (!q) {
          rows = await query(env, "select key, name, email, profile from accounts order by updated_at desc limit 25");
        } else {
          const needle = q.toLowerCase();
          const like = "%" + needle.replace(/[\\%_]/g, m => "\\" + m) + "%";
          rows = await query(env, "select key, name, email, profile from accounts where key ilike $1 escape '\\' or name ilike $1 escape '\\' or coalesce(profile->>'id','') ilike $1 escape '\\' order by (key = $2 or coalesce(profile->>'id','') = $2) desc, updated_at desc limit 25", [like, needle]);
        }
        const players = rows.map(r => {
          const profile = cleanProfile(parseProfile(r.profile), { name: r.name, email: r.email });
          return { key: r.key, username: r.name, playerId: profile.id || "", ratings: profile.ratings };
        });
        return json({ ok: true, players });
      }
      if (path === "/api/admin/groups" && request.method === "GET") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        /* The public group list stops at 100; the admin rating picker uses all groups (up to 500). */
        return json({ ok: true, groups: await listGroups(env, "", 500) });
      }
      if (path === "/api/admin/ratings" && request.method === "POST") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        const body = await readBody(request);
        const mode = String(body.mode || "").toLowerCase();
        if (mode !== "set" && mode !== "add") return fail("Choose whether to set ratings or add points.");
        const value = Number(body.value);
        if (!Number.isInteger(value)) return fail("Enter a whole number for the rating.");
        if (mode === "set" && (value < RATING_MIN || value > RATING_MAX)) return fail("A rating must be a whole number from 0 to 5000.");
        if (mode === "add" && (value === 0 || value < -RATING_MAX || value > RATING_MAX)) return fail("Enter points to add from -5000 to 5000 (not zero).");
        const asked = Array.isArray(body.controls) ? body.controls : [];
        const controls = RATING_KEYS.filter(k => asked.includes(k));
        if (!controls.length) return fail("Pick at least one time control.");
        const target = body.target && typeof body.target === "object" && !Array.isArray(body.target) ? body.target : {};
        const found = await findRatingRows(env, target);
        if (found.error) return fail(found.error, found.status || 400);
        if (!found.rows.length) return fail("No Chess Arena account matches that username or player ID.", 404);
        await ensureRatingHistory(env);
        const updated = [], params = [], tuples = [];
        for (const row of found.rows) {
          const before = cleanProfile(parseProfile(row.profile), { name: row.name, email: row.email });
          const after = { ...before, ratings: { ...before.ratings }, ratingRev: Math.min(RATING_REV_MAX, before.ratingRev + 1) };
          for (const k of controls) {
            after.ratings[k] = mode === "set" ? value : clampInt(before.ratings[k] + value, RATING_MIN, RATING_MAX, RATING_DEFAULT);
          }
          params.push(row.key, JSON.stringify(after));
          tuples.push(`($${params.length - 1}::text, $${params.length}::jsonb)`);
          updated.push({ key: row.key, username: row.name, playerId: after.id || "", before: before.ratings, after: after.ratings });
        }
        /* One statement updates every matched account, so a group change cannot stop halfway. */
        await query(env, `update accounts as a set profile = v.profile, updated_at = now() from (values ${tuples.join(", ")}) as v(key, profile) where a.key = v.key`, params);
        const actor = cleanName(auth.sess.name || auth.sess.email || "admin", 24);
        const inserted = (await query(env, "insert into rating_history (actor, target_type, target_label, mode, value, controls, changes) values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb) returning id::text as id, floor(extract(epoch from created_at) * 1000)::bigint as created_at_ms", [actor, found.targetType || "player", found.label || "player", mode, value, JSON.stringify(controls), JSON.stringify(updated)]))[0];
        return json({ ok: true, updated, unmatched: found.unmatched || [], skipped: found.skipped || 0, historyId: Number(inserted && inserted.id) || null, actor, createdAt: Number(inserted && inserted.created_at_ms) || Date.now() });
      }
      if (path === "/api/admin/ratings/history" && request.method === "GET") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        await ensureRatingHistory(env);
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw === null || limitRaw === "" ? 50 : clampInt(limitRaw, 1, 100, 50);
        const rows = await query(env, `select ${HISTORY_COLUMNS} from rating_history order by created_at desc, id desc limit $1`, [limit]);
        return json({ ok: true, history: rows.map(historyEntry) });
      }
      if (path === "/api/admin/ratings/undo" && request.method === "POST") {
        const auth = await adminSession(env, request);
        if (auth.error) return fail(auth.error, auth.status);
        const body = await readBody(request);
        const id = Number(body.id);
        if (!Number.isSafeInteger(id) || id <= 0) return fail("Choose a rating change to undo.");
        await ensureRatingHistory(env);
        const row = (await query(env, `select ${HISTORY_COLUMNS} from rating_history where id = $1::bigint`, [String(id)]))[0];
        if (!row) return fail("That rating change was not found.", 404);
        const entry = historyEntry(row);
        if (entry.undoneAt) return fail("This rating change was already undone.", 409);
        if (!entry.controls.length || !entry.changes.length) return fail("This rating change has nothing to undo.");
        const byKey = new Map(entry.changes.map(c => [c.key, c]));
        const keys = [...byKey.keys()];
        const rows = await query(env, `select key, name, email, profile from accounts where ${keys.map((_, i) => `key = $${i + 1}`).join(" or ")} order by key limit 200`, keys);
        const restored = [], skipped = [], params = [], tuples = [], foundKeys = new Set();
        for (const acc of rows) {
          const change = byKey.get(acc.key);
          if (!change) continue;
          foundKeys.add(acc.key);
          const current = cleanProfile(parseProfile(acc.profile), { name: acc.name, email: acc.email });
          const after = { ...current, ratings: { ...current.ratings }, ratingRev: Math.min(RATING_REV_MAX, current.ratingRev + 1) };
          for (const k of entry.controls) after.ratings[k] = clampInt(change.before[k], RATING_MIN, RATING_MAX, RATING_DEFAULT);
          /* Nothing to write when the ratings already match the recorded earlier values. */
          if (entry.controls.every(k => after.ratings[k] === current.ratings[k])) continue;
          params.push(acc.key, JSON.stringify(after));
          tuples.push(`($${params.length - 1}::text, $${params.length}::jsonb)`);
          restored.push({ key: acc.key, username: acc.name, playerId: after.id || "", before: current.ratings, after: after.ratings });
        }
        for (const c of entry.changes) if (!foundKeys.has(c.key)) skipped.push({ key: c.key, username: c.username || c.key });
        if (tuples.length) {
          await query(env, `update accounts as a set profile = v.profile, updated_at = now() from (values ${tuples.join(", ")}) as v(key, profile) where a.key = v.key`, params);
        }
        /* Mark the change undone only once the ratings are back. */
        const actor = cleanName(auth.sess.name || auth.sess.email || "admin", 24);
        const undone = (await query(env, "update rating_history set undone_at = now(), undone_by = $2 where id = $1::bigint and undone_at is null returning id::text as id, floor(extract(epoch from undone_at) * 1000)::bigint as undone_at_ms, undone_by", [String(id), actor]))[0];
        if (!undone) return fail("This rating change was already undone.", 409);
        return json({ ok: true, id: entry.id, restored, skipped, undoneAt: Number(undone.undone_at_ms) || Date.now(), undoneBy: undone.undone_by || actor });
      }
      /* Admin emails are fixed. Old add/remove/list routes are closed. */
      if (path === "/api/admins" || path.startsWith("/api/admins/")) {
        return fail("Admin accounts are fixed. Admin emails cannot be viewed, added, removed or changed.", 403);
      }

      /* ---------- groups ---------- */
      if (path === "/api/groups" && request.method === "GET") {
        const raw = String(url.searchParams.get("player") || "").trim().toLowerCase();
        const playerId = PLAYER_RE.test(raw) ? raw : "";
        return json({ groups: await listGroups(env, playerId), player: playerId || null });
      }
      if (path === "/api/groups/create" && request.method === "POST") {
        const body = await readBody(request), player = playerFrom(body);
        if (!player) return fail("Log in to Chess Arena first so you have a player ID.", 400);
        const name = cleanName(body.name, 30);
        if (name.length < 2) return fail("Use 2 to 30 characters for the group name.");
        const nameKey = name.toLowerCase();
        const owned = await query(env, "select count(*)::int as n from groups where owner_id = $1", [player.playerId]);
        if (Number(owned[0]?.n || 0) >= MAX_OWNED) return fail(`You can own up to ${MAX_OWNED} groups.`, 400);
        if ((await query(env, "select 1 from groups where name_key = $1", [nameKey])).length) return fail("A group with that name already exists.", 409);
        let code = "", created = null;
        for (let attempt = 0; attempt < 6 && !created; attempt++) {
          code = newCode();
          if ((await query(env, "select 1 from groups where code = $1", [code])).length) continue;
          try {
            const rows = await query(env, "with g as (insert into groups (name, name_key, code, owner_id, owner_name) values ($1,$2,$3,$4,$5) returning id) insert into group_members (group_id, player_id, name) select id, $4, $5 from g returning group_id", [name, nameKey, code, player.playerId, player.name]);
            created = rows[0];
          } catch (e) { if (!/duplicate key|unique/i.test(String(e.message))) throw e; }
        }
        if (created) return json({ ok: true, group: { id: Number(created.group_id), name, code } });
        if ((await query(env, "select 1 from groups where name_key = $1", [nameKey])).length) return fail("A group with that name already exists.", 409);
        return fail("Could not create the group right now. Try again.", 500);
      }
      if (path === "/api/groups/join" && request.method === "POST") {
        const body = await readBody(request), player = playerFrom(body);
        if (!player) return fail("Log in to Chess Arena first so you have a player ID.", 400);
        const code = String(body.code || "").trim().toUpperCase();
        if (!/^[A-Z0-9]{4,8}$/.test(code)) return fail("Enter the group's join code.");
        const g = (await query(env, "select g.id, g.name, (select count(*)::int from group_members m where m.group_id = g.id) as member_count, (select count(*)::int from group_members m where m.group_id = g.id and m.player_id = $2) as is_member from groups g where g.code = $1", [code, player.playerId]))[0];
        if (!g) return fail("That group code was not found. Check the code and try again.", 404);
        if (Number(g.is_member) > 0) return json({ ok: true, already: true, group: { id: Number(g.id), name: g.name } });
        if (Number(g.member_count) >= MAX_MEMBERS) return fail("That group is full.", 400);
        await query(env, "insert into group_members (group_id, player_id, name) values ($1, $2, $3) on conflict (group_id, player_id) do nothing", [g.id, player.playerId, player.name]);
        return json({ ok: true, already: false, group: { id: Number(g.id), name: g.name } });
      }
      if (path === "/api/groups/leave" && request.method === "POST") {
        const body = await readBody(request), playerId = String(body.playerId || "").trim().toLowerCase(), groupId = Number(body.groupId);
        if (!PLAYER_RE.test(playerId) || !Number.isSafeInteger(groupId) || groupId <= 0) return fail("Could not leave that group.", 400);
        if (!(await query(env, "delete from group_members where group_id = $1 and player_id = $2 returning group_id", [groupId, playerId])).length) return fail("You are not in that group.", 404);
        const group = await getGroup(env, groupId);
        if (group && group.owner_id === playerId) {
          const next = await query(env, "select player_id, name from group_members where group_id = $1 order by joined_at asc, player_id asc limit 1", [groupId]);
          if (next.length) await query(env, "update groups set owner_id = $1, owner_name = $2 where id = $3", [next[0].player_id, next[0].name, groupId]);
          else await query(env, "delete from groups where id = $1", [groupId]);
        }
        return json({ ok: true });
      }
      if (path === "/api/groups/delete" && request.method === "POST") {
        const body = await readBody(request), playerId = String(body.playerId || "").trim().toLowerCase(), groupId = Number(body.groupId);
        if (!PLAYER_RE.test(playerId) || !Number.isSafeInteger(groupId) || groupId <= 0) return fail("Could not delete that group.", 400);
        if (!(await query(env, "delete from groups where id = $1 and owner_id = $2 returning id", [groupId, playerId])).length) return fail("Only the group owner can delete it.", 403);
        return json({ ok: true });
      }
      if (path === "/api/groups/result" && request.method === "POST") {
        const body = await readBody(request), playerId = String(body.playerId || "").trim().toLowerCase(), result = String(body.result || "").toLowerCase();
        if (!PLAYER_RE.test(playerId) || !["win", "loss", "draw"].includes(result)) return fail("Invalid game result.", 400);
        const col = result === "win" ? "wins" : result === "loss" ? "losses" : "draws", name = cleanName(body.name, 24);
        const rows = await query(env, `update group_members set ${col} = ${col} + 1${name ? ", name = $2" : ""} where player_id = $1 returning group_id`, name ? [playerId, name] : [playerId]);
        const ids = new Set(rows.map(r => Number(r.group_id)));
        if (!ids.size) return json({ ok: true, updated: [] });
        const groups = (await listGroups(env, playerId)).filter(g => ids.has(g.id));
        return json({ ok: true, updated: groups.map(g => ({ id: g.id, name: g.name, score: g.score, wins: g.wins, losses: g.losses, draws: g.draws })) });
      }
      return fail("Not found.", 404);
    } catch (e) {
      return fail("Server error: " + (e && e.message ? e.message : String(e)), 500);
    }
  }
};
