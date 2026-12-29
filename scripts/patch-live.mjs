// Applies the small, additive add-on hooks to the live Chess Arena files
// in site/index.html, site/script.js and site/offline1v1.js. Safe to re-run on
// an already-patched copy: patched edits are left unchanged. Start from fresh
// live files before running. Usage: node scripts/patch-live.mjs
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
    const done = Array.isArray(e.done) ? e.done : [e.done];
    if (done.some((d) => text.includes(d))) continue;
    const find = e.find.replace(/\n/g, nl);
    const replace = e.replace.replace(/\n/g, nl);
    const first = text.indexOf(find);
    if (first === -1) throw new Error(`Pattern not found in ${rel}: ${e.label}`);
    if (text.indexOf(find, first + 1) !== -1) throw new Error(`Pattern is ambiguous in ${rel}: ${e.label}`);
    text = text.slice(0, first) + replace + text.slice(first + find.length);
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
    label: "load accounts.js before admin-addon.js",
    find: `  <script src="admin-addon.js"></script>\n`,
    replace: `  <script src="accounts.js"></script>\n  <script src="admin-addon.js"></script>\n`,
    done: `src="accounts.js"`
  },
  {
    label: "load groups.js after admin-addon.js",
    find: `  <script src="admin-addon.js"></script>\n`,
    replace: `  <script src="admin-addon.js"></script>\n  <script src="groups.js"></script>\n`,
    done: `groups.js`
  },
  {
    label: "signup copy: accounts live in the site database",
    find: `      <p class="muted">Create a profile to save your ratings on this browser.</p>\n`,
    replace: `      <p class="muted">Create an account to save your ratings and play with friends.</p>\n`,
    done: `Create an account to save your ratings`
  },
  {
    label: "ratings copy: saved to the account",
    find: `      <p class="muted">Ratings are stored locally on this device.</p>\n`,
    replace: `      <p class="muted">Ratings are saved to your Chess Arena account.</p>\n`,
    done: `Ratings are saved to your Chess Arena account.`
  }
]);

await patch("site/script.js", [
  {
    label: "save() hook for account sync",
    find: `const save = () => localStorage.setItem(KEY, JSON.stringify(profiles));\n`,
    replace:
      `const save = () => { localStorage.setItem(KEY, JSON.stringify(profiles)); if (typeof window.ChessArenaOnProfileSave === "function") { try { window.ChessArenaOnProfileSave(); } catch (e) {} } };\n`,
    done: `ChessArenaOnProfileSave`
  },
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
    done: [`badgeGrants = window.ARENA_BADGES || {}`, `badges.js is no longer loaded`]
  },
  {
    label: "do not load badges.js (badges come from the API through admin-addon.js)",
    find: `load("badges.js?" + Date.now()).then(() => { badgeGrants = window.ARENA_BADGES || {}; syncBadgeGrants(); }).catch(() => {}).then(identity).then(renderExtras);\n`,
    replace: `/* Chess Arena accounts hook: badges.js is no longer loaded; badges come from the API through admin-addon.js */\nPromise.resolve().then(identity).then(renderExtras);\n`,
    done: `badges.js is no longer loaded`
  },
  {
    label: "legacy admin view comment: role badges come from the API",
    find: "/* Chess Arena admin add-on: role badges from badges.js and moderation.js (moderation.js owns removals) */\n",
    replace: "/* Chess Arena admin add-on: role badges come from the API through admin-addon.js */\n",
    done: "role badges come from the API through admin-addon.js"
  },
  {
    label: "remove hidden old badges.js download button and upload note",
    find: "<button class=\"ghost\" id=\"grantFile\">Download badges.js</button></div><p class=\"muted\">Upload badges.js next to index.html to publish.</p>",
    replace: "</div><p class=\"muted\">Role badges are managed in the /admin/ panel and saved to the database.</p>",
    done: "Role badges are managed in the /admin/ panel"
  },
  {
    label: "remove legacy badges.js download handler",
    find: [
      '$("#grantFile").onclick = () => {',
      '  const a = document.createElement("a");',
      '  a.href = URL.createObjectURL(new Blob([`window.ARENA_BADGES = ${JSON.stringify(grants, null, 2)};\\n`], { type: "text/javascript" }));',
      '  a.download = "badges.js"; a.click();',
      '};',
      ''
    ].join("\n"),
    replace: "/* Legacy badge download handler removed: role badges are saved in the /admin/ panel. */\n",
    done: "Legacy badge download handler removed"
  },
  {
    label: "auth handler: accounts in Neon (accounts.js) + ban hook",
    find:
      `  if (authMode === "signup") {\n` +
      `    if (profiles[key]) return error("That username is already taken on this browser.");\n` +
      `    profiles[key] = { name, email: $("#emailAddress").value.trim(), passwordHash: hash, ratings: { bullet: 800, blitz: 800, rapid: 800, daily: 800 }, wins: 0, losses: 0, draws: 0, completed: {}, games: [] };\n` +
      `    save();\n` +
      `  } else if (profiles[key]?.passwordHash !== hash) return error("Username or password is incorrect.");\n` +
      `  user = key; localStorage.setItem("ca_current_user", key);\n` +
      `  $("#authModal").classList.add("off"); renderMenus();\n`,
    replace:
      `  /* Chess Arena accounts hook: all accounts live in Neon through the API Worker (accounts.js) */\n` +
      `  if (!window.ChessArenaAccounts || typeof window.ChessArenaAccounts.authenticate !== "function") return error("The account service did not load. Reload the page and try again.");\n` +
      `  let accountAuth;\n` +
      `  try {\n` +
      `    accountAuth = await window.ChessArenaAccounts.authenticate({ mode: authMode, name, key, email: $("#emailAddress").value.trim(), password: $("#password").value });\n` +
      `  } catch (err) {\n` +
      `    return error("Could not reach the account service. Check your connection and try again.");\n` +
      `  }\n` +
      `  if (!accountAuth || accountAuth.error) return error((accountAuth && accountAuth.error) || "Could not log in. Try again.");\n` +
      `  /* Chess Arena admin add-on hook: stop banned accounts from logging in */\n` +
      `  if (typeof window.ChessArenaBeforeLogin === "function") {\n` +
      `    const denied = await window.ChessArenaBeforeLogin({ mode: authMode, name, key, email: accountAuth.profile.email || "", profile: accountAuth.profile });\n` +
      `    if (denied) { window.ChessArenaAccounts.logout(); return error(denied); }\n` +
      `  }\n` +
      `  /* end admin add-on hook */\n` +
      `  profiles[key] = accountAuth.profile;\n` +
      `  save();\n` +
      `  user = key; localStorage.setItem("ca_current_user", key);\n` +
      `  $("#authModal").classList.add("off"); renderMenus();\n`,
    done: `window.ChessArenaAccounts.authenticate`
  },
  {
    label: "logout hook for account session",
    find: `  if (confirm("Log out?") && abandon()) { user = ""; rated = false; localStorage.removeItem("ca_current_user"); renderMenus(); }\n`,
    replace: `  if (confirm("Log out?") && abandon()) { user = ""; rated = false; localStorage.removeItem("ca_current_user"); /* accounts logout hook */ if (window.ChessArenaAccounts && typeof window.ChessArenaAccounts.logout === "function") { try { window.ChessArenaAccounts.logout(); } catch (e) {} } renderMenus(); }\n`,
    done: `/* accounts logout hook */`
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
    label: "old in-page admin view stays off (Admin tab uses Neon admin accounts)",
    find: `  const p = me(), isAdmin = !!p?.email && ADMINS.includes(await sha(p.email.toLowerCase()));\n`,
    replace: `  const p = me(), isAdmin = false; /* accounts hook: the Admin tab is controlled by admin-addon.js (Neon admin accounts only) */\n`,
    done: `/* accounts hook: the Admin tab`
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
      `  signOut: () => { user = ""; rated = false; try { localStorage.removeItem("ca_current_user"); } catch (e) {} renderMenus(); },\n` +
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
