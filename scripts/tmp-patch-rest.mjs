// Temporary: updates the add-on, panel page/styles and README for the open-to-anyone panel. Deleted after use.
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

const out = {};

/* ---------- site/admin-addon.js ---------- */
let s = await read("site/admin-addon.js");
s = rep(s, ' *   - Sends the existing "Admin" tab to the new admin panel at /admin/\n', L(
  ' *   - Shows the "Admin" tab to every visitor (open to anyone for now) and',
  " *     sends it to the new admin panel at /admin/",
  ""
));
s = rep(s, L(
  "  /* The existing Admin tab (shown to admin emails by script.js) opens the new panel. */",
  '  document.addEventListener("click", e => {'
), L(
  "  /* Open to anyone for now: show the Admin tab to every visitor, even though",
  "     script.js only shows it to admin emails. The old in-page admin view stays hidden. */",
  "  function revealAdminTab() {",
  '    const tab = $("#adminTab");',
  '    if (tab && tab.classList.contains("off")) tab.classList.remove("off");',
  '    const oldView = $("#v-admin");',
  '    if (oldView) oldView.classList.add("off");',
  "  }",
  '  for (const el of [$("#adminTab"), $("#v-admin")]) {',
  '    if (el) new MutationObserver(revealAdminTab).observe(el, { attributes: true, attributeFilter: ["class"] });',
  "  }",
  "  revealAdminTab();",
  "",
  "  /* The Admin tab opens the new panel. */",
  '  document.addEventListener("click", e => {'
));
out["site/admin-addon.js"] = s;

/* ---------- site/admin/index.html ---------- */
s = await read("site/admin/index.html");
s = rep(s, L(
  "    <!-- Access gate: rendered by admin.js -->",
  '    <section class="view" id="gate" aria-live="polite"></section>',
  "",
  "    <!-- Admin panel -->"
), "    <!-- Admin panel (open to anyone for now: no access gate) -->");
out["site/admin/index.html"] = s;

/* ---------- site/admin/admin.css ---------- */
s = await read("site/admin/admin.css");
s = rep(s, L(
  "/* Gate */",
  ".gate-wrap{display:flex;justify-content:center;align-items:flex-start;padding-top:6vh}",
  ".gate-card{width:min(100%,470px)}",
  ".gate-card h2{margin:0}",
  ".gate-card form{display:flex;flex-direction:column;gap:12px}",
  ".gate-link{align-self:flex-start}",
  ".gate-icon{font-size:3rem;line-height:1}",
  "",
  ""
), "");
s = rep(s, L(
  "@media(max-width:600px){",
  "  .gate-wrap{padding-top:2vh}",
  "  .mod-row{flex-wrap:wrap}"
), L(
  "@media(max-width:600px){",
  "  .mod-row{flex-wrap:wrap}"
));
out["site/admin/admin.css"] = s;

/* ---------- README.md ---------- */
s = await read("README.md");
s = rep(s,
  "It adds a private admin area at **`/admin/`** where admins can:",
  "It adds an admin area at **`/admin/`** (open to anyone for now — no login or password check) where you can:"
);
s = repRange(s,
  "## Install on Cloudflare\n",
  "\n\n> **Note:** Uploading static files replaces",
  L(
    "## Access (open to anyone for now)",
    "",
    "The panel is **open to anyone for now**. There is no admin-email check and no password step:",
    "",
    "- Every visitor sees the **Admin** tab in the site navigation. Clicking it opens `/admin/`.",
    "- `/admin/` opens straight to the panel, also when nobody is logged in.",
    "- If a player is logged in, the panel shows their name in the activity log and in downloads (`exportedBy`); otherwise it uses `Guest`.",
    "- The site's admin list (`ADMINS` in `script.js`) is still in the code, but it no longer blocks the panel.",
    "",
    "Add a real gate (Worker + login) when the backend is set up.",
    "",
    "## Install on Cloudflare",
    "",
    "1. Open the Cloudflare dashboard → **Workers & Pages** → your Chess Arena Worker → **Deployments** → **Upload static files**.",
    "2. Drop in `chess-arena-admin-worker.zip` and click **Deploy**.",
    "3. Wait about a minute, then open <https://chessarena.adipatel03.workers.dev/admin/> — or click **Admin** in the site navigation."
  )
);
s = rep(s, L(
  "1. Log in on the site with an account whose email hash is in `ADMINS` in `script.js`.",
  "2. Open **`/admin/`** (the Admin tab in the nav now opens this page).",
  "3. Enter your Chess Arena password on the \"Confirm it's you\" screen. The unlock lasts for the browser tab session.",
  "4. Use the tabs:"
), L(
  "1. Open **`/admin/`**, or click the **Admin** tab in the site navigation (the tab is shown to everyone for now).",
  "2. The panel opens at once. There is no login, admin-email check or password step right now.",
  "3. Use the tabs:"
));
s = rep(s,
  "- Makes the **Admin** nav tab open `/admin/`.",
  "- Shows the **Admin** nav tab to every visitor (open to anyone for now) and makes it open `/admin/`."
);
s = rep(s,
  "| `site/admin/admin.js` | Panel logic: gate, tabs, bans, roles, notice, download/import/publish state. |",
  "| `site/admin/admin.js` | Panel logic: tabs, bans, roles, notice, download/import/publish state. |"
);
s = rep(s,
  "- **No backend.** The panel gate checks the same admin email hashes as the site (`ADMINS` in `script.js`) plus the account password, and the site add-on enforces bans in the browser. This is access control for a static site, not server-side security. No secrets are stored in the panel or in `moderation.js`.",
  "- **Open access for now.** Anyone can open `/admin/` and use it. There is no login, email check or password prompt. Any visitor can prepare bans, badges and a notice in their own browser, and exported `moderation.js` files carry the logged-in player's name (or `Guest`). The live site changes only when a new `moderation.js` is uploaded with the zip."
);
s = rep(s,
  "- **Admin data is per-browser.** Draft, ban history and the activity log live in the admin's `localStorage`/`sessionStorage`. They are not shared between admins or devices; use **Download** / **Import** to move data.",
  "- **Admin data is per-browser.** Draft, ban history and the activity log live in this browser's `localStorage`. They are not shared between browsers or devices; use **Download** / **Import** to move data. The panel follows login and logout in other tabs for the name it records."
);
s = rep(s,
  "- **Changing the admin list.** Edit `ADMINS` in `script.js` (SHA-256 hex of the lowercase email) and rebuild. The panel reads `ADMINS`/`ROLES` from `script.js` at runtime, so it follows the site.",
  "- **Changing the admin list.** The panel no longer reads `ADMINS` from `script.js`; the add-on shows the Admin tab to everyone and `/admin/` has no gate for now. `ADMINS` still exists in `script.js` for the old in-page admin view and can be used again when the gate returns. `ROLES` is still read from `script.js` at runtime."
);
s = rep(s,
  "- **Old in-page admin tab.** The previous admin view inside `script.js` is still in the code but its nav tab now redirects to `/admin/`.",
  "- **Old in-page admin view.** The previous admin view inside `script.js` is still in the code but stays hidden; the Admin nav tab opens `/admin/` instead."
);
out["README.md"] = s;

/* ---------- verify, then write ---------- */
const EXPECTED = {
  "README.md": "6777a3ab46c76e53112a07ac29972af56ef290297aa89e45a7d2f9079d2b7b0d",
  "site/admin-addon.js": "b192e7e918dddf0c3158ba4b3f642fbc69305284dfa1b64f43c61b4e0654e1ec",
  "site/admin/admin.css": "70f90077cfb6829dab3f86ccc20acd003feb5493f90cddef59f582f045e7711b",
  "site/admin/index.html": "7952f71256d74adea896ab537350c13c1085eeecb98e735401f95327dd2bc3d0"
};
for (const [rel, text] of Object.entries(out)) {
  const got = sha(text);
  if (got !== EXPECTED[rel]) throw new Error(`hash mismatch for ${rel}: ${got} (expected ${EXPECTED[rel]})`);
}
for (const [rel, text] of Object.entries(out)) {
  await writeFile(new URL(rel, root), text, "utf8");
  console.log(`${rel}: ${text.length} bytes, sha256 ${sha(text)}`);
}
console.log("All files updated and verified.");
