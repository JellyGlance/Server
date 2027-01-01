# Changelog

Releases are generated automatically from Conventional Commits.

## 1.4.6

### Security
- Patched `ws` (8.23.4, two high-severity advisories), `minimatch` (11.0.25), `@isaacs/nonrecursive-glob-match` (1.1.15) and `brace-expansion@5` (5.1.6).
- Restoring a Database or Full backup from the setup page needs a one-time setup code, printed in the server log while setup is open or set with `JG_SETUP_RESTORE_CODE`. A dump's SQL runs as the database user, so it must not be available to anyone who can reach the setup page.
- First-run, Jellystat and Tautulli uploads use owner-only folders in the config directory instead of the shared temp directory. The first-run upload path is rebuilt with `safeJoin` (CodeQL path injection).
- Full backups uploaded during setup are capped at 8 GiB unpacked, so a small zip cannot force unbounded decompression.
- Saved-key recovery (`/backup/secrets/status`, `/backup/secrets/unlock`) is Owner/Admin only.

### Setup and restores
- The setup page restores Database (`.dump`) and Full (`.zip`) backups as well as JSON.
- JSON restores during setup read and check the file before clearing anything; they used to clear the tables and then fail.
- One restore at a time, whatever its kind; setup is rechecked after an upload is validated.
- The integrations step keeps integrations restored earlier instead of saving blank templates over them.
- The history import step offers Jellystat, Tautulli, Jellyfin and Trakt. Trakt lists users from the media server before the first sync.
- The first sync step recaps the setup and shows a progress bar with each stage and its live detail (`GET /api/first-run/sync-status`), then opens the dashboard. The first-sync queue no longer skips a stage.
- The wizard remembers its step across reloads and sign-in (`?step=`), including OIDC.

### Backups and saved keys
- Saved keys restored from a server with a different `JWT_SECRET` can be unlocked once with the old secret; they are re-encrypted in a row-locked transaction. Backups still never store keys in plain text.
- The Backups page was rebuilt: status verdict, grouped notices, a real tab bar, panels for every tab and a clearer empty state.

### Imports and sync
- Playback Reporting plugin imports are no longer blocked by other history imports, and fetch plugin rows inside ranges an earlier import covered (#563, #565).
- Settings writers use targeted updates or a locked read-modify-write, so they no longer undo concurrent changes (#564, #566).

### Interface
- Home: repeated alerts are grouped with "Dismiss all", pop-ups take turns, library cards show a placeholder while artwork loads, empty stats say when the last play was, Watch tonight rows balance, row-ending widgets fill their row, and Disk runway explains missing free space.
- Activity and Timeline dates use a written month; episode titles read "Series: S1E2 - Name".
- Users: the permissions editor opens from a Permissions button.
- Overseerr is shown as Seerr/Overseerr.
- Mobile: Edit Home sits in the toolbar and Blobbo clears the tab bar.

### Docker and CI
- The image can run as a non-root user (#537).
- The Website widget check opens the Website PR itself and re-runs after it is merged.
- Security Bot auto-merge ignores workflows that fail to start unless they are required, and accepts workflow names with commas.

## 1.2.3

- Added Maintainerr as a supported 3rd party app integration with connection testing, status handling, summary fetching, and action endpoints.
- Added a dedicated Maintainerr page for viewing collections, scheduled cleanup items, upcoming actions, recent actions, storage, and service health.
- Added Maintainerr to home operations and home widgets with cleanup alerts, reclaimable-space visibility, and dashboard quick access.
- Added Maintainerr to navigation and routing for direct access from the main app shell.
- Renamed the Invites/Transcodes integrations area to `3rd party apps` to group Wizarr, Tdarr, and Maintainerr together more clearly.
- Improved integrations copy so Wizarr and Maintainerr errors now point users to the `3rd party apps` settings area.
- Added a test Maintainerr stack definition under `/srv/MAintaineer` for local integration testing on port `6246`.
