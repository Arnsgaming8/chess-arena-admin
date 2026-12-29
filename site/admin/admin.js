/*!
 * Chess Arena — Admin panel add-on
 * Admin panel for the Chess Arena site. Access is limited to Chess Arena
 * accounts whose email is on the admin list in Neon (checked through the
 * Chess Arena API Worker). Bans, role badges and the site notice are saved in
 * this browser and published by downloading moderation.js and uploading it
 * with the site.
 */
(() => {
  "use strict";

  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const readJSON = (k, f) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? f; } catch (e) { return f; } };
  const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } };
  const clone = v => JSON.parse(JSON.stringify(v));
  const normEmail = v => String(v || "").trim().toLowerCase();
  const normName = v => String(v || "").trim().toLowerCase();

  /* Same roles as script.js. The live values are read from ../script.js at
     runtime so the panel always follows the site. */
  const FALLBACK_ROLES = ["Verified", "Owner", "CEO", "COO", "CIO", "CTO", "Co-CEO", "Co-COO", "Lead Dev", "Admin"];
  const ROLE_ICONS = { Verified: "✔️", Owner: "👑" };
  const roleIcon = r => ROLE_ICONS[r] || "🏷️";
  let ROLES = FALLBACK_ROLES.slice();

  const PROFILE_KEY = "chessArenaProfilesV2";
  const DRAFT_KEY = "caAdminDraftV1";
  const DOWNLOAD_KEY = "caAdminPublishedV1";
  const LOG_KEY = "caAdminLogV1";

  /* Admin accounts live in the site database (Neon), reached through the API Worker. */
  const DEFAULT_API = "https://chess-arena-api.arnavjug-04f.workers.dev";
  const API_BASE = window.CA_API_BASE || DEFAULT_API;
  let access = { state: "checking", profile: null, email: "" };
  let accessBusy = false;

  const TYPE_LABEL = { username: "Username", email: "Email", playerId: "Player ID" };
  const BAN_COPY = {
    playerId: { placeholder: "16-character player ID", hint: "Tip: a friend can find their player ID under Friends on Chess Arena." },
    username: { placeholder: "Username (3–18 letters, numbers, _ or -)", hint: "Blocks every profile that logs in with this username on any device." },
    email: { placeholder: "player@example.com", hint: "The email is stored only as a one-way hash. It never appears in moderation.js." }
  };

  let me = null;          // signed-in Chess Arena profile, if any (optional)
  let draft = null;       // local draft: { grants, bans, notice }
  let published = null;   // data in the live moderation.js
  let publishedMeta = null;
  let log = [];

  /* ---------- small helpers ---------- */
  async function sha256(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  function makeId() {
    const b = crypto.getRandomValues(new Uint8Array(4));
    return "b" + [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  function fmtDT(ms) {
    if (!ms) return "—";
    try { return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); }
    catch (e) { return new Date(ms).toLocaleDateString(); }
  }
  function timeLeft(ms) {
    if (!ms) return "Permanent";
    let mins = Math.max(0, Math.ceil((ms - Date.now()) / 60000));
    const d = Math.floor(mins / 1440); mins -= d * 1440;
    const h = Math.floor(mins / 60); const m = mins - h * 60;
    if (d >= 1) return h ? `Ends in ${d}d ${h}h` : `Ends in ${d}d`;
    if (h >= 1) return m ? `Ends in ${h}h ${m}m` : `Ends in ${h}h`;
    return `Ends in ${Math.max(1, m)}m`;
  }
  function maskEmail(email) {
    const e = normEmail(email);
    return e.replace(/^(.{1,2})[^@]*(@.*)$/, "$1•••$2");
  }
  function currentProfile() {
    const key = localStorage.getItem("ca_current_user") || "";
    const profiles = readJSON(PROFILE_KEY, {});
    const p = key && profiles[key];
    return p ? { key, ...p } : null;
  }
  function updateAccountButton() {
    const btn = $("#accountBtn");
    if (!btn) return;
    if (me) {
      btn.classList.remove("off");
      btn.textContent = `👤 ${me.name} · Log out`;
    } else {
      btn.classList.add("off");
      btn.textContent = "";
    }
  }
  function freshMe() {
    me = currentProfile();
    updateAccountButton();
    return me;
  }
  function activeAt(b, now = Date.now()) {
    return !!b && !b.liftedAt && (!b.expiresAt || Number(b.expiresAt) > now);
  }
  function banStatus(b) {
    if (b.liftedAt) return "lifted";
    if (b.expiresAt && Number(b.expiresAt) <= Date.now()) return "expired";
    return "active";
  }

  /* ---------- data shapes ---------- */
  const emptyData = () => ({ grants: {}, bans: [], notice: null });
  function normalizeData(d) {
    const out = emptyData();
    if (!d || typeof d !== "object") return out;
    if (d.grants && typeof d.grants === "object") {
      for (const [id, roles] of Object.entries(d.grants)) {
        const key = String(id).toLowerCase();
        const clean = ROLES.filter(r => Array.isArray(roles) && roles.includes(r));
        if (/^[0-9a-f]{16}$/.test(key) && clean.length) out.grants[key] = clean;
      }
    }
    if (Array.isArray(d.bans)) {
      out.bans = d.bans.filter(b => b && typeof b === "object" && TYPE_LABEL[b.type] && b.value).map(b => ({
        id: String(b.id || makeId()),
        type: b.type,
        value: String(b.value),
        label: String(b.label || b.value),
        reason: String(b.reason || "No reason was given.").slice(0, 160),
        createdAt: Number(b.createdAt) || Date.now(),
        createdBy: String(b.createdBy || ""),
        expiresAt: b.expiresAt ? Number(b.expiresAt) : null,
        liftedAt: b.liftedAt ? Number(b.liftedAt) : null,
        liftedBy: b.liftedBy ? String(b.liftedBy) : null
      }));
    }
    if (d.notice && typeof d.notice === "object") {
      out.notice = {
        enabled: !!d.notice.enabled,
        text: String(d.notice.text || "").slice(0, 240),
        updatedAt: Number(d.notice.updatedAt) || Date.now(),
        updatedBy: String(d.notice.updatedBy || "")
      };
    }
    return out;
  }
  function exportPayload(data, by) {
    const now = Date.now();
    const grants = {};
    for (const [id, roles] of Object.entries(data.grants || {})) {
      const clean = ROLES.filter(r => Array.isArray(roles) && roles.includes(r));
      if (clean.length) grants[id] = clean;
    }
    const bans = (data.bans || []).filter(b => activeAt(b, now)).map(b => ({
      id: b.id, type: b.type, value: b.value, label: b.label,
      reason: b.reason || "No reason was given.",
      createdAt: b.createdAt, createdBy: b.createdBy || "",
      expiresAt: b.expiresAt || null
    }));
    const n = data.notice;
    const notice = n && n.enabled && String(n.text || "").trim()
      ? { enabled: true, text: String(n.text).trim(), updatedAt: n.updatedAt || now, updatedBy: n.updatedBy || by || "" }
      : null;
    return { grants, bans, notice, meta: { version: 1, exportedAt: now, exportedBy: by || "" } };
  }
  function canonical(data) {
    const p = exportPayload(data);
    return JSON.stringify({
      grants: Object.fromEntries(Object.entries(p.grants).sort(([a], [b]) => a.localeCompare(b))),
      bans: p.bans.map(b => ({ type: b.type, value: b.value, reason: b.reason, expiresAt: b.expiresAt || null })).sort((a, b) => (a.type + a.value).localeCompare(b.type + b.value)),
      notice: p.notice ? { enabled: true, text: p.notice.text } : null
    });
  }
  function toModerationJs(data, by) {
    const p = exportPayload(data, by);
    const when = new Date(p.meta.exportedAt).toISOString();
    const who = String(p.meta.exportedBy || "").replace(/\*\//g, "* /").replace(/[\r\n]/g, " ");
    return `/*! Chess Arena — moderation data (active bans, role badges, site notice).\n * Generated by the Chess Arena admin panel on ${when}${who ? ` by ${who}` : ""}.\n * Put this file next to index.html in the site zip and upload the zip to publish. */\nwindow.ARENA_MODERATION = ${JSON.stringify(p.meta, null, 2)};\nwindow.ARENA_BADGES = ${JSON.stringify(p.grants, null, 2)};\nwindow.ARENA_BANS = ${JSON.stringify(p.bans, null, 2)};\nwindow.ARENA_NOTICE = ${JSON.stringify(p.notice, null, 2)};\n`;
  }
  function parseModerationText(text) {
    if (/window\.ARENA_|ARENA_BADGES|ARENA_BANS|ARENA_NOTICE/.test(text)) {
      const box = {};
      const fn = new Function("window", `${text}\n;return { grants: window.ARENA_BADGES, bans: window.ARENA_BANS, notice: window.ARENA_NOTICE, meta: window.ARENA_MODERATION };`);
      const res = fn(box) || {};
      return { data: normalizeData(res), meta: res.meta && typeof res.meta === "object" ? res.meta : null };
    }
    const parsed = JSON.parse(text);
    const meta = parsed.meta || parsed;
    return { data: normalizeData(parsed.data || parsed), meta: meta && typeof meta === "object" ? meta : null };
  }
  function persistDraft() { writeJSON(DRAFT_KEY, draft); }

  /* ---------- load site settings and published data ---------- */
  async function loadSiteConstants() {
    try {
      const res = await fetch("../script.js", { cache: "no-store" });
      if (!res.ok) return;
      const text = await res.text();
      const pick = name => {
        const m = text.match(new RegExp(`const\\s+${name}\\s*=\\s*(\\[[^\\]]*\\])\\s*;`));
        if (!m) return null;
        try { return JSON.parse(m[1].replace(/'/g, '"')); } catch (e) { return null; }
      };
      const roles = pick("ROLES");
      if (Array.isArray(roles) && roles.length) ROLES = roles.map(String);
    } catch (e) { /* keep fallbacks */ }
  }
  async function loadLivePublished() {
    try {
      const res = await fetch("../moderation.js?t=" + Date.now(), { cache: "no-store" });
      if (!res.ok) throw new Error("missing");
      const { data, meta } = parseModerationText(await res.text());
      published = data;
      publishedMeta = meta;
    } catch (e) {
      published = emptyData();
      publishedMeta = null;
    }
  }
  function publishState() {
    const cur = canonical(draft);
    if (cur === canonical(published)) return { state: "live", canonical: cur };
    const pending = readJSON(DOWNLOAD_KEY, null);
    if (pending && pending.canonical === cur) return { state: "downloaded", canonical: cur, at: pending.at };
    return { state: "dirty", canonical: cur };
  }

  /* ---------- toast + confirm ---------- */
  let toastTimer = null;
  function toast(msg, bad = false) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.remove("off");
    t.classList.toggle("bad", bad);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("off"), 3400);
  }
  let confirmCb = null;
  function askConfirm(title, text, okLabel, cb, danger = true) {
    $("#confirmTitle").textContent = title;
    $("#confirmText").textContent = text;
    $("#confirmOk").textContent = okLabel || "Confirm";
    $("#confirmOk").classList.toggle("danger", !!danger);
    confirmCb = cb;
    $("#confirmModal").classList.remove("off");
  }
  function closeConfirm() {
    $("#confirmModal").classList.add("off");
    confirmCb = null;
  }
  $("#confirmOk").onclick = () => { const cb = confirmCb; closeConfirm(); if (cb) cb(); };
  $("#confirmCancel").onclick = closeConfirm;
  $("#confirmModal").addEventListener("click", e => { if (e.target === $("#confirmModal")) closeConfirm(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("#confirmModal").classList.contains("off")) closeConfirm(); });

  /* ---------- admin access (admin emails live in Neon, via the API Worker) ---------- */
  function closeApp() {
    $("#app").classList.add("off");
    $("#nav").classList.add("off");
  }
  function showGate(state, title, text, opts = {}) {
    access = { state, profile: access.profile, email: access.email };
    closeApp();
    $("#gate").classList.remove("off");
    $("#gateTitle").textContent = title;
    $("#gateText").textContent = text;
    $("#gateSetup").classList.toggle("off", !opts.setup);
    $("#gateEmail").classList.toggle("off", !opts.accountEmail);
    $("#gateSite").classList.toggle("off", !!opts.hideSite);
    $("#gateRetry").classList.toggle("off", false);
    $("#setupError").textContent = "";
    $("#accountEmailError").textContent = "";
    if (opts.setup) {
      const input = $("#setupEmail");
      input.value = opts.email || "";
      input.readOnly = true;
    }
    if (opts.accountEmail) $("#accountEmail").value = opts.email || "";
  }
  function openApp() {
    freshMe();
    $("#gate").classList.add("off");
    $("#app").classList.remove("off");
    $("#nav").classList.remove("off");
    renderAll();
    loadAdminList();
  }
  async function checkAccess(force = false) {
    const profile = currentProfile();
    const key = profile ? profile.key : "";
    const email = normEmail(profile && profile.email);
    if (!force && access.state === "ok" && profile && access.profile && access.profile.key === key && access.email === email) return true;
    if (accessBusy) {
      if (!force) return access.state === "ok";
      for (let i = 0; i < 60 && accessBusy; i++) await new Promise(r => setTimeout(r, 50));
    }
    accessBusy = true;
    access = { state: "checking", profile, email };
    try {
      if (!profile) {
        let setup = false;
        try {
          const res = await fetch(`${API_BASE}/api/admin/check`, { cache: "no-store" });
          if (res.ok) setup = !!(await res.json()).setup;
        } catch (e) { /* service unavailable */ }
        if (setup) showGate("setup-login", "Set up the first admin", "No admin accounts exist yet. Create a Chess Arena account or log in with an existing one first, then come back here and make it the first admin.");
        else showGate("nologin", "Admin access", "Log in to Chess Arena with an admin account, then open Admin again. The Admin tab shows on the site for admin accounts.");
        return false;
      }
      if (!email) {
        showGate("noemail", "Admin access", "Your Chess Arena account has no email address yet. Only accounts whose email is on the admin list can use this panel. Enter the admin email for this account below and click Save email.", { accountEmail: true, email: "" });
        return false;
      }
      let data = null;
      try {
        const res = await fetch(`${API_BASE}/api/admin/check?email=${encodeURIComponent(email)}`, { cache: "no-store" });
        if (!res.ok) throw new Error("bad status");
        data = await res.json();
      } catch (e) {
        access = { state: "offline", profile, email };
        showGate("offline", "Admin service unavailable", "The admin service could not be reached. Check your internet connection, then press Check again.");
        return false;
      }
      if (data.setup) {
        access = { state: "setup", profile, email };
        showGate("setup", "Set up the first admin", `No admin accounts exist yet. Make "${email}" the first admin email. A Chess Arena account with this email gets admin abilities.`, { setup: true, email });
        return false;
      }
      if (data.admin) {
        access = { state: "ok", profile, email };
        openApp();
        return true;
      }
      access = { state: "denied", profile, email };
      showGate("denied", "Not an admin account", `The account "${profile.name}" (${email}) is not on the admin list. If the email is missing or wrong, save the right email below. Otherwise ask an admin to add this email in the Admins tab, then press Check again.`, { accountEmail: true, email });
      return false;
    } finally {
      accessBusy = false;
    }
  }
  $("#setupBtn").onclick = async () => {
    const email = normEmail($("#setupEmail").value);
    $("#setupError").textContent = "";
    if (!email) { $("#setupError").textContent = "Enter a valid email address."; return; }
    const btn = $("#setupBtn");
    btn.disabled = true;
    try {
      const res = await fetch(`${API_BASE}/api/admins/add`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, actorEmail: email, bootstrap: true }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not add the first admin.");
      await checkAccess(true);
      if (access.state === "ok") {
        addLog("admin.add", `Added the first admin email ${email}`, "🛡️");
        toast("You are now an admin.");
      }
    } catch (e) {
      $("#setupError").textContent = e.message || "Could not add the first admin.";
    } finally { btn.disabled = false; }
  };
  async function saveAccountEmail() {
    const profile = currentProfile();
    const err = $("#accountEmailError");
    err.textContent = "";
    if (!profile) { err.textContent = "Log in on Chess Arena first."; return; }
    const email = normEmail($("#accountEmail").value);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) { err.textContent = "Enter a valid email address."; return; }
    const profiles = readJSON(PROFILE_KEY, {});
    if (!profiles[profile.key] || typeof profiles[profile.key] !== "object") { err.textContent = "Could not find the signed-in account in this browser."; return; }
    profiles[profile.key].email = email;
    writeJSON(PROFILE_KEY, profiles);
    freshMe();
    const btn = $("#accountEmailSave");
    btn.disabled = true;
    try {
      const ok = await checkAccess(true);
      if (ok) {
        addLog("admin.add", `Saved account email ${email}`, "✉️");
        toast("Email saved. You are now an admin.");
      }
    } finally { btn.disabled = false; }
  }
  $("#accountEmailSave").onclick = saveAccountEmail;
  $("#accountEmail").addEventListener("keydown", e => { if (e.key === "Enter") saveAccountEmail(); });
  $("#gateRetry").onclick = () => { checkAccess(true); };

  /* ---------- admin emails tab ---------- */
  let adminsList = [];
  function parseTs(v) {
    const s = String(v || "").trim().replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
    const t = Date.parse(s);
    return isNaN(t) ? 0 : t;
  }
  function renderAdminList() {
    const box = $("#adminList");
    if (!box) return;
    $("#adminCount").textContent = adminsList.length || "";
    box.innerHTML = adminsList.length ? adminsList.map(a => {
      const when = parseTs(a.createdAt);
      const by = !a.addedBy || a.addedBy === "first-admin" ? "as the first admin" : `by ${esc(a.addedBy)}`;
      return `<div class="mod-row"><div class="mod-icon" aria-hidden="true">🛡️</div><div class="mod-main"><b>${esc(a.email)}</b><small>Added ${esc(when ? fmtDT(when) : "—")} ${by}</small></div><div class="mod-actions"><button class="text-button btn-danger" data-admin-remove="${esc(a.email)}" type="button">Remove</button></div></div>`;
    }).join("") : `<p class="empty">No admin emails yet.</p>`;
  }
  async function loadAdminList() {
    if (access.state !== "ok") return;
    try {
      const res = await fetch(`${API_BASE}/api/admins?email=${encodeURIComponent(access.email)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load the admin list.");
      adminsList = Array.isArray(data.admins) ? data.admins : [];
      renderAdminList();
    } catch (e) {
      $("#adminList").innerHTML = `<p class="empty">${esc(e.message || "Could not load the admin list.")}</p>`;
    }
  }
  $("#adminAdd").onclick = async () => {
    if (access.state !== "ok") return;
    const email = normEmail($("#adminEmail").value);
    $("#adminError").textContent = "";
    if (!email) { $("#adminError").textContent = "Enter the email address to add."; return; }
    try {
      const res = await fetch(`${API_BASE}/api/admins/add`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, actorEmail: access.email }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not add that admin email.");
      adminsList = Array.isArray(data.admins) ? data.admins : adminsList;
      $("#adminEmail").value = "";
      renderAdminList();
      addLog("admin.add", `Added admin email ${email}`, "🛡️");
      toast(`${email} is now an admin. That account gets the Admin tab when it logs in.`);
    } catch (e) { $("#adminError").textContent = e.message || "Could not add that admin email."; }
  };
  $("#adminList").addEventListener("click", e => {
    const btn = e.target.closest("[data-admin-remove]");
    if (!btn || access.state !== "ok") return;
    const email = btn.dataset.adminRemove;
    const self = email === access.email;
    askConfirm("Remove admin email?", `Remove ${email} from the admin list? ${self ? "You will lose admin access right away." : "That account loses the Admin tab and panel access."}`, "Remove admin", async () => {
      $("#adminError").textContent = "";
      try {
        const res = await fetch(`${API_BASE}/api/admins/remove`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, actorEmail: access.email }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not remove that admin email.");
        adminsList = Array.isArray(data.admins) ? data.admins : adminsList;
        renderAdminList();
        addLog("admin.remove", `Removed admin email ${email}`, "🛡️");
        toast(`${email} is no longer an admin.`);
        if (self) await checkAccess(true);
      } catch (err) { $("#adminError").textContent = err.message || "Could not remove that admin email."; }
    });
  });

  /* ---------- activity log ---------- */
  function addLog(action, detail, icon = "•") {
    freshMe();
    log.unshift({ at: Date.now(), by: me?.name || "Guest", action, detail, icon });
    if (log.length > 200) log.length = 200;
    writeJSON(LOG_KEY, log);
    renderRecent();
    renderActivity();
  }
  function logRow(e) {
    return `<div class="mod-row"><div class="mod-icon" aria-hidden="true">${esc(e.icon || "•")}</div><div class="mod-main"><b>${esc(e.detail)}</b><small>${esc(fmtDT(e.at))} · by ${esc(e.by)} · ${esc(e.action)}</small></div></div>`;
  }
  function renderRecent() {
    const box = $("#recentActivity");
    if (!box) return;
    box.innerHTML = log.length ? log.slice(0, 5).map(logRow).join("") : `<p class="empty">No changes yet. Ban a player, grant badges or set a notice to see them here.</p>`;
  }
  function renderActivity() {
    const box = $("#activityList");
    if (!box) return;
    box.innerHTML = log.length ? log.map(logRow).join("") : `<p class="empty">No changes yet.</p>`;
  }

  /* ---------- overview ---------- */
  function renderTiles() {
    const active = draft.bans.filter(b => banStatus(b) === "active").length;
    const total = draft.bans.length;
    const players = Object.values(draft.grants).filter(r => Array.isArray(r) && r.length).length;
    const notice = draft.notice?.enabled && draft.notice.text.trim() ? "On" : "Off";
    const tiles = [["Active bans", active], ["Ban records", total], ["Players with badges", players], ["Site notice", notice]];
    $("#statTiles").innerHTML = tiles.map(([label, value]) => `<div class="tile"><small>${label}</small><strong class="${typeof value === "string" ? "small-value" : ""}">${esc(value)}</strong></div>`).join("");
  }
  function renderDirty() {
    const ps = publishState();
    $("#dirtyBanner").classList.toggle("off", ps.state === "live");
    if (ps.state === "dirty") {
      $("#dirtyText").textContent = "Unpublished changes — download moderation.js, then upload it with the site.";
      $("#dirtyDownload").textContent = "⬇️ Download moderation.js";
    } else if (ps.state === "downloaded") {
      $("#dirtyText").textContent = `Downloaded ${fmtDT(ps.at)} — upload the new moderation.js with the site zip to publish.`;
      $("#dirtyDownload").textContent = "⬇️ Download again";
    }
    let html;
    if (ps.state === "live") {
      const meta = publishedMeta?.exportedAt ? ` (published ${esc(fmtDT(publishedMeta.exportedAt))}${publishedMeta.exportedBy ? ` by ${esc(publishedMeta.exportedBy)}` : ""})` : " (nothing published yet)";
      html = `✅ In sync with the site's moderation.js${meta} <span class="pill ok">Published</span>`;
    } else if (ps.state === "downloaded") {
      html = `📦 <b>Downloaded ${esc(fmtDT(ps.at))}.</b> Add the new moderation.js to the site zip and upload it to publish. Players get it on their next page load.`;
    } else {
      html = `● <b>Unpublished changes.</b> Download moderation.js and upload it with the site zip to publish.`;
    }
    $("#publishStatus").innerHTML = html;
  }

  /* ---------- bans ---------- */
  function banRow(b) {
    const st = banStatus(b);
    const valueLine = b.type === "playerId" ? `<span class="mono">${esc(b.value)}</span>` : b.type === "email" ? `<span class="mono">${esc(b.label || "email")}</span>` : `<span>${esc(b.label || b.value)}</span>`;
    const typeTag = b.type === "email" ? "Email hash" : b.type === "playerId" ? "Player ID" : "Username";
    const pill = st === "active" ? `<span class="pill bad">🚫 Active</span>` : st === "lifted" ? `<span class="pill ok">✅ Lifted</span>` : `<span class="pill">⌛ Expired</span>`;
    const meta = st === "active"
      ? `<small>${esc(timeLeft(b.expiresAt))} · banned ${esc(fmtDT(b.createdAt))}${b.createdBy ? ` by ${esc(b.createdBy)}` : ""}</small>`
      : st === "lifted"
        ? `<small>✅ Lifted ${esc(fmtDT(b.liftedAt))}${b.liftedBy ? ` by ${esc(b.liftedBy)}` : ""} · originally banned ${esc(fmtDT(b.createdAt))}</small>`
        : `<small>⌛ Expired ${esc(fmtDT(b.expiresAt))} · banned ${esc(fmtDT(b.createdAt))}</small>`;
    const actions = st === "active"
      ? `<button class="ghost" data-action="lift" data-id="${esc(b.id)}" type="button">Lift ban</button>`
      : `<button class="ghost" data-action="reban" data-id="${esc(b.id)}" type="button">Ban again</button><button class="text-button btn-danger" data-action="delete" data-id="${esc(b.id)}" type="button">Delete</button>`;
    const icon = st === "active" ? "🚫" : st === "lifted" ? "✅" : "⌛";
    return `<div class="mod-row"><div class="mod-icon" aria-hidden="true">${icon}</div><div class="mod-main"><b>${valueLine} <small style="display:inline">· ${typeTag}</small></b><div class="mod-sub">${pill}</div><p class="mod-reason">${esc(b.reason || "No reason was given.")}</p>${meta}</div><div class="mod-actions">${actions}</div></div>`;
  }
  function renderBans() {
    const active = draft.bans.filter(b => banStatus(b) === "active").sort((a, b) => b.createdAt - a.createdAt);
    const history = draft.bans.filter(b => banStatus(b) !== "active").sort((a, b) => (b.liftedAt || b.expiresAt || b.createdAt) - (a.liftedAt || a.expiresAt || a.createdAt));
    $("#activeBanCount").textContent = active.length || "";
    $("#activeBans").innerHTML = active.length ? active.map(banRow).join("") : `<p class="empty">No active bans. All clear! ✅</p>`;
    $("#banHistory").innerHTML = history.length ? history.map(banRow).join("") : `<p class="empty">No lifted or expired bans yet.</p>`;
  }
  function syncBanCopy() {
    const c = BAN_COPY[$("#banType").value] || BAN_COPY.playerId;
    $("#banValue").placeholder = c.placeholder;
    $("#banHint").textContent = c.hint;
  }
  function localProfiles() {
    const profiles = readJSON(PROFILE_KEY, {});
    return Object.entries(profiles).filter(([, p]) => p && typeof p === "object" && p.name).map(([key, p]) => ({ key, ...p }));
  }
  function renderProfilePicker() {
    const list = localProfiles();
    const sel = $("#banProfilePick");
    sel.innerHTML = `<option value="">Pick a profile in this browser…</option>` + list.map((p, i) => `<option value="${i}">${esc(p.name)}${p.email ? ` · ${esc(maskEmail(p.email))}` : ""}${p.id ? " · has player ID" : ""}</option>`).join("");
    sel.onchange = () => {
      const idx = sel.value;
      sel.value = "";
      const p = list[Number(idx)];
      if (!p) return;
      if (p.id) { $("#banType").value = "playerId"; $("#banValue").value = p.id; }
      else { $("#banType").value = "username"; $("#banValue").value = p.name; }
      syncBanCopy();
      $("#banError").textContent = "";
      $("#banReason").focus();
    };
  }
  async function buildBan(type, rawValue, reason, duration) {
    const value = String(rawValue || "").trim();
    if (!value) return { error: type === "playerId" ? "Enter the player ID to ban." : type === "email" ? "Enter the email address to ban." : "Enter the username to ban." };
    let rec;
    if (type === "playerId") {
      const id = value.toLowerCase();
      if (!/^[0-9a-f]{16}$/.test(id)) return { error: "A player ID is 16 characters using 0–9 and a–f." };
      if (draft.bans.some(b => b.type === "playerId" && b.value === id && banStatus(b) === "active")) return { error: "That player already has an active ban." };
      rec = { type, value: id, label: id };
    } else if (type === "username") {
      if (!/^[\w-]{3,18}$/.test(value)) return { error: "Usernames are 3–18 letters, numbers, _ or -." };
      const key = value.toLowerCase();
      if (draft.bans.some(b => b.type === "username" && b.value === key && banStatus(b) === "active")) return { error: "That username already has an active ban." };
      rec = { type, value: key, label: value };
    } else {
      const email = normEmail(value);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email address." };
      const hash = await sha256(email);
      if (draft.bans.some(b => b.type === "email" && b.value === hash && banStatus(b) === "active")) return { error: "That email already has an active ban." };
      rec = { type, value: hash, label: maskEmail(email) };
    }
    const now = Date.now();
    const by = freshMe()?.name || "Guest";
    return { ban: { id: makeId(), ...rec, reason: String(reason || "").trim().slice(0, 160) || "No reason was given.", createdAt: now, createdBy: by, expiresAt: duration ? now + duration : null, liftedAt: null, liftedBy: null } };
  }
  async function targetsMe(ban) {
    const m = freshMe();
    if (!m) return false;
    if (ban.type === "username") return ban.value === normName(m.name);
    if (ban.type === "playerId") return !!m.id && ban.value === normName(m.id);
    if (ban.type === "email") return !!m.email && ban.value === (await sha256(normEmail(m.email)));
    return false;
  }
  function commitBan(ban) {
    draft.bans.unshift(ban);
    persistDraft();
    addLog("ban.add", `Banned ${TYPE_LABEL[ban.type].toLowerCase()} ${ban.label}${ban.expiresAt ? ` (${timeLeft(ban.expiresAt)})` : " (permanent)"} · ${ban.reason}`, "🚫");
    $("#banValue").value = "";
    $("#banReason").value = "";
    renderBans(); renderTiles(); renderDirty();
    toast("Ban saved locally — download moderation.js to publish.");
  }
  $("#banType").onchange = syncBanCopy;
  $("#banAdd").onclick = async () => {
    $("#banError").textContent = "";
    const type = $("#banType").value;
    const reason = $("#banReason").value.trim();
    if (reason.length < 2) { $("#banError").textContent = "Add a short reason so the player knows why."; return; }
    const durRaw = $("#banDuration").value;
    const built = await buildBan(type, $("#banValue").value, reason, durRaw ? Number(durRaw) : null);
    if (built.error) { $("#banError").textContent = built.error; return; }
    if (await targetsMe(built.ban)) {
      askConfirm("Ban your own account?", "This ban matches the account you are using right now. You will be locked out of Chess Arena on this browser as soon as it is published.", "Ban my account", () => commitBan(built.ban));
    } else {
      commitBan(built.ban);
    }
  };
  function onBanListClick(e) {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const b = draft.bans.find(x => x.id === btn.dataset.id);
    if (!b) return;
    const act = btn.dataset.action;
    if (act === "lift") {
      b.liftedAt = Date.now();
      b.liftedBy = freshMe()?.name || "Guest";
      persistDraft();
      addLog("ban.lift", `Lifted ban on ${b.label}`, "✅");
      renderBans(); renderTiles(); renderDirty();
      toast("Ban lifted locally — download moderation.js to publish.");
    } else if (act === "reban") {
      const now = Date.now();
      draft.bans.unshift({ ...b, id: makeId(), createdAt: now, createdBy: freshMe()?.name || "Guest", liftedAt: null, liftedBy: null, expiresAt: now + 7 * 86400000 });
      persistDraft();
      addLog("ban.add", `Banned ${b.label} again for 7 days`, "🚫");
      renderBans(); renderTiles(); renderDirty();
      toast("Ban added again for 7 days (local draft).");
    } else if (act === "delete") {
      askConfirm("Delete ban record?", `This removes the ban record for ${b.label} from this browser. Upload a new moderation.js to change what is live.`, "Delete record", () => {
        draft.bans = draft.bans.filter(x => x.id !== b.id);
        persistDraft();
        addLog("ban.delete", `Deleted ban record for ${b.label}`, "🗑️");
        renderBans(); renderTiles(); renderDirty();
        toast("Ban record deleted.");
      });
    }
  }
  $("#activeBans").addEventListener("click", onBanListClick);
  $("#banHistory").addEventListener("click", onBanListClick);

  /* ---------- roles & badges ---------- */
  const roleChecks = () => $$("[data-role-check]");
  function renderRoleChecks() {
    $("#roleChecks").innerHTML = ROLES.map(r => `<label><input type="checkbox" value="${esc(r)}" data-role-check> ${roleIcon(r)} ${esc(r)}</label>`).join("");
  }
  function fillGrant(id) {
    const pid = String(id || "").trim().toLowerCase();
    $("#grantId").value = pid;
    roleChecks().forEach(c => { c.checked = !!(draft.grants[pid] || []).includes(c.value); });
  }
  function renderGrants() {
    const ids = Object.keys(draft.grants).filter(id => Array.isArray(draft.grants[id]) && draft.grants[id].length);
    const profiles = localProfiles();
    const nameFor = id => profiles.find(p => p.id === id)?.name || "";
    $("#grantList").innerHTML = ids.length ? ids.map(id => {
      const name = nameFor(id);
      const chips = draft.grants[id].map(r => `<span class="pill">${roleIcon(r)} ${esc(r)}</span>`).join("");
      return `<div class="mod-row"><div class="mod-icon" aria-hidden="true">🏷️</div><div class="mod-main"><b>${name ? esc(name) : "Player"} <small class="mono" style="display:inline">${esc(id)}</small></b><div class="mod-sub">${chips}</div></div><div class="mod-actions"><button class="ghost" data-grant-edit="${esc(id)}" type="button">Edit</button><button class="text-button btn-danger" data-grant-remove="${esc(id)}" type="button">Remove</button></div></div>`;
    }).join("") : `<p class="empty">No role badges yet. Pick a player ID above and choose roles.</p>`;
  }
  $("#grantId").addEventListener("input", e => {
    const pid = e.target.value.trim().toLowerCase();
    roleChecks().forEach(c => { c.checked = !!(draft.grants[pid] || []).includes(c.value); });
  });
  $("#grantMe").onclick = () => {
    const m = freshMe();
    if (!m) { $("#grantError").textContent = "Log in on Chess Arena first to use your player ID."; return; }
    if (!m.id) { $("#grantError").textContent = "Your player ID is not ready yet. Open the Friends tab on Chess Arena once, then try again."; return; }
    $("#grantError").textContent = "";
    fillGrant(m.id);
  };
  $("#grantSave").onclick = () => {
    $("#grantError").textContent = "";
    const id = $("#grantId").value.trim().toLowerCase();
    const roles = roleChecks().filter(c => c.checked).map(c => c.value);
    if (!/^[0-9a-f]{16}$/.test(id)) { $("#grantError").textContent = "Enter a valid 16-character player ID."; return; }
    if (roles.length) draft.grants[id] = roles; else delete draft.grants[id];
    persistDraft();
    addLog("roles.set", roles.length ? `Set ${roles.join(", ")} for ${id}` : `Removed all roles from ${id}`, "🏷️");
    renderGrants(); renderTiles(); renderDirty();
    toast(roles.length ? "Badges saved locally — download moderation.js to publish." : "Roles cleared locally — download moderation.js to publish.");
  };
  $("#grantClear").onclick = () => { roleChecks().forEach(c => { c.checked = false; }); $("#grantError").textContent = ""; };
  $("#grantLegacy").onclick = () => {
    downloadFile("badges.js", `window.ARENA_BADGES = ${JSON.stringify(draft.grants, null, 2)};\n`);
    addLog("publish.legacy", "Downloaded legacy badges.js", "📦");
    toast("Downloaded badges.js (legacy, roles only).");
  };
  $("#grantList").addEventListener("click", e => {
    const edit = e.target.closest("[data-grant-edit]");
    if (edit) {
      fillGrant(edit.dataset.grantEdit);
      $("#grantId").focus();
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const rm = e.target.closest("[data-grant-remove]");
    if (rm) {
      const id = rm.dataset.grantRemove;
      askConfirm("Remove role badges?", `Remove all role badges from ${id}? The player loses these badges after you publish moderation.js.`, "Remove badges", () => {
        delete draft.grants[id];
        persistDraft();
        addLog("roles.set", `Removed all roles from ${id}`, "🏷️");
        renderGrants(); renderTiles(); renderDirty();
        if ($("#grantId").value.trim().toLowerCase() === id) roleChecks().forEach(c => { c.checked = false; });
        toast("Roles removed locally — download moderation.js to publish.");
      });
    }
  });

  /* ---------- notice ---------- */
  function updateNoticePreview() {
    const text = $("#noticeText").value.trim();
    const on = $("#noticeEnabled").checked && text;
    $("#noticeCount").textContent = `${$("#noticeText").value.length} / 240`;
    $("#noticePreviewText").textContent = on ? text : "Nothing to show yet.";
    $("#noticePreviewBox").style.opacity = on ? "1" : ".55";
  }
  function renderNotice() {
    const n = draft.notice;
    $("#noticeEnabled").checked = !!(n && n.enabled);
    $("#noticeText").value = n?.text || "";
    updateNoticePreview();
  }
  $("#noticeText").addEventListener("input", updateNoticePreview);
  $("#noticeEnabled").addEventListener("change", updateNoticePreview);
  $("#noticeSave").onclick = () => {
    $("#noticeError").textContent = "";
    const text = $("#noticeText").value.trim().slice(0, 240);
    if ($("#noticeEnabled").checked && !text) { $("#noticeError").textContent = "Write a notice first, or turn the notice off."; return; }
    draft.notice = $("#noticeEnabled").checked ? { enabled: true, text, updatedAt: Date.now(), updatedBy: freshMe()?.name || "Guest" } : null;
    persistDraft();
    addLog("notice.set", draft.notice ? `Notice set: "${draft.notice.text.slice(0, 80)}"` : "Notice removed", "📣");
    renderNotice(); renderTiles(); renderDirty();
    toast(draft.notice ? "Notice saved locally — download moderation.js to publish." : "Notice removed locally — download moderation.js to publish.");
  };
  $("#noticeRemove").onclick = () => {
    $("#noticeError").textContent = "";
    draft.notice = null;
    persistDraft();
    addLog("notice.set", "Notice removed", "📣");
    renderNotice(); renderTiles(); renderDirty();
    toast("Notice removed locally — download moderation.js to publish.");
  };

  /* ---------- publish / import ---------- */
  function downloadFile(name, text) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function downloadModeration() {
    const active = draft.bans.filter(b => banStatus(b) === "active").length;
    const players = Object.keys(draft.grants).length;
    const by = freshMe()?.name || "Guest";
    downloadFile("moderation.js", toModerationJs(draft, by));
    writeJSON(DOWNLOAD_KEY, { at: Date.now(), by, canonical: canonical(draft) });
    addLog("publish.download", `Downloaded moderation.js (${active} active ${active === 1 ? "ban" : "bans"}, ${players} ${players === 1 ? "player" : "players"} with badges)`, "⬇️");
    renderDirty();
    toast("Downloaded moderation.js — add it to the site zip and upload it to publish.");
  }
  $("#downloadBtn").onclick = downloadModeration;
  $("#heroDownload").onclick = downloadModeration;
  $("#dirtyDownload").onclick = downloadModeration;
  $("#importBtn").onclick = () => $("#importFile").click();
  $("#importFile").onchange = async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const { data, meta } = parseModerationText(await file.text());
      draft = data;
      persistDraft();
      if (meta && (meta.version || meta.exportedAt)) {
        writeJSON(DOWNLOAD_KEY, { at: Number(meta.exportedAt) || Date.now(), by: String(meta.exportedBy || ""), canonical: canonical(draft) });
      }
      addLog("import", `Imported ${file.name}`, "📂");
      renderAll();
      toast(`Imported ${file.name}. Publish it by downloading moderation.js and uploading it with the site.`);
    } catch (err) {
      toast("Could not read that file. Import a moderation.js or moderation JSON file.", true);
    }
  };
  $("#reloadLiveBtn").onclick = () => {
    askConfirm("Reload live moderation.js?", "This replaces your local draft (badges, bans and notice saved in this browser) with the moderation.js that is live on the site.", "Reload live file", async () => {
      await loadLivePublished();
      draft = clone(published);
      persistDraft();
      addLog("reload", "Reloaded draft from the live moderation.js", "↺");
      renderAll();
      toast("Draft reloaded from the live moderation.js.");
    }, false);
  };

  /* ---------- tabs, theme, account ---------- */
  function showTab(name) {
    $$("#nav button").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
    $$(".tab-panel").forEach(p => p.classList.toggle("off", p.dataset.panel !== name));
    if (name === "users") renderProfilePicker();
    if (name === "admins") loadAdminList();
    if (name === "activity") renderActivity();
  }
  $("#nav").addEventListener("click", e => {
    const b = e.target.closest("[data-tab]");
    if (b) showTab(b.dataset.tab);
  });
  document.addEventListener("click", e => {
    const g = e.target.closest("[data-goto]");
    if (!g) return;
    showTab(g.dataset.goto);
    if (g.dataset.focus) $(g.dataset.focus)?.focus();
  });
  $("#theme").onchange = e => { document.body.dataset.theme = e.target.value; };
  $("#accountBtn").onclick = () => {
    askConfirm("Log out of Chess Arena?", "You will be logged out on this browser.", "Log out", () => {
      localStorage.removeItem("ca_current_user");
      location.reload();
    }, false);
  };
  $("#clearLog").onclick = () => {
    askConfirm("Clear activity history?", "This clears the local activity list in this browser. It does not change badges, bans or the notice.", "Clear history", () => {
      log = [];
      writeJSON(LOG_KEY, log);
      renderActivity(); renderRecent();
      toast("Activity history cleared.");
    });
  };

  function renderAll() {
    freshMe();
    renderTiles();
    renderRecent();
    renderBans();
    renderGrants();
    renderNotice();
    renderActivity();
    renderDirty();
    renderProfilePicker();
  }

  /* Keep the header account button, the gate and recorded names in step with other tabs. */
  window.addEventListener("storage", e => { if (e.key === "ca_current_user" || e.key === PROFILE_KEY || e.key === null) { freshMe(); checkAccess(); } });
  window.addEventListener("pageshow", () => { freshMe(); checkAccess(); });

  /* ---------- start ---------- */
  (async function init() {
    await loadSiteConstants();
    await loadLivePublished();
    log = readJSON(LOG_KEY, []);
    if (!Array.isArray(log)) log = [];
    const saved = readJSON(DRAFT_KEY, null);
    draft = saved ? normalizeData(saved) : clone(published);
    renderRoleChecks();
    syncBanCopy();
    await checkAccess(true);
  })();
})();
