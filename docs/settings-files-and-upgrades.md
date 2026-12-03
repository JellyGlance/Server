# Settings files, upgrade safety copies and restore tests

## Settings files (.jgsettings)

A settings file holds a server's configuration in one passphrase-protected file, to move to a new server or to recover after `JWT_SECRET` (or `INTEGRATION_SECRET_KEY`) changed.

**What is in it**

- App settings: Integrations, backup schedules and locations, notifications, newsletter, status page, roles, local accounts, request preferences and the rest of Settings.
- The Jellyfin address and API key, the JellyGlance API keys and the login requirement.
- Configuration tables: webhooks, cleanup rules and exclusions, collection builders, newsletter templates, campaigns and subscribers.

**What is not**: history and state that belong to one install (audit log, integration health history, sync caches, alert logs, webhook delivery history, backup records), library and playback data (use a JSON, Database or Full backup for those), and the local admin login.

**Saved keys** are decrypted into the file and encrypted again with the receiving server's key when it is restored, so the file works whatever `JWT_SECRET` the new server has. Keys the saving server could not read itself are marked and need entering again. The whole file is encrypted with the passphrase (scrypt, AES-256-GCM). JellyGlance never stores the passphrase, and it cannot be recovered.

**Making one**

- Backups > Create backup > Settings, with a passphrase of at least 8 characters.
- Automatically: set `JG_SETTINGS_PASSPHRASE` on the server. Every Full backup (manual or scheduled) then also writes a settings file next to it.

Settings files are listed with the other backups, follow their own retention (newest 5 by default), can be downloaded, uploaded and copied to remote locations like any backup.

**Restoring**

- Backups: the row's menu > Restore. Enter the passphrase to see what the file holds, choose whether to also use its Jellyfin connection, then restore. Settings in the file replace the same settings on this server; its configuration tables replace this server's. History, backups and your sign-in are not changed.
- First-run setup: "Moving from another install?" > "Or restore just your settings", before creating the admin account. With the Jellyfin connection in the file, setup continues straight to admin access.

| Method | Path | Body |
| --- | --- | --- |
| POST | `/backup/settings/create` | `{ passphrase }` |
| POST | `/backup/settings/inspect` | `{ filename, passphrase }` |
| POST | `/backup/settings/restore` | `{ filename, passphrase, includeJellyfin }` |
| POST | `/backup/first-run/settings` | multipart: `file`, `passphrase` (only before setup is complete) |

The passphrase always goes in the request body, never in a URL.

## Safety copy before an upgrade

When the server starts on a version it has not run before, it saves a database copy (`pre-upgrade_<date>.dump`) before the migrations run. It is listed under Safety copies as "Before upgrade" and kept apart from retention (the newest two are kept). A brand new, empty database is not copied. A failed copy is logged and shown on the Backups page; it never stops the server from starting. `JG_UPGRADE_BACKUP=0` turns it off.

The last started version is kept in `last-started-version.json` in the config folder, not in the database.

**Rolling back**: Backups shows "Roll back to <version>" next to the upgrade notice while that copy exists. It restores the copy as it is (without this version's migrations; a safety copy of the current database is taken first), after which you switch the image or install back to the previous version and restart. Starting the newer version again later is a fresh upgrade, with a new safety copy. `POST /backup/rollback` with `{ "confirm": "ROLLBACK" }`.

## Restore tests

Once a week the server restores the newest Database or Full backup into a throwaway database, checks the tables and the settings row came back, and drops it again. The live database is not touched. The result shows on the Backups page (with "Test restore now") and on the Health page. It does not run where `JG_DISABLE_SERVER_AUTOMATION=1`. The database user needs permission to create databases (`CREATEDB`); without it the result says so.

`GET /backup/verify` (last result), `POST /backup/verify` (run now).

## Environment

| Variable | Effect |
| --- | --- |
| `JG_SETTINGS_PASSPHRASE` | Full backups also write a settings file encrypted with this passphrase |
| `JG_UPGRADE_BACKUP=0` | No database safety copy when a new version starts |
| `JG_DISABLE_SERVER_AUTOMATION=1` | No automatic task runs, scheduled backups or restore tests (previews and tests) |
