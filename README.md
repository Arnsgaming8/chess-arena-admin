# Chess Arena — Admin Panel + Groups Add-on

Add-ons for the **Chess Arena** Cloudflare Worker site
(<https://chessarena.adipatel03.workers.dev/>):

- **Admin access by email (Neon database).** Admin emails are stored in a Neon Postgres database. When a player logs in or signs up on the site with one of those emails, that account gets the **Admin** tab and can open the admin panel at **`/admin/`**. Other accounts cannot open the panel.
- **Admin panel at `/admin/`** — ban/unban players, grant role badges, publish a site notice, manage the admin email list (Admins tab) and see a local activity log.
- **Groups** — players create groups or join them with a 6-letter code. Each win by a member adds **+1** to the group score, each loss subtracts **1**, draws add 0.

The admin email list and groups are stored in a small API Worker (`chess-arena-api`) that talks to Neon. That API Worker is already deployed and running at:

```
https://chess-arena-api.arnavjug-04f.workers.dev
```

## Download

**Direct zip download (ready to upload to Cloudflare):**

<https://github.com/Arnsgaming8/chess-arena-admin/releases/latest/download/chess-arena-admin-worker.zip>

A copy is also committed at [`chess-arena-admin-worker.zip`](chess-arena-admin-worker.zip) on `main`. The workflow in this repo rebuilds the zip from the live site files + the add-on sources and attaches it to the release.

## Install on Cloudflare (site zip)

1. Open the Cloudflare dashboard → **Workers & Pages** → your Chess Arena Worker → **Deployments** → **Upload static files**.
2. Drop in `chess-arena-admin-worker.zip` and click **Deploy**.
3. Wait about a minute, then open <https://chessarena.adipatel03.workers.dev/>. The new **Groups** tab is visible to everyone. The **Admin** tab appears only for admin accounts.

> **Note:** Uploading static files replaces the full asset set of the Worker. This zip contains every file the live site has right now, unchanged except for small additive hooks, plus the new admin and groups files. Do not upload it over later edits that exist only in the dashboard.

The API Worker is already live, so the zip works right after upload. You only need to redeploy it if you change `worker/chess-arena-api.js` or point it at another Neon database (see [API Worker and database](#api-worker-and-database)).

## Admin access

Admin emails live in the `admins` table in Neon (lower-case).

Chess Arena logins use a **username and password**. Each account also stores an **email address** (optional at signup). Admin access is matched to the email saved on the account, not to the username.

### First admin

The admin list is **empty right now**. While it is empty, `/admin/` shows a **Set up the first admin** form to any signed-in account:

1. On the site, log in or sign up (any username).
2. Open **`/admin/`**.
3. If the account has no email, or the wrong email, the page shows an **Account email** box. Type the email that should be the first admin and click **Save email**. (Skip this step if the account already has that email.)
4. The page shows *Set up the first admin* with that email. Click **Make this account the first admin**.
5. The panel opens. Now add the other admin emails in the **Admins tab**.

> Do this right after you upload the zip: while the admin list is empty, the first signed-in account that opens `/admin/` can claim it.

You can also add the first admin by hand in the Neon SQL editor:

```sql
insert into admins (email, added_by) values ('you@example.com', 'manual');
```

### Adding and removing admin emails in the panel

- **Admins** tab in `/admin/` lists all admin emails.
- Type an email and click **Add admin email**. Emails are trimmed and stored in lower case, so `You@Example.com` and `you@example.com` are the same.
- **Remove** deletes an email after a confirmation. You cannot remove the last admin. If you remove your own email, the panel closes at once and the Admin tab disappears.
- Changes apply to the site straight away; open site tabs refresh the Admin tab check every 60 seconds, on tab focus, on login/logout and on page show.

### Giving an existing account admin access

1. Make sure the email is on the admin list (Admins tab or SQL).
2. On the site, log in to the account that should be the admin.
3. Open **`/admin/`**. If the account has no email or a different one, type the admin email in the **Account email** box and click **Save email**.
4. Access is checked again at once. If the email is on the list, the panel opens and the **Admin** tab appears on the site.

### How the gate works

- `site/admin-addon.js` asks the API `GET /api/admin/check?email=...` for the email of the profile that is logged in on this site. If the answer is `admin: true`, the **Admin** tab is shown and opens `/admin/`; otherwise the tab stays hidden and the link goes nowhere.
- `/admin/` asks the same API before showing anything:
  - logged out → "Admin access" (log in on the site first),
  - admin list empty and logged in with an email → *Set up the first admin*,
  - email on the list → panel opens,
  - no email, or any other email → "Not an admin account", with an **Account email** box to save the right email on the account,
  - API unreachable → an offline message with **Check again**.
- Accounts without an email cannot be admin accounts until they save an email on the gate.
- Admin emails must match the email saved on the Chess Arena account. Use the **Account email** box on the `/admin/` gate to save or change it.

## Groups

Open the **Groups** tab in the site navigation.

- **Create a group** with a name (2–30 characters, unique, case-insensitive). The creator joins it and owns it. A 6-character join code is generated (letters and digits, easy to read).
- **Join with a code** — enter a member's code; it is not case sensitive. Members see the code in the group row; non-members do not.
- **Score** — every win by a current member adds **+1**, every loss subtracts **1**, draws add 0. The group score is the sum of all current members' wins minus losses. The **All groups** list is ranked by score (then wins, then creation date) and shows each group's combined record and member chips (`name W–L (points)`).
- **Which games count** — only games against another person: **online games** on the main board and **Offline 1v1** games. When such a game ends while the player is logged in, `groups.js` sends the result to the API. Every group the player is in gets the win/loss/draw. A toast shows the change, e.g. `Group score +1 (win): Team Alpha now 3`. Games against the computer (bot) and pass-and-play games on one device do **not** change the score. Draws show `Group score 0 (draw)`.
- **Leave** removes you and your wins/losses from the group score. If the owner leaves, ownership goes to the oldest remaining member; if nobody is left, the group is deleted.
- **Delete** (owner only) deletes the group and its member records.
- **Limits** — a player can own up to 5 groups; a group holds up to 100 members; the list shows the top 100 groups.

## The admin panel

Open **`/admin/`** (or the **Admin** tab). Tabs:

- **Overview** — counts, publish state, how publishing works, recent changes.
- **Bans** — ban a player by username, player ID or email (email is stored as a SHA-256 hash only), with a reason and duration (1 hour, 1 day, 7 days, 30 days, or permanent). Lift or re-ban from the list.
- **Roles** — grant role badges (Verified, Owner, CEO, …) to a player ID.
- **Notice** — publish or hide a short site notice.
- **Admins** — manage the admin email list (live, saved in Neon; see above).
- **Activity** — local action log (last 200 entries, this browser only).

### Publishing moderation data

Bans, roles and the notice are still **static**: they live in `moderation.js`, not in the database. The panel does not publish them by itself:

1. Click **Download moderation.js** (Overview, the green banner, or the hero button).
2. Put the downloaded `moderation.js` next to `index.html` in the site zip, replacing the old `moderation.js`.
3. Upload the zip to the Worker again (Deployments → Upload static files → Deploy).

The site loads `moderation.js` on every page load and refreshes it every 60 seconds, so bans, badges and notices apply on the next load and reach open tabs within a minute. **Import file** and **Reload live file** on the Overview tab help you move or reset the draft. Only the **Admins** tab talks to the database.

## API Worker and database

- **Worker URL:** `https://chess-arena-api.arnavjug-04f.workers.dev` (also `/health`, which checks the database connection).
- **Source:** [`worker/chess-arena-api.js`](worker/chess-arena-api.js) — plain JavaScript, no npm dependencies. It uses Neon's SQL over HTTP endpoint with `fetch`.
- **Secret:** `NEON_DATABASE_URL` — the Neon pooled connection string (`postgresql://...?sslmode=require`). Set it as a Worker secret in the Cloudflare dashboard (Worker → Settings → Variables and Secrets).
- **Database:** Neon Postgres project `chess-arena`. Tables:

```sql
create table if not exists admins (
  email text primary key,
  added_by text not null default 'first-admin',
  created_at timestamptz not null default now()
);

create table if not exists groups (
  id bigserial primary key,
  name text not null,
  name_key text not null unique,
  code text not null unique,
  owner_id text not null,
  owner_name text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists group_members (
  group_id bigint not null references groups(id) on delete cascade,
  player_id text not null,
  name text not null default 'Player',
  wins integer not null default 0,
  losses integer not null default 0,
  draws integer not null default 0,
  joined_at timestamptz not null default now(),
  primary key (group_id, player_id)
);
create index if not exists group_members_player_idx on group_members (player_id);
```

Admin emails are lower-case. Groups are stored by the site's 16-character hex player ID. Manage the list by SQL when you want to, or use the **Admins** tab.

### API routes

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Service and database status. |
| GET | `/api/admin/check?email=` | `{ admin, setup }` for an email; `setup: true` means the admin list is empty. |
| GET | `/api/admins?email=` | Admin list. Allowed when the list is empty or `email` is an admin. |
| POST | `/api/admins/add` | `{ email, actorEmail }` — add an admin. Allowed when the list is empty (first admin) or `actorEmail` is an admin. |
| POST | `/api/admins/remove` | `{ email, actorEmail }` — remove an admin. `actorEmail` must be an admin; the last admin cannot be removed. |
| GET | `/api/groups?player=` | Groups ranked by score; `player` adds `mine`, `isOwner` and the join `code` for groups that player is in. |
| POST | `/api/groups/create` | `{ name, playerId, playerName }` — create a group and join it. |
| POST | `/api/groups/join` | `{ code, playerId, playerName }` — join by code. |
| POST | `/api/groups/leave` | `{ groupId, playerId }` — leave; transfers ownership or deletes an empty group. |
| POST | `/api/groups/delete` | `{ groupId, playerId }` — owner deletes the group. |
| POST | `/api/groups/result` | `{ playerId, name, result }` — `win`, `loss` or `draw`; updates every group the player is in and returns the updated group scores. |

CORS is open (`*`) so the static site can call the API from any domain or the workers.dev site.

### Changing the API URL

The default URL is stored as `DEFAULT_API` in `site/admin-addon.js`, `site/groups.js` and `site/admin/admin.js`. To point the site at another Worker without editing those files, define `window.CA_API_BASE` before those scripts load, e.g. in `index.html`:

```html
<script>window.CA_API_BASE = "https://your-api-worker.workers.dev";</script>
```

On `/admin/`, add `?api=https://your-api-worker.workers.dev` to the page address (or define `window.CA_API_BASE` in `site/admin/index.html` before `admin.js`).

### Redeploying the API Worker (optional)

The Worker is already deployed and its secret is set. If you need to deploy it again (for example after editing `worker/chess-arena-api.js` or moving to another Neon database):

1. Cloudflare dashboard → **Workers & Pages** → `chess-arena-api` → **Edit code** (or create a new Worker), paste `worker/chess-arena-api.js`, deploy.
2. Worker → **Settings** → **Variables and Secrets** → add secret `NEON_DATABASE_URL` with the Neon pooled connection string.
3. Open `https://<your-worker>/health` — it should return `{"ok":true,"service":"chess-arena-api","database":"ok",...}`.

## Files

### Add-on source files (in this repo)

| File | Purpose |
| --- | --- |
| `site/admin/index.html` | Admin panel page (`/admin/`) with the access gate, tabs and Admins tab. |
| `site/admin/admin.css` | Panel styles built on the site's `style.css` variables and components. |
| `site/admin/admin.js` | Panel logic: gate, tabs, bans, roles, notice, Admins tab, download/import/publish state. |
| `site/admin-addon.js` | Site-side add-on loaded by `index.html`: badges, notice, ban modal, admin check + Admin tab, refresh. |
| `site/groups.js` | Site-side groups add-on loaded by `index.html`: Groups tab, group list, create/join/leave/delete, game-end result hook, toast. |
| `site/moderation.js` | Starter (empty) published data file. |
| `worker/chess-arena-api.js` | Cloudflare Worker API for admin emails and groups (Neon SQL over HTTP). |
| `scripts/patch-live.mjs` | Applies the small additive hooks to fresh copies of the live `index.html` and `script.js`. Idempotent. |
| `scripts/build.mjs` | Validates `site/` and builds `chess-arena-admin-worker.zip` (byte-for-byte reproducible). |
| `.github/workflows/build-release.yml` | Fetches the live site files, patches them, builds the zip, commits it, and updates the release. |

### Hooks added to the live files

`index.html` — two added lines after `script.js`:

```html
<script src="admin-addon.js"></script>
<script src="groups.js"></script>
```

`script.js` — five additive changes, nothing removed:

1. `mergeBadgeGrants(a, b)` and `syncBadgeGrants()` helpers next to the grants state. Grants from the legacy `badges.js` and from `moderation.js` are kept separate and merged into `grants`, so role removals published in `moderation.js` also apply to open pages.
2. In the auth submit handler, an awaited `window.ChessArenaBeforeLogin(...)` hook runs before an account is created or logged in. If it returns a message, the login/signup is denied with that message (bans).
3. In `finish()`, after an online game is saved for a logged-in player, `window.ChessArenaOnGameEnd({ result, playerId, name, mode })` is called (groups scoring). Any error is ignored so the game is not affected. Bot games and pass-and-play games do not call the hook.
4. A `window.ChessArena` bridge at the end of the file: `state()`, `setGrants(next)` and `refresh()` for the add-ons, plus `ensureId` (the site's player ID helper) for `groups.js`.

`offline1v1.js` — one additive change: in `finishGame()`, `window.ChessArenaOnGameEnd(...)` is called with the result for the signed-in account, so Offline 1v1 games also change the group score.

All other live files (`style.css`, `bot.js`) are included unchanged in the zip.

### Zip layout (11 files, at the top level)

```
index.html
style.css
bot.js
offline1v1.js
script.js
admin-addon.js
groups.js
moderation.js
admin/index.html
admin/admin.css
admin/admin.js
```

## Build it yourself

Requirements: Node.js 18+ (no dependencies).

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

- **Site accounts are local, and the admin check is not strong security.** Chess Arena accounts live in each browser's `localStorage` — there is no server-side account system or password check on the API. The admin gate checks the email saved on the current browser profile against the Neon list, and the API trusts the `actorEmail` / `playerId` values sent by the browser. Any signed-in account can save any email on the gate, so someone who knows an admin email can claim access in their own browser; anyone who calls the API directly can act as an admin too. This is good enough to keep the panel out of normal users' way; real protection needs real accounts and server-side sessions.
- **Group results are reported by the browser.** A player with developer tools can send any result to `/api/groups/result`. Only online games and Offline 1v1 games are reported; bot games and pass-and-play games are not. Wins and losses only count while the player is in the group; leaving removes their record from the group score.
- **The admin list was cleared after testing.** Set up the first admin right after uploading the zip (see [First admin](#first-admin)), or insert the emails in Neon.
- **Moderation data is still per-browser and static.** Bans, roles and the notice are kept in the panel's `localStorage` and published by downloading and uploading `moderation.js` with the zip. Only the admin list and groups are live in Neon.
- **Client-side bans can be bypassed.** A determined banned player can clear `localStorage`, use a private window or another browser, or block `moderation.js`. Bans stop normal use and casual evasion.
- **No player directory.** A static site has no list of all players. To ban someone you need their username, player ID (shown in the game player strip and in Friends) or email address; the Bans tab's profile picker only lists profiles saved in your own browser.
- **`moderation.js` is public.** It never contains email addresses (only hashes), but banned usernames/player IDs, ban reasons and the notice text are visible to anyone who opens the file.
- **Changing the admin list.** The old `ADMINS` list in `script.js` and the old in-page admin view are still in the code but stay hidden; the **Admin** tab now appears only for admin accounts and opens `/admin/`. `ROLES` is still read from `script.js` at runtime. The list itself is the `admins` table in Neon (use the Admins tab or SQL).
- **Legacy `badges.js`.** The site's old `badges.js` loader returns 404 on the live site; it is left untouched. Roles tab has a "Download badges.js only (legacy)" link if you still want the old single-file badges format.
