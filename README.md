# This is Grade

Cloudflare Pages + Pages Functions version of the WebTESS grade dashboard.

## What It Does

- Runs the dashboard as a static Cloudflare Pages site.
- Uses `/api/scrape` as a Pages Function to log in to WebTESS temporarily.
- Returns course grades and assignment-level details to the browser.
- Shows WebTESS's Recent activity report in its own popup after connecting, with a toolbar button to reopen it. Refreshes update the report without reopening it; activity failures do not block grades.
- Does not store WebTESS passwords unless the user explicitly enables the five-person realtime notification beta.
- Does not include any personal grades or debug files.
- Saves optional grade history only as browser-encrypted ciphertext.
- Can run an invitation-only realtime beta that encrypts WebTESS credentials, checks for grade changes in the background, and delivers changes through Web Push after the page is closed.

## Deploy With Cloudflare Dashboard

1. Push this folder to GitHub.
2. In Cloudflare Dashboard, open **Workers & Pages**.
3. Create a **Pages** project and connect the GitHub repo.
4. Use these settings:

```text
Framework preset: None
Build command: (leave blank)
Build output directory: public
Root directory: /
```

5. Deploy.

Cloudflare will detect the `functions/` folder and publish `/api/scrape` as a Pages Function.

## Encrypted History Setup

Create a Cloudflare D1 database and bind it to the Pages project as `DB`.

Run the migration in `migrations/0001_encrypted_grade_snapshots.sql`.

Add a Pages secret named `SESSION_SECRET` with a long random value. This is only used to sign the login session cookie after a successful WebTESS scrape.

### Pagination, Isolation, and Retention Policy

- **Cross-tab account isolation**: `/api/scrape` returns an `X-History-Account` header derived from the active session. Every `GET`, `POST`, and `DELETE /api/history` request must include that matching header; if another tab switched accounts, the server rejects the request with HTTP `409` (`account_mismatch`) rather than reading, writing, or deleting the wrong account's data.
- **Cursor-based pagination**: `GET /api/history` uses keyset pagination with `limit` (1–200, default 60) and optional `cursor`, returning `{ snapshots, hasMore, nextCursor }`. The dashboard loads the latest 120 snapshots for chart rendering; **导出加密备份** follows `nextCursor` across all pages so backups include every snapshot.
- **Retention policy**: By default, encrypted snapshots are retained indefinitely until deleted by the user via **删除所有历史**. Operators may optionally set `HISTORY_RETENTION_MAX_SNAPSHOTS` (per-user max snapshot count) and/or `HISTORY_RETENTION_DAYS` (per-user max age in days) in Pages environment variables; pruning runs per user when new snapshots are saved.

## Local Dev

Install Node.js, then:

```bash
npm install
npm run dev
```

Open the local URL printed by Wrangler.

The app uses Tailwind CSS as a build step. Edit `src/styles.css`; `npm run dev`
builds `public/styles.css` before starting Wrangler. During style-heavy work, run
`npm run dev:css` in a second terminal to watch CSS changes.

## Background Push Setup

The notification beta is controlled centrally by `REALTIME_NOTIFICATIONS_DEFAULT` in
`functions/_lib/realtime.js` (currently `false`) and can be overridden with the
`REALTIME_NOTIFICATIONS_ENABLED` environment variable (`"true"` / `"false"`).
The frontend reads `featureEnabled` from `GET /api/realtime`, so there is no separate
frontend flag file to keep in sync. While the beta is paused, devices that previously
saved notification state still see an independent cleanup button in Settings to delete
stored credentials and push subscriptions via `DELETE /api/realtime`.

To re-enable the beta, set `REALTIME_NOTIFICATIONS_DEFAULT = true` in
`functions/_lib/realtime.js` (or set `REALTIME_NOTIFICATIONS_ENABLED=true` in Pages
and `wrangler.push.toml`) and restore the `* * * * *` Cron Trigger in
`wrangler.push.toml` before deploying.

The Pages project owns `/api/push`, `/api/realtime`, and the invitation-only UI.
The push endpoint is transport for realtime grade changes only; there is no
separate daily reminder feature. A Worker in `workers/push-scheduler.js` wakes
every minute and assigns each of the five beta slots a different minute, so each
enrolled account is checked once every five minutes.

1. Generate one VAPID key pair:

```bash
npm run push:keys
```

2. Apply the D1 migrations locally or remotely:

```bash
npx wrangler d1 migrations apply this-is-grade-history --local
npx wrangler d1 migrations apply this-is-grade-history --remote
```

3. Add the generated public key to the Pages project as `VAPID_PUBLIC_KEY`.
4. Add `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` to the
   `this-is-grade-push` Worker. `VAPID_SUBJECT` must be a contact URI such as
   `mailto:admin@example.com`.
5. Generate a long random `WEBTESS_CREDENTIALS_KEY` and add the identical value
   as a secret to both the Pages project and `this-is-grade-push` Worker.
6. Add a Pages secret named `BETA_INVITE_CODES` containing exactly five
   comma-separated invitation codes. Keep this value out of Git and client-side
   JavaScript.
7. Deploy both parts:

```bash
npm run deploy
npm run push:deploy
```

For local development, put the Pages public key in `.dev.vars`. Put all three
Worker values in the separate untracked `.dev.vars.push` file. The Pages file
also needs `BETA_INVITE_CODES` and `WEBTESS_CREDENTIALS_KEY`; the Worker file
needs the same `WEBTESS_CREDENTIALS_KEY`. Start the scheduler with
`npm run push:dev`. The scheduler test endpoint is disabled unless
`ALLOW_TEST_ENDPOINT=true` is explicitly configured.

## Realtime Notification Beta

The beta is disabled by default and capped at five invitation slots. Enabling it
requests browser notification permission automatically. After the user enters a
valid invitation code and confirms their WebTESS login, the server stores one
AES-GCM encrypted state containing the WebTESS email, password, reusable session
cookie, and latest grade snapshot. D1 never stores those fields as plaintext.

Each slot is checked every five minutes, every day from 06:00 until midnight in
the device's saved IANA time zone. The Worker reuses the WebTESS session cookie
and falls back to the encrypted password only after that session expires. A
detected course or assignment change is pushed immediately. Three consecutive
login or scrape failures pause the beta and notify the device. Disabling the
beta deletes both its browser push subscription and encrypted realtime state,
then releases its invitation slot.

## Privacy

By default, the app sends WebTESS credentials to the Pages Function and uses them
only for that request. When the user explicitly enables the invitation-only
realtime beta, the Pages Function encrypts those credentials before writing them
to D1. The encryption key is stored separately as a Cloudflare secret. Passwords,
session cookies, and decrypted grades must never be written to application logs.

History snapshots are encrypted in the browser with AES-GCM. The AES key is derived with PBKDF2 from the WebTESS email and password plus a random salt. D1 stores only `user_id`, `created_at`, `salt`, `iv`, `ciphertext`, and `schema_version`.

## Change Tracking and Refreshes

Browser history and background notifications share the comparison engine in
`public/grade-changes.js`. New history retains upstream assignment IDs; older
records without IDs use text matching that preserves repeated assignment names.
Rows without upstream IDs keep an empty ID rather than an unstable row number.
History chart points include assignment changes even when the course total is flat.

Refresh submissions run one at a time through history saving, so overlapping
requests cannot replace grades or switch the session during a history write.
Scrapes time out after 90 seconds; individual history requests after 15 seconds.
History derives each encryption key once per salt per refresh.

Run `npm test` for parser, change tracking, refresh coordination, prediction,
credential, and notification regression tests. These tests use synthetic data.

## Appearance and Getting Started

The new **sterile** appearance is the default for new visitors. Select it in
**外观与设置 → 主题**, or open `?theme=sterile`. It uses a new layout with a
horizontal account connection bar, a combined average beside course cards,
the full-width assignment spreadsheet immediately after the overview, its weight
breakdown below, and history and prediction together afterward. All grade fields,
formulas, history actions, explanations, exports,
notification settings, and competency progress remain available. Existing
browser theme choices are respected.

This is a native HTML/CSS implementation informed by card, button, input, tabs,
and empty-state patterns retrieved through the official
[shadcn MCP server](https://ui.shadcn.com/docs/mcp). It does not require React.

A three-step welcome guide appears on first use. Completing or skipping it stores
only `grade-onboarding-v1` in local storage. Replay it from settings with
**重新查看新手引导**. Trying the sterile theme in the guide is optional.

Realtime notification setup now displays the invitation field and unmet
requirements before enabling the checkbox. Local eligibility checks cover input
format, browser support, denied permission, and server configuration; the server
validates the invitation and WebTESS credentials when enabling. Progress and
failure messages remain visible, failed attempts clean up subscriptions, and
paused accounts can recover or remove their stored state. Opening settings never
requests permission or enables notifications automatically.
