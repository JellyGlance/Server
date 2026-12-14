# Letterboxd

JellyGlance uses Letterboxd's public pages only. Letterboxd's API is invite-only, so nothing is ever posted to anyone's Letterboxd account.

## Linking a profile

Each person links their own public profile on **My Glance > Letterboxd** (username, `@username` or the profile link). Options:

- **Show reviews from people I follow**: their friends' diaries are read too (up to 50 people).
- **Request films on my Letterboxd watchlist**: only for people who may make requests.

Then:

- **My Glance** shows their diary (stars, likes, rewatches, reviews), their friends' latest reviews, a **Friends are watching** rail (films their friends logged in the last 30 days that are in the library and that they have not logged themselves) and what was requested from their watchlist.
- **Film pages** (Overview tab) show what they, the rest of the household and their friends logged and wrote about that film, with the household's average rating.
- **Home** has an optional *Letterboxd this week* widget (Edit Home) with what the household logged.

## Sync

| What | How often |
| --- | --- |
| Their diary (public RSS feed, the latest 50 entries) | every hour |
| Who they follow | every 24 hours |
| Their friends' diaries | every 6 hours |
| Their watchlist (when requests are on) | every 6 hours |

"Sync now" on My Glance runs all of it straight away. Background sync does not run where `JG_DISABLE_SERVER_AUTOMATION=1`. Films are matched to the library by title and year (a year either side), and by TMDB id where the feed has one.

## Watchlist requests

Films on the watchlist that are not in the library are looked up in Seerr and requested **for that person**, through the same path as the Requests page: their quota, routing rules, holds and auto-approval apply. Five films per run at most; each film is tried once (a film over the person's quota is tried again later). Seerr's own notifications say when a request is available.

## Export to Letterboxd

**Export my history for Letterboxd** on My Glance downloads the person's Jellyfin film history as a CSV in Letterboxd's import format (`Title, Year, WatchedDate, Rewatch`): one row per day a film was watched for at least half its length. Upload it at <https://letterboxd.com/import/>. Local JellyGlance accounts have no Jellyfin history to export.

## Storage and upgrades

Linked profiles are kept in settings (`LetterboxdAccounts`, included in settings files). Diary entries, follows and watchlist results are kept in `jg_letterboxd_*` tables that JellyGlance creates when first needed, not by a migration, so an older version still starts on the same database.

## API (signed-in person, My Glance permission)

| Method | Path | Purpose |
| --- | --- | --- |
| GET / PUT / DELETE | `/api/letterboxd/me` | The link: `{ username, friends, autoRequest }` |
| POST | `/api/letterboxd/me/sync` | Sync now |
| GET | `/api/letterboxd/me/diary`, `/api/letterboxd/me/friends` | Latest entries |
| GET | `/api/letterboxd/me/friends-watching?days=30&limit=24` | Library films friends logged lately, one per film with each friend's rating |
| GET | `/api/letterboxd/film?title=&year=&tmdbId=` | One film: you, household, friends |
| GET | `/api/letterboxd/household?days=7` | The household's recent entries |
| GET | `/api/letterboxd/me/export.csv` | Letterboxd import CSV |
