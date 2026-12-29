// Applies the small, additive admin add-on hooks to the live Chess Arena files
// in site/index.html and site/script.js. Safe to re-run: already-patched files
// are left unchanged. Usage: node scripts/patch-live.mjs
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = (rel) => path.join(root, rel);
const nlOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");

async function patch(rel, edits) {
  const target = file(rel);
  let text = await readFile(target, "utf8");
  const nl = nlOf(text);
  for (const e of edits) {
    if (text.includes(e.done)) continue;
    const find = e.find.replace(/\n/g, nl);
    const replace = e.replace.replace(/\n/g, nl);
    const first = text.indexOf(find);
    if (first === -1) throw new Error(`Pattern not found in ${rel}: ${e.label}`);
    if (text.indexOf(find, first + 1) !== -1) throw new Error(`Pattern is ambiguous in ${rel}: ${e.label}`);
    text = text.replace(find, replace);
    console.log(`patched ${rel}: ${e.label}`);
  }
  await writeFile(target, text, "utf8");
}

await patch("site/index.html", [
  {
    label: "load admin-addon.js after script.js",
    find: `  <script src="script.js"></script>\n`,
    replace: `  <script src="script.js"></script>\n  <script src="admin-addon.js"></script>\n`,
    done: `admin-addon.js`
  },
  {
    label: "load groups.js after admin-addon.js",
    find: `  <script src="admin-addon.js"></script>\n`,
    replace: `  <script src="admin-addon.js"></script>\n  <script src="groups.js"></script>\n`,
    done: `groups.js`
  }
]);

await patch("site/script.js", [
  {
    label: "mergeBadgeGrants helper",
    find: `let grants = {};\n`,
    replace:
      `let grants = {};\n` +
      `/* Chess Arena admin add-on: role badges from badges.js and moderation.js (moderation.js owns removals) */\n` +
      `function mergeBadgeGrants(a, b) { const out = {}; for (const src of [a, b]) for (const [id, list] of Object.entries(src || {})) out[id] = ROLES.filter(r => (out[id] || []).includes(r) || (Array.isArray(list) && list.includes(r))); return out; }\n` +
      `let badgeGrants = {};\n` +
      `let moderationGrants = {};\n` +
      `function syncBadgeGrants() { grants = mergeBadgeGrants(badgeGrants, moderationGrants); }\n`,
    done: `function mergeBadgeGrants(a, b)`
  },
  {
    label: "keep badges.js grants separate from moderation.js grants",
    find: `load("badges.js?" + Date.now()).then(() => grants = window.ARENA_BADGES || {})`,
    replace: `load("badges.js?" + Date.now()).then(() => { badgeGrants = window.ARENA_BADGES || {}; syncBadgeGrants(); })`,
    done: `badgeGrants = window.ARENA_BADGES || {}`
  },
  {
    label: "before-login hook for bans",
    find:
      `  if (authMode === "signup") {\n` +
      `    if (profiles[key]) return error("That username is already taken on this browser.");\n` +
      `    profiles[key] = { name, email: $("#emailAddress").value.trim(), passwordHash: hash, ratings: { bullet: 800, blitz: 800, rapid: 800, daily: 800 }, wins: 0, losses: 0, draws: 0, completed: {}, games: [] };\n` +
      `    save();\n` +
      `  } else if (profiles[key]?.passwordHash !== hash) return error("Username or password is incorrect.");\n` +
      `  user = key; localStorage.setItem("ca_current_user", key);\n`,
    replace:
      `  if (authMode === "signup") {\n` +
      `    if (profiles[key]) return error("That username is already taken on this browser.");\n` +
      `  } else if (profiles[key]?.passwordHash !== hash) return error("Username or password is incorrect.");\n` +
      `  /* Chess Arena admin add-on hook: stop banned accounts from logging in */\n` +
      `  if (typeof window.ChessArenaBeforeLogin === "function") {\n` +
      `    const denied = await window.ChessArenaBeforeLogin({ mode: authMode, name, key, email: $("#emailAddress").value.trim() || profiles[key]?.email || "", profile: profiles[key] });\n` +
      `    if (denied) return error(denied);\n` +
      `  }\n` +
      `  /* end admin add-on hook */\n` +
      `  if (authMode === "signup") {\n` +
      `    profiles[key] = { name, email: $("#emailAddress").value.trim(), passwordHash: hash, ratings: { bullet: 800, blitz: 800, rapid: 800, daily: 800 }, wins: 0, losses: 0, draws: 0, completed: {}, games: [] };\n` +
      `    save();\n` +
      `  }\n` +
      `  user = key; localStorage.setItem("ca_current_user", key);\n`,
    done: `window.ChessArenaBeforeLogin`
  },
  {
    label: "game-end hook for groups",
    find:
      `    p.games = p.games.slice(0, 20); save();\n` +
      `  }\n` +
      `  $("#gameStatus").textContent = \`\${title} \${how}\`;\n`,
    replace:
      `    p.games = p.games.slice(0, 20); save();\n` +
      `    /* Chess Arena groups hook: tell groups.js about finished online games only */\n` +
      `    if (mode === "online" && p.id && typeof window.ChessArenaOnGameEnd === "function") { try { window.ChessArenaOnGameEnd({ result: !winner ? "draw" : score === 1 ? "win" : "loss", playerId: p.id, name: p.name, mode }); } catch (err) {} }\n` +
      `  }\n` +
      `  $("#gameStatus").textContent = \`\${title} \${how}\`;\n`,
    done: `finished online games only`
  },
  {
    label: "window.ChessArena bridge",
    find:
      `if (join) { history.replaceState(null, "", location.pathname); online(join); }\n` +
      `})();`,
    replace:
      `if (join) { history.replaceState(null, "", location.pathname); online(join); }\n` +
      `\n` +
      `/* Chess Arena admin add-on bridge: lets admin-addon.js apply published roles */\n` +
      `window.ChessArena = Object.assign(window.ChessArena || {}, {\n` +
      `  version: 1,\n` +
      `  state: () => ({ user, profile: me(), grants, admins: ADMINS, roles: ROLES, icons: ICONS }),\n` +
      `  setGrants: next => { moderationGrants = next || {}; syncBadgeGrants(); renderMenus(); renderExtras(); },\n` +
      `  refresh: () => { renderMenus(); renderExtras(); },\n` +
      `  ensureId: identity\n` +
      `});\n` +
      `})();`,
    done: `admin add-on bridge`
  }
]);

await patch("site/offline1v1.js", [
  {
    label: "game-end hook for groups (Offline 1v1)",
    find: `    state.resultSummary = (title + " " + message).trim();\n`,
    replace:
      `    state.resultSummary = (title + " " + message).trim();\n` +
      `    /* Chess Arena groups hook: report Offline 1v1 results for the signed-in account */\n` +
      `    try {\n` +
      `      if (typeof window.ChessArenaOnGameEnd === "function" && window.ChessArena && typeof window.ChessArena.state === "function") {\n` +
      `        var caGroupProfile = window.ChessArena.state().profile;\n` +
      `        if (caGroupProfile) window.ChessArenaOnGameEnd({ result: !winnerColor ? "draw" : winnerColor === state.myColor ? "win" : "loss", playerId: caGroupProfile.id || "", name: caGroupProfile.name, mode: "offline1v1" });\n` +
      `      }\n` +
      `    } catch (err) { /* groups must never break a game */ }\n`,
    done: `mode: "offline1v1"`
  }
]);

console.log("Live files patched.");
