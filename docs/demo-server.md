# Demo server

A real JellyGlance running on made-up fixture data: a small movie and TV library, six users, a
Seerr request queue, Wizarr invites, Tdarr, and six weeks of playback. It needs no Jellyfin, Seerr
or internet connection, and it is read-only. Use it for screenshots, the companion app's emulator
tests, or to try JellyGlance out.

Every title, person and number in it is invented (`apps/api/demo/fixtures.js`), and all artwork is
generated placeholder images.

## Start it

With Docker and Node:

```bash
npm run demo
```

This starts a throwaway Postgres container, a stand-in Jellyfin and Seerr, and JellyGlance on
<http://127.0.0.1:3456>. Stop it with Ctrl+C; the container is removed.

With Docker Compose only:

```bash
docker compose -f docker-compose.demo.yml up --build
```

Sign in with the test login in `apps/api/demo/demo-login.json`.

## Settings

| Variable | Default | |
| --- | --- | --- |
| `DEMO_PORT` | `3456` | JellyGlance's port |
| `DEMO_UPSTREAM_PORT` | `3457` | The stand-in Jellyfin and Seerr |
| `DEMO_PUBLIC_URL` | `http://127.0.0.1:3456` | The address clients use, for artwork links. From the Android emulator use `http://10.0.2.2:3456`. |
| `DEMO_WRITABLE` | unset | `1` allows changes |
| `POSTGRES_IP` and friends | Docker | Use an existing Postgres. `POSTGRES_DB` must contain `demo`: it is dropped and recreated on every start. |

## What read-only means

Changes answer `403` with `"code": "READ_ONLY_DEMO"`, including the routes that start tasks, syncs
and backups. Signing in, signing out of the current session and the POST routes that only read
(statistics and item lookups) still work. Live sessions on Home come from the playback history
(`JG_DEMO_SESSIONS`).

## How it works

`apps/api/demo/run.js` points JellyGlance at `apps/api/demo/fake-upstream.js` as if it were a real
Jellyfin (`JF_HOST`) and connects Seerr, Wizarr and Tdarr integrations to it. JellyGlance's own first
sync fills the library, then the playback history is seeded. Seerr's TMDB artwork is served by
JellyGlance itself (`JG_DEMO=1`, `JG_TMDB_IMAGE_BASE`), so it works offline and inside the web app's
image policy.

`test/demo-server.integration.test.js` boots the demo and checks every route the companion app
calls (`classes/companion-routes.js`). It runs with `JG_DEMO_TEST=1`:

```bash
JG_DEMO_TEST=1 npm test -w @jellyglance/api
```
