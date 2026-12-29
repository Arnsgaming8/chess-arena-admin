/*!
 * Chess Arena — API Worker (Cloudflare Worker + Neon Postgres)
 * Stores admin emails and player groups. Secret: NEON_DATABASE_URL (Neon pooled connection string).
 * Uses Neon SQL over HTTP via fetch; no npm dependencies.
 * GET  /health | GET /api/admin/check?email= | GET /api/admins?email= | POST /api/admins/add | POST /api/admins/remove
 * GET  /api/groups?player= | POST /api/groups/create | /join | /leave | /delete | /result
 */
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, PLAYER_RE = /^[0-9a-f]{16}$/;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", MAX_OWNED = 5, MAX_MEMBERS = 100, MAX_LIST = 100;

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

/* Admins */
const adminExists = async (env, email) => !!email && (await query(env, "select 1 from admins where email = $1", [email])).length > 0;
const setupNeeded = async env => Number((await query(env, "select count(*)::int as n from admins"))[0]?.n || 0) === 0;
const listAdmins = async env => (await query(env, "select email, added_by, created_at from admins order by created_at, email")).map(r => ({ email: r.email, addedBy: r.added_by, createdAt: r.created_at }));

/* Groups */
async function listGroups(env, playerId) {
  const groups = await query(env, "select g.id, g.name, g.code, g.owner_id, coalesce(sum(m.wins),0)::int as wins, coalesce(sum(m.losses),0)::int as losses, coalesce(sum(m.draws),0)::int as draws, count(m.player_id)::int as member_count from groups g left join group_members m on m.group_id = g.id group by g.id order by (coalesce(sum(m.wins),0) - coalesce(sum(m.losses),0)) desc, coalesce(sum(m.wins),0) desc, g.created_at asc limit " + MAX_LIST);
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
      if (path === "/api/admin/check" && request.method === "GET") {
        const email = normEmail(url.searchParams.get("email"));
        const setup = await setupNeeded(env);
        return json({ admin: EMAIL_RE.test(email) ? await adminExists(env, email) : false, setup });
      }
      if (path === "/api/admins" && request.method === "GET") {
        const actor = normEmail(url.searchParams.get("email")), setup = await setupNeeded(env);
        if (!setup && !(await adminExists(env, actor))) return fail("Only an admin can view the admin list.", 403);
        return json({ admins: setup ? [] : await listAdmins(env), setup });
      }
      if (path === "/api/admins/add" && request.method === "POST") {
        const body = await readBody(request), email = normEmail(body.email), actor = normEmail(body.actorEmail);
        if (!EMAIL_RE.test(email) || email.length > 254) return fail("Enter a valid email address.");
        const setup = await setupNeeded(env);
        if (!setup && !(await adminExists(env, actor))) return fail("Only an admin can add admin emails.", 403);
        if (await adminExists(env, email)) return fail("That email is already an admin.", 409);
        await query(env, "insert into admins (email, added_by) values ($1, $2) on conflict (email) do nothing", [email, setup ? "first-admin" : actor]);
        return json({ ok: true, admins: await listAdmins(env), setup: false });
      }
      if (path === "/api/admins/remove" && request.method === "POST") {
        const body = await readBody(request), email = normEmail(body.email), actor = normEmail(body.actorEmail);
        if (!(await adminExists(env, actor))) return fail("Only an admin can remove admin emails.", 403);
        const admins = await listAdmins(env);
        if (!admins.some(a => a.email === email)) return fail("That email is not an admin.", 404);
        if (admins.length <= 1) return fail("You cannot remove the last admin.", 400);
        await query(env, "delete from admins where email = $1", [email]);
        return json({ ok: true, admins: await listAdmins(env) });
      }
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
