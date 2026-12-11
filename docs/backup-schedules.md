# Backup schedules

Backups > Schedules lists every automatic backup. Each schedule has its own:

- **Name** (shown in the list, on the backups it makes, and in notifications)
- **Enabled** switch
- **Frequency**: daily, weekly or a custom cron expression, with a time (the server's clock)
- **Type**: Portable JSON, Database or Full
- **Copy to**: this server (always) plus any of your remote locations
- **Retention**: keep the newest N backups and/or backups younger than N days, counted for that schedule only

For example: a daily Full backup copied to the NAS, and a weekly JSON backup copied to FTP, each keeping a different number of files.

## Retention

- A schedule with its own retention (either number above 0) looks after the backups it made. Nothing else deletes them.
- Everything else (manual backups, schedules with both numbers at 0, backups of a deleted schedule) follows the per-type rules under Retention on the same tab.
- The newest backup of a schedule, and the newest of each type, is never deleted by retention.
- Per-location retention (Locations tab) still applies to each remote location.

## Running

- Only one backup runs at a time. If a schedule is due while another backup is running, it waits and starts when that one has finished (the wait is written to the server log, once per slot). When several are due together, the one whose slot is oldest goes first.
- A schedule never repeats a slot, even after a restart, and two scheduled backups never start within 15 seconds of each other. Manual backups keep their own 15 second duplicate guard.
- Where the server is told not to run automation (`JG_DISABLE_SERVER_AUTOMATION=1`), schedules are listed and previewed but never start.

## Notifications

Success and failure notifications are one choice for all schedules (Notifications tab). The message names the schedule that ran, for example `Backup completed (Scheduled "Nightly full", Full backup (zip)) · 18 MB`.

## Where the backup came from

The Backups list shows a chip for the schedule that made each backup, or "Manual". Backups made before schedules were tracked show no chip.

## Upgrading

The previous single schedule becomes the first entry of the list the first time schedules are saved; until then it is read as that entry. Its time, type, destinations, moment it was switched on and notification choices carry over. The old `GET/POST /backup/schedule` endpoints keep working: they read and edit the first schedule and also carry the notification toggles.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/backup/schedules` (or `/backup/schedule`) | All schedules, next and last run, upcoming runs across schedules, notification choice |
| POST | `/backup/schedules` | Add a schedule |
| PUT | `/backup/schedules/:id` | Change a schedule (send only the fields to change) |
| DELETE | `/backup/schedules/:id` | Remove a schedule (its backups stay) |
| POST | `/backup/notifications` | `{ notifyOnSuccess, notifyOnFailure }` |
| POST | `/backup/schedule` | Older call: edits the first schedule |
| POST | `/backup/schedule/test-notification` | Sample notification |
| POST | `/backup/schedule/check` | Dry run: what would start now |
