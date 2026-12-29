// Temporary: updates site/admin/admin.js for the open-to-anyone panel. Deleted after use.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const root = new URL("../", import.meta.url);
const read = rel => readFile(new URL(rel, root), "utf8");
const L = (...lines) => lines.join("\n");
const sha = text => createHash("sha256").update(text, "utf8").digest("hex");

function rep(s, find, replace) {
  const i = s.indexOf(find);
  if (i === -1) throw new Error("not found: " + JSON.stringify(find.slice(0, 80)));
  if (s.indexOf(find, i + 1) !== -1) throw new Error("not unique: " + JSON.stringify(find.slice(0, 80)));
  return s.slice(0, i) + replace + s.slice(i + find.length);
}
function repRange(s, start, end, replace) {
  const a = s.indexOf(start);
  const b = a === -1 ? -1 : s.indexOf(end, a + start.length);
  if (a === -1 || b === -1) throw new Error("range not found: " + JSON.stringify(start.slice(0, 80)));
  return s.slice(0, a) + replace + s.slice(b);
}

let s = await read("site/admin/admin.js");
s = repRange(s,
  "  /* Same admin email hashes and roles as script.js.",
  "  const FALLBACK_ROLES",
  L(
    "  /* Same roles as script.js. The live values are read from ../script.js at",
    "     runtime so the panel always follows the site. */",
    ""
  )
);
s = rep(s, "  let ADMINS = FALLBACK_ADMINS.slice();\n", "");
s = rep(s, '  const UNLOCK_KEY = "caAdminUnlocked";\n', "");
s = rep(s, "  let me = null;          // signed-in admin profile (name, email, id, ...)", "  let me = null;          // signed-in Chess Arena profile, if any (optional)");
s = rep(s, L(
  '      const admins = pick("ADMINS"), roles = pick("ROLES");',
  '      if (Array.isArray(admins) && admins.length) ADMINS = admins.map(String);',
  ""
), "      const roles = pick(\"ROLES\");\n");
s = repRange(s,
  "  /* ---------- access gate ---------- */",
  "  /* ---------- activity log ---------- */",
  L(
    "  /* ---------- open the panel (open to anyone for now: no gate) ---------- */",
    "  function openApp() {",
    "    freshMe();",
    '    $("#app").classList.remove("off");',
    '    $("#nav").classList.remove("off");',
    "    renderAll();",
    "  }",
    "",
    ""
  )
);
s = rep(s, L(
  "  function freshMe() {",
  "    const p = currentProfile();",
  "    if (p && (!me || p.key === me.key)) me = { ...me, ...p };",
  "    return me;",
  "  }"
), L(
  "  function updateAccountButton() {",
  '    const btn = $("#accountBtn");',
  "    if (!btn) return;",
  "    if (me) {",
  '      btn.classList.remove("off");',
  "      btn.textContent = `👤 ${me.name} · Log out`;",
  "    } else {",
  '      btn.classList.add("off");',
  '      btn.textContent = "";',
  "    }",
  "  }",
  "  function freshMe() {",
  "    me = currentProfile();",
  "    updateAccountButton();",
  "    return me;",
  "  }"
));
s = rep(s, L(
  '  function addLog(action, detail, icon = "•") {',
  '    log.unshift({ at: Date.now(), by: me?.name || "Admin", action, detail, icon });'
), L(
  '  function addLog(action, detail, icon = "•") {',
  "    freshMe();",
  '    log.unshift({ at: Date.now(), by: me?.name || "Guest", action, detail, icon });'
));
s = rep(s, L(
  "    const now = Date.now();",
  '    return { ban: { id: makeId(), ...rec, reason: String(reason || "").trim().slice(0, 160) || "No reason was given.", createdAt: now, createdBy: me?.name || "", expiresAt: duration ? now + duration : null, liftedAt: null, liftedBy: null } };'
), L(
  "    const now = Date.now();",
  '    const by = freshMe()?.name || "Guest";',
  '    return { ban: { id: makeId(), ...rec, reason: String(reason || "").trim().slice(0, 160) || "No reason was given.", createdAt: now, createdBy: by, expiresAt: duration ? now + duration : null, liftedAt: null, liftedBy: null } };'
));
s = rep(s, '      b.liftedBy = me?.name || "";', '      b.liftedBy = freshMe()?.name || "Guest";');
s = rep(s, 'createdBy: me?.name || "", liftedAt: null, liftedBy: null, expiresAt: now + 7 * 86400000', 'createdBy: freshMe()?.name || "Guest", liftedAt: null, liftedBy: null, expiresAt: now + 7 * 86400000');
s = rep(s, 'updatedAt: Date.now(), updatedBy: me?.name || "" } : null;', 'updatedAt: Date.now(), updatedBy: freshMe()?.name || "Guest" } : null;');
s = rep(s, L(
  "    const players = Object.keys(draft.grants).length;",
  '    downloadFile("moderation.js", toModerationJs(draft, me?.name || ""));',
  '    writeJSON(DOWNLOAD_KEY, { at: Date.now(), by: me?.name || "", canonical: canonical(draft) });'
), L(
  "    const players = Object.keys(draft.grants).length;",
  '    const by = freshMe()?.name || "Guest";',
  '    downloadFile("moderation.js", toModerationJs(draft, by));',
  '    writeJSON(DOWNLOAD_KEY, { at: Date.now(), by, canonical: canonical(draft) });'
));
s = rep(s, L(
  "    const m = freshMe();",
  '    if (!m?.id) { $("#grantError").textContent = "Your player ID is not ready yet. Open the Friends tab on Chess Arena once, then try again."; return; }'
), L(
  "    const m = freshMe();",
  '    if (!m) { $("#grantError").textContent = "Log in on Chess Arena first to use your player ID."; return; }',
  '    if (!m.id) { $("#grantError").textContent = "Your player ID is not ready yet. Open the Friends tab on Chess Arena once, then try again."; return; }'
));
s = rep(s, L(
  '    askConfirm("Log out of Chess Arena?", "You will be logged out on this browser. Log in again with an admin account to reopen this panel.", "Log out", () => {',
  '      localStorage.removeItem("ca_current_user");',
  "      sessionStorage.removeItem(UNLOCK_KEY);",
  "      location.reload();"
), L(
  '    askConfirm("Log out of Chess Arena?", "You will be logged out on this browser.", "Log out", () => {',
  '      localStorage.removeItem("ca_current_user");',
  "      location.reload();"
));
s = rep(s, L(
  "  function renderAll() {",
  "    renderTiles();"
), L(
  "  function renderAll() {",
  "    freshMe();",
  "    renderTiles();"
));
s = rep(s, L(
  "    syncBanCopy();",
  "    await checkAccess();",
  "  })();"
), L(
  "    syncBanCopy();",
  "    openApp();",
  "  })();"
));
s = rep(s, L(
  "  /* ---------- start ---------- */",
  "  (async function init() {"
), L(
  "  /* Keep the header account button and recorded names in step with other tabs. */",
  '  window.addEventListener("storage", e => { if (e.key === "ca_current_user" || e.key === PROFILE_KEY || e.key === null) freshMe(); });',
  '  window.addEventListener("pageshow", () => { freshMe(); });',
  "",
  "  /* ---------- start ---------- */",
  "  (async function init() {"
));

const expected = "ab081e5d5aca9594bf64ee31c12879f5a63715d47e75c56d9bac6e552f179b7a";
const got = sha(s);
if (got !== expected) throw new Error(`hash mismatch for site/admin/admin.js: ${got} (expected ${expected})`);
await writeFile(new URL("site/admin/admin.js", root), s, "utf8");
console.log(`site/admin/admin.js: ${s.length} bytes, sha256 ${got}`);
