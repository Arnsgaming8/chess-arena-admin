# Chess Arena — Admin Panel Add-on

A static admin panel add-on for the **Chess Arena** Cloudflare Worker site
(<https://chessarena.adipatel03.workers.dev/>).

It adds an admin area at **`/admin/`** (open to anyone for now — no login or password check) where you can:

- **Ban and unban players** by username, player ID, or email (email is stored as a SHA-256 hash only), with a reason and a duration (1 hour, 1 day, 7 days, 30 days, or permanent).
- **Grant role badges** (Verified, Owner, CEO, …) to any player ID.
- **Publish a site notice** — a dismissible banner under the site header.
- **See a local activity log** of everything done from the panel.

There is **no backend and no database**. The panel runs fully in the browser, keeps a draft in `localStorage`, and "publishes" by generating a `moderation.js` file that the site loads through the small `admin-addon.js` script.

## Download

**Direct zip download (ready to upload to Cloudflare):**

<https://github.com/Arnsgaming8/chess-arena-admin/releases/latest/download/chess-arena-admin-worker.zip>

The workflow in this repo rebuilds the zip from the live site files + the add-on sources and attaches it to the release. A copy is also committed at [`chess-arena-admin-worker.zip`](chess-arena-admin-worker.zip) on `main`.

## Access (open to anyone for now)

The panel is **open to anyone for now**. There is no admin-email check and no password step:

- Every visitor sees the **Admin** tab in the site navigation. Clicking it opens `/admin/`.
- `/admin/` opens straight to the panel, also when nobody is logged in.
- If a player is logged in, the panel shows their name in the activity log and in downloads (`exportedBy`); otherwise it uses `Guest`.
- The site's admin list (`ADMINS` in `script.js`) is still in the code, but it no longer blocks the panel.

Add a real gate (Worker + login) when the backend is set up.

## Install on Cloudflare

1. Open the Cloudflare dashboard → **Workers & Pages** → your Chess Arena Worker → **Deployments** → **Upload static files**.
2. Drop in `chess-arena-admin-worker.zip` and click **Deploy**.
3. Wait about a minute, then open <https://chessarena.adipatel03.workers.dev/admin/> — or click **Admin** in the site navigation.

> **Note:** Uploading static files replaces the full asset set of the Worker. This zip contains every file the live site has right now, unchanged except for small additive hooks, plus the new admin files. Do not upload it over later edits that exist only in the dashboard.

## How to use the admin panel

1. Open **`/admin/`**, or click the **Admin** tab in the site navigation (the tab is shown to everyone for now).
2. The panel opens at once. There is no login, admin-email check or password step right now.
3. Use the tabs:
   - **Overview** — counts, publish state, how publishing works, recent changes.
   - **Bans** — add a ban (pick type, value, duration, reason) and see active bans and ban history. Lifted bans move to history, where you can ban again or delete the record.
   - **Roles** — enter a player ID (or pick a profile saved in this browser), tick roles, save. A player's ID is shown in the game player strip and in the Friends list.
   - **Notice** — write a short announcement (up to 240 characters) and toggle it on the site.
   - **Activity** — the local action log (last 200 entries, this browser only).

### Publishing (important)

The panel is static, so changes do **not** go live by themselves:

1. Click **Download moderation.js** (Overview, the green banner, or the hero button).
2. Put the downloaded `moderation.js` next to `index.html` in the site zip, replacing the old `moderation.js`.
3. Upload the zip to the Worker again (Deployments → Upload static files → Deploy).

The site loads `moderation.js` on every page load and refreshes it every 60 seconds, so new bans, badges and notices apply on the next load without any other action. Players who already have the site open get the update within a minute — including role removals.

The publish card shows the current state:

| State | Meaning |
| --- | --- |
| ✅ In sync | Your draft matches the live `moderation.js`. |
| 📦 Downloaded | You downloaded the new `moderation.js`; upload it with the site zip to publish. |
| ● Unpublished changes | Your draft has changes that were not downloaded yet. |

Other tools on the Overview tab:

- **Import file** — load a `moderation.js` (or moderation JSON) into your draft, e.g. one downloaded from another browser or admin.
- **Reload live file** — replace your local draft with the `moderation.js` that is live on the site.

### Publishing with only the dashboard (no rebuild)

After any publish you only need to replace **one file** in the zip: `moderation.js`. If you keep your own copy of the zip, update that file and re-upload.

## What the add-on does on the site (`admin-addon.js`)

- Shows the **notice banner** under the header. Players can dismiss it with ×; a new notice appears again.
- Applies **role badges** next to player names in games and friend lists (same icons as the site: ✔️ Verified, 👑 Owner, 🏷️ for other roles).
- **Blocks banned accounts**: at login/signup an inline error explains the ban; a logged-in banned player gets a full-screen "Account banned" dialog with the reason, the end date, and a "Log out and continue as guest" button.
- Shows the **Admin** nav tab to every visitor (open to anyone for now) and makes it open `/admin/`.
- Refreshes `moderation.js` every 60 seconds and when the tab becomes visible.

A ban matches when **any** of these is true:

- the profile's player ID equals a `playerId` ban,
- the lowercase username equals a `username` ban,
- SHA-256 of the lowercase, trimmed email equals an `email` ban.

`moderation.js` contains only **active** bans (with their expiry time), badges, and the notice. Ban history and expired/lifted records stay in the admin's browser, never in the published file.

## Files

### Add-on source files (in this repo)

| File | Purpose |
| --- | --- |
| `site/admin/index.html` | Admin panel page (`/admin/`). |
| `site/admin/admin.css` | Panel styles built on the site's `style.css` variables and components. |
| `site/admin/admin.js` | Panel logic: tabs, bans, roles, notice, download/import/publish state. |
| `site/admin-addon.js` | Site-side add-on loaded by `index.html`: badges, notice, ban modal, admin tab redirect, refresh. |
| `site/moderation.js` | Starter (empty) published data file. |
| `scripts/patch-live.mjs` | Applies the small additive hooks to fresh copies of the live `index.html` and `script.js`. Idempotent. |
| `scripts/build.mjs` | Validates `site/` and builds `chess-arena-admin-worker.zip` (byte-for-byte reproducible). |
| `.github/workflows/build-release.yml` | Fetches the live site files, patches them, builds the zip, commits it, and updates the release. |

### Hooks added to the live files

`index.html` — one added line after `script.js`:

```html
<script src="admin-addon.js"></script>
```

`script.js` — three additive changes, nothing removed:

1. `mergeBadgeGrants(a, b)` and `syncBadgeGrants()` helpers next to the grants state. Grants from the legacy `badges.js` and from `moderation.js` are kept in separate variables (`badgeGrants`, `moderationGrants`) and merged into `grants`, so role removals published in `moderation.js` also apply to open pages.
2. In the auth submit handler, an awaited `window.ChessArenaBeforeLogin(...)` hook runs before an account is created or logged in. If it returns a message, the login/signup is denied with that message.
3. A `window.ChessArena` bridge at the end of the file: `state()`, `setGrants(next)` (replaces the `moderation.js` role set and re-renders) and `refresh()` for the add-on.

All other live files (`style.css`, `bot.js`, `offline1v1.js`) are included unchanged in the zip.

### Zip layout (10 files, at the top level)

```
index.html
style.css
bot.js
offline1v1.js
script.js
admin-addon.js
moderation.js
admin/index.html
admin/admin.css
admin/admin.js
```

## Build it yourself

Requirements: Node.js 18+ (no dependencies).

```bash
# 1. Put fresh copies of the live files in site/:
#    index.html (from /), style.css, bot.js, offline1v1.js, script.js
# 2. Apply the additive hooks (safe to re-run):
node scripts/patch-live.mjs
# 3. Build and validate the zip:
node scripts/build.mjs
```

On a clean checkout, fetch the live files first:

```bash
U=https://chessarena.adipatel03.workers.dev
curl -fsSL "$U/" -o site/index.html
curl -fsSL "$U/style.css" -o site/style.css
curl -fsSL "$U/bot.js" -o site/bot.js
curl -fsSL "$U/offline1v1.js" -o site/offline1v1.js
curl -fsSL "$U/script.js" -o site/script.js
node scripts/patch-live.mjs
node scripts/build.mjs
```

(That is exactly what the GitHub Actions workflow does.)

## Notes and limitations

- **Open access for now.** Anyone can open `/admin/` and use it. There is no login, email check or password prompt. Any visitor can prepare bans, badges and a notice in their own browser, and exported `moderation.js` files carry the logged-in player's name (or `Guest`). The live site changes only when a new `moderation.js` is uploaded with the zip.
- **Client-side bans can be bypassed.** A determined banned player can clear the site's `localStorage`, use a private window or another browser, or block `moderation.js`. Bans by username, player ID and email stop normal use and casual evasion. Strong enforcement would need a server-side check (a Worker with D1/KV), which this add-on deliberately does not include.
- **No player directory.** A static site has no list of all players. To ban someone you need their username, player ID (shown in the game player strip and in Friends) or email address; the Bans tab's profile picker only lists profiles saved in your own browser.
- **Admin data is per-browser.** Draft, ban history and the activity log live in this browser's `localStorage`. They are not shared between browsers or devices; use **Download** / **Import** to move data. The panel follows login and logout in other tabs for the name it records.
- **`moderation.js` is public.** It never contains email addresses (only hashes), but banned usernames/player IDs, ban reasons and the notice text are visible to anyone who opens the file.
- **Changing the admin list.** The panel no longer reads `ADMINS` from `script.js`; the add-on shows the Admin tab to everyone and `/admin/` has no gate for now. `ADMINS` still exists in `script.js` for the old in-page admin view and can be used again when the gate returns. `ROLES` is still read from `script.js` at runtime.
- **Legacy `badges.js`.** The site's old `badges.js` loader returns 404 on the live site; it is left untouched. Roles tab has a "Download badges.js only (legacy)" link if you still want the old single-file badges format.
- **Old in-page admin view.** The previous admin view inside `script.js` is still in the code but stays hidden; the Admin nav tab opens `/admin/` instead.
