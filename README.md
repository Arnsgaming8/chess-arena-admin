# Chess Arena — Admin Panel + Groups Add-on

Add-ons for the **Chess Arena** Cloudflare Worker site
(<https://chessarena.adipatel03.workers.dev/>):

- **Accounts in Neon.** Every account created on the site is stored in Neon Postgres through the API Worker. Sign-up creates the account there, login checks the password there, and profile data (ratings, records, games, player ID, friends) syncs to the account after it changes. An account works on any device.
- **Fixed admin accounts.** Only two accounts can have admin abilities, for these emails: `adiamitpatel@gmail.com` and `princepateljayambe13@gmail.com`. They are stored in the `admins` table in Neon. An account gets the **Admin** tab on the site and can open **`/admin/`** only when its account email is one of those two. Nobody can add or remove admins: the Admins tab, the "Save email" box and the first-admin setup are removed, and the API refuses every admin add/remove/list request.
- **Admin panel at `/admin/`** — ban/unban players, grant role badges, publish a site notice and see a local activity log.
- **Groups** — players create groups or join them with a 6-letter code. Each win by a member adds **+1** to the group score, each loss subtracts **1**, draws add 0.

Accounts, sessions, the admin list and groups are stored in a small API Worker (`chess-arena-api`) that talks to Neon. That API Worker is already deployed and updated for this version at:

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
3. Wait about a minute, then open <https://chessarena.adipatel03.workers.dev/>. The new **Groups** tab is visible to everyone. The **Admin** tab appears only for the two admin accounts.
4. Create the two admin accounts right away (see [Admin accounts](#admin-accounts-fixed)):
   - Sign up on the site with a username, a password, and the email `adiamitpatel@gmail.com`.
   - Sign up again with another username and password, and the email `princepateljayambe13@gmail.com`.
   - Use the exact email at signup. The email is saved on the account and cannot be changed later.

> **Note:** Uploading static files replaces the full asset set of the Worker. This zip contains every file the live site has right now, unchanged except for small additive hooks, plus the accounts, admin and groups files. Do not upload it over later edits that exist only in the dashboard.

> **Important:** Make the two admin accounts soon after you upload the zip. Chess Arena does not send verification emails, so whoever first signs up with one of those emails gets that admin account. The emails are unique in the database: a second account cannot use the same email.

The API Worker is already live and updated for Neon accounts and fixed admins, so the zip works right after upload. You only need to redeploy the API Worker if you change `worker/chess-arena-api.js` or point it at another Neon database (see [API Worker and database](#api-worker-and-database)).

## Admin accounts (fixed)

- Admin emails live in the `admins` table in Neon (lower-case). The table holds exactly these two emails:
  - `adiamitpatel@gmail.com`
  - `princepateljayambe13@gmail.com`
- Chess Arena logins use a **username and password**. The account **email** is chosen once at signup. Admin access is checked against the email stored on the Neon account, not against anything saved in the browser.
- The **Admin** tab shows on the site and **`/admin/`** opens only when the logged-in Neon account has one of those two emails.
- The **Admins** tab is removed from the panel. The **Save email** box and the **Set up the first admin** form are removed from the `/admin/` gate too. The gate has no email field.
- The API has no route to add, remove, list or change admins. `GET /api/admins`, `POST /api/admins/add` and `POST /api/admins/remove` all return `403`: "Admin accounts are fixed. Admin emails cannot be viewed, added, removed or changed."
- Changing admin emails requires direct access to the Neon database (SQL editor). Run:
  ```sql
  delete from admins where email not in ('adiamitpatel@gmail.com', 'princepateljayambe13@gmail.com');
  insert into admins (email, added_by) values
    ('adiamitpatel@gmail.com', 'site-owner'),
    ('princepateljayambe13@gmail.com', 'site-owner')
  on conflict (email) do nothing;
  ```
- If an admin account is created without an email, or with a different email, it is not an admin. Create another account with the admin email, or change the email stored for that account in Neon by hand.

### How the gate works

- `site/admin-addon.js` sends the logged-in account's session token to `GET /api/admin/check` (`Authorization: Bearer <token>`). The Worker finds the account in Neon and answers `{ admin, signedIn, email, name }`. If `admin` is true, the **Admin** tab is shown and opens `/admin/`; otherwise the tab stays hidden and the link goes nowhere.
- `/admin/` asks the same API before showing anything:
  - not logged in → "Admin access" (log in on the site first),
  - not an admin → "Not an admin account" with the account's email,
  - session expired → "Admin access" (log in again),
  - admin → panel opens,
  - API unreachable → an offline message with **Check again**.
- Editing the email in the browser's `localStorage` does not give admin access. The Worker only uses the email stored on the account in Neon.

## Accounts in Neon

- **Sign-up** (`POST /api/accounts/signup` with `{ name, email?, password }`) creates a row in `accounts`. Usernames are 3–18 letters, numbers, `_` or `-`; passwords are at least 6 characters. Email is optional and must be unique when given.
- **Passwords** are stored as salted PBKDF2-HMAC-SHA256 hashes (25,000 rounds). The plain password is never stored.
- **Login** (`POST /api/accounts/login`) checks the password on the server and starts a 30-day session. The session token is random; only its SHA-256 hash is stored in `account_sessions`. The browser keeps the token in `localStorage` under `ca_account_session`.
- **Profile sync** — ratings, wins/losses/draws, completed bots, recent games, friends, the player ID and its signing keys are saved to the account's `profile` JSON in Neon about a second after they change. Logging in on another device restores them. The account name and email can only be changed in the database, not by sync.
- **Logout** clears the browser session and deletes the session row in Neon.
- **Browser-only accounts from the old site** — on the new site a logged-in account without a Neon session is logged out. The old profile stays in the browser; if you log in with the same username and password, the site creates the Neon account with the same details and stats (email included) and logs you in. If the username is already taken in Neon, use the right password or sign up with a new username.
- The account panel and Friends tab work as before. Ratings and player IDs now follow the account instead of staying only in one browser.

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
- **Activity** — local action log (last 200 entries, this browser only).

There is no Admins tab: admin accounts are fixed (see above).

### Publishing moderation data

Bans, roles and the notice are still **static**: they live in `moderation.js`, not in the database. The panel does not publish them by itself:

1. Click **Download moderation.js** (Overview, the green banner, or the hero button).
2. Put the downloaded `moderation.js` next to `index.html` in the site zip, replacing the old `moderation.js`.
3. Upload the zip to the Worker again (Deployments → Upload static files → Deploy).

The site loads `moderation.js` on every page load and refreshes it every 60 seconds, so bans, badges and notices apply on the next load and reach open tabs within a minute. **Import file** and **Reload live file** on the Overview tab help you move or reset the draft. Accounts, sessions, admin checks and groups talk to the database.

## API Worker and database

- **Worker URL:** `https://chess-arena-api.arnavjug-04f.workers.dev` (also `/health`, which checks the database connection).
- **Source:** [`worker/chess-arena-api.js`](worker/chess-arena-api.js) — plain JavaScript, no npm dependencies. It uses Neon's SQL over HTTP endpoint with `fetch`.
- **Secret:** `NEON_DATABASE_URL` — the Neon pooled connection string (`postgresql://...?sslmode=require`). Set it as a Worker secret in the Cloudflare dashboard (Worker → Settings → Variables and Secrets).
- **Database:** Neon Postgres project `chess-arena`. Tables:

```sql
create table if not exists admins (
  email text primary key,
  added_by text not null default 'site-owner',
  created_at timestamptz not null default now()
);
-- The two fixed admin emails:
insert into admins (email, added_by) values
  ('adiamitpatel@gmail.com', 'site-owner'),
  ('princepateljayambe13@gmail.com', 'site-owner')
on conflict (email) do nothing;

create table if not exists accounts (
  key text primary key,                 -- lower-case username
  name text not null,                   -- username as typed at signup
  email text not null default '',       -- account email (lower-case, set at signup)
  password_hash text not null,          -- pbkdf2$25000$salt$hash
  profile jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists accounts_email_lower_idx on accounts (lower(email)) where email <> '';

create table if not exists account_sessions (
  token_hash text primary key,
  account_key text not null references accounts(key) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists account_sessions_account_idx on account_sessions (account_key);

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

Admin emails are lower-case and fixed. Groups are stored by the site's 16-character hex player ID.

### API routes

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Service and database status. |
| POST | `/api/accounts/signup` | `{ name, email?, password, profile? }` — create the account in Neon and start a session. Returns `{ token, profile, account }`. `profile` is optional and used to carry over an old browser account's stats. |
| POST | `/api/accounts/login` | `{ name, password }` — check the password and start a session. Returns `{ token, profile, account }`. |
| POST | `/api/accounts/logout` | `Authorization: Bearer <token>` — delete the session. |
| GET | `/api/accounts/me` | `Authorization: Bearer <token>` — `{ account, profile }` for the signed-in account. |
| POST | `/api/accounts/sync` | `Authorization: Bearer <token>`, `{ profile }` — clean and save the profile data on the account. The account name and email are never changed by sync. |
| GET | `/api/admin/check` | `Authorization: Bearer <token>` — `{ admin, signedIn, email, name }`. `admin` is true only when the account's email is one of the fixed admin emails. Without a valid session it returns `{ admin: false, signedIn: false }`. |
| any | `/api/admins`, `/api/admins/*` | Always `403`. Admin accounts are fixed; there is no add, remove or list route. |
| GET | `/api/groups?player=` | Groups ranked by score; `player` adds `mine`, `isOwner` and the join `code` for groups that player is in. |
| POST | `/api/groups/create` | `{ name, playerId, playerName }` — create a group and join it. |
| POST | `/api/groups/join` | `{ code, playerId, playerName }` — join by code. |
| POST | `/api/groups/leave` | `{ groupId, playerId }` — leave; transfers ownership or deletes an empty group. |
| POST | `/api/groups/delete` | `{ groupId, playerId }` — owner deletes the group. |
| POST | `/api/groups/result` | `{ playerId, name, result }` — `win`, `loss` or `draw`; updates every group the player is in and returns the updated group scores. |

CORS is open (`*`) and allows the `Authorization` header, so the static site can call the API from any domain or the workers.dev site.

### Changing the API URL

The default URL is stored as `DEFAULT_API` in `site/accounts.js`, `site/admin-addon.js`, `site/groups.js` and `site/admin/admin.js`. To point the site at another Worker without editing those files, define `window.CA_API_BASE` before those scripts load, e.g. in `index.html`:

```html
<script>window.CA_API_BASE = "https://your-api-worker.workers.dev";</script>
```

On `/admin/`, add `?api=https://your-api-worker.workers.dev` to the page address (or define `window.CA_API_BASE` in `site/admin/index.html` before `admin.js`).

### Redeploying the API Worker (optional)

The Worker is already deployed (with Neon accounts and fixed admins) and its secret is set. If you need to deploy it again (for example after editing `worker/chess-arena-api.js` or moving to another Neon database):

1. Cloudflare dashboard → **Workers & Pages** → `chess-arena-api` → **Edit code** (or create a new Worker), paste `worker/chess-arena-api.js`, deploy.
2. Worker → **Settings** → **Variables and Secrets** → add secret `NEON_DATABASE_URL` with the Neon pooled connection string.
3. Open `https://<your-worker>/health` — it should return `{"ok":true,"service":"chess-arena-api","database":"ok",...}`.

## Files

### Add-on source files (in this repo)

| File | Purpose |
| --- | --- |
| `site/accounts.js` | Site-side accounts: signup/login against Neon, session token, profile sync, migration of old browser accounts, boot check. |
| `site/admin/index.html` | Admin panel page (`/admin/`) with the access gate and tabs. |
| `site/admin/admin.css` | Panel styles built on the site's `style.css` variables and components. |
| `site/admin/admin.js` | Panel logic: token-based gate, tabs, bans, roles, notice, download/import/publish state. |
| `site/admin-addon.js` | Site-side add-on loaded by `index.html`: badges, notice, ban modal, admin check + Admin tab, refresh. |
| `site/groups.js` | Site-side groups add-on loaded by `index.html`: Groups tab, group list, create/join/leave/delete, game-end result hook, toast. |
| `site/moderation.js` | Starter (empty) published data file. |
| `worker/chess-arena-api.js` | Cloudflare Worker API for accounts, sessions, fixed admin emails and groups (Neon SQL over HTTP). |
| `scripts/patch-live.mjs` | Applies the small hooks to fresh copies of the live `index.html`, `script.js` and `offline1v1.js`. Idempotent on a patched copy. |
| `scripts/build.mjs` | Validates `site/` and the worker source, and builds `chess-arena-admin-worker.zip` (byte-for-byte reproducible). |
| `.github/workflows/build-release.yml` | Fetches the live site files, patches them, builds the zip, commits it, and updates the release. |

### Hooks added to the live files

`index.html` — script tags and two short copy changes:

```html
<script src="script.js"></script>
<script src="accounts.js"></script>
<script src="admin-addon.js"></script>
<script src="groups.js"></script>
```

- The signup note now says the account saves ratings and lets you play with friends.
- The ratings note says ratings are saved to your Chess Arena account.

`script.js` — changes for accounts and the add-ons:

1. `save()` also calls `window.ChessArenaOnProfileSave()` so `accounts.js` syncs the profile to Neon.
2. In the auth submit handler, the old browser-only signup/login block is replaced by a call to `window.ChessArenaAccounts.authenticate(...)`. The account is created or checked in Neon and the returned profile is saved locally. The ban hook (`window.ChessArenaBeforeLogin`) runs after a successful server login; a banned account is logged out at once.
3. The logout button also calls `window.ChessArenaAccounts.logout()` to clear the Neon session.
4. `mergeBadgeGrants(a, b)` and `syncBadgeGrants()` keep badges from `badges.js` and `moderation.js` separate and merged into `grants` (moderation removals apply).
5. In `finish()`, after an online game is saved for a logged-in player, `window.ChessArenaOnGameEnd({ result, playerId, name, mode })` is called (groups scoring). Bot games and pass-and-play games do not call the hook.
6. The old in-page admin flag is forced to `false`, so the old admin view stays hidden; the Admin tab is controlled by `admin-addon.js` using the Neon account check.
7. A `window.ChessArena` bridge at the end of the file: `state()`, `setGrants(next)`, `refresh()`, `signOut()` and `ensureId`.

`offline1v1.js` — one additive change: in `finishGame()`, `window.ChessArenaOnGameEnd(...)` is called with the result for the signed-in account, so Offline 1v1 games also change the group score.

All other live files (`style.css`, `bot.js`) are included unchanged in the zip.

### Zip layout (12 files, at the top level)

```
index.html
style.css
bot.js
offline1v1.js
script.js
accounts.js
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

(That is exactly what the GitHub Actions workflow does. `site/accounts.js`, `site/admin-addon.js`, `site/groups.js` and `site/admin/*` come from this repo.)

## Notes and limitations

- **No email verification.** The account email is whatever was typed at signup, and only one account can use an email. Admin access depends on that email. Create the two admin accounts right after uploading the zip; anyone who signs up with an admin email first gets that admin account. There is no password reset or email change flow.
- **Admin accounts are fixed.** The API refuses add/remove/list requests and the panel has no admin management controls. Changing the list requires direct access to the Neon database. The old in-page admin view in `script.js` stays hidden and its old email-hash list (`ADMINS`) is no longer used for access.
- **Sessions live in the browser.** The 30-day session token is kept in `localStorage`. Anyone who can use that browser profile (or reads its storage) is signed in as that account. Logging out deletes the session in Neon.
- **Account profile data is sent by the browser.** Stats are cleaned on the server, but a player with developer tools can sync made-up ratings or records for their own account. Group results are also reported by the browser: a player can send any result to `/api/groups/result`. Only online games and Offline 1v1 games are reported by the site; bot games and pass-and-play games are not.
- **Moderation data is still per-browser and static.** Bans, roles and the notice are kept in the panel's `localStorage` and published by downloading and uploading `moderation.js` with the zip. Accounts, sessions, admin checks and groups are live in Neon.
- **Client-side bans can be bypassed.** Bans are checked in the browser from `moderation.js`. A determined banned player can clear `localStorage`, use a private window or another browser, or block the file. Bans stop normal use and casual evasion.
- **No player directory in the panel.** Accounts are in Neon, but the panel does not list accounts; the Bans tab's profile picker only lists profiles saved in the current browser. To ban someone you need their username, player ID (shown in the game player strip and in Friends) or email address.
- **`moderation.js` is public.** It never contains email addresses (only hashes), but banned usernames/player IDs, ban reasons and the notice text are visible to anyone who opens the file.
- **Legacy `badges.js`.** The site's old `badges.js` loader returns 404 on the live site; it is left untouched. The Roles tab has a "Download badges.js only (legacy)" link if you still want the old single-file badges format.
