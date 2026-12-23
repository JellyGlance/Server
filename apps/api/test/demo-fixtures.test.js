// Demo server building blocks that need no database: fixtures, the stand-in Jellyfin/Seerr, the
// read-only guard and the placeholder artwork.
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildFixtures } = require("../demo/fixtures");
const { createFakeUpstream } = require("../demo/fake-upstream");
const { placeholderPng } = require("../demo/placeholder-image");
const { isAllowedInReadOnly } = require("../classes/demo-mode");

const NOW = Date.parse("2026-12-22T12:00:00Z");

test("fixtures are the same every run and hang together", () => {
  const a = buildFixtures(NOW);
  const b = buildFixtures(NOW);
  assert.deepEqual(a, b);
  const ids = new Set([...a.movies, ...a.series, ...a.seasons, ...a.episodes].map((item) => item.Id));
  assert.equal(ids.size, a.movies.length + a.series.length + a.seasons.length + a.episodes.length, "ids are unique");
  for (const episode of a.episodes) assert.ok(ids.has(episode.SeasonId) && ids.has(episode.SeriesId));
  for (const play of a.playback) {
    assert.ok(ids.has(play.NowPlayingItemId), "every play points at a library item");
    assert.ok(Date.parse(play.ActivityDateInserted) <= NOW, "no plays in the future");
  }
  assert.ok(a.requests.some((request) => request.status === 3), "a declined request is included");
});

test("the stand-in Jellyfin and Seerr answer from the fixtures", async () => {
  const fixtures = buildFixtures(NOW);
  const server = createFakeUpstream({ fixtures, apiKey: "k" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (path, key = "k") => fetch(base + path, { headers: { Authorization: `MediaBrowser Token="${key}"`, "X-Api-Key": key } });
  try {
    assert.equal((await get("/Users", "wrong")).status, 401);
    assert.equal((await (await get("/Users")).json()).length, fixtures.users.length);
    const folders = await (await get("/Library/MediaFolders")).json();
    assert.equal(folders.Items.length, fixtures.libraries.length);
    const shows = fixtures.libraries.find((library) => library.collectionType === "tvshows");
    const showItems = await (await get(`/Items?ParentId=${shows.id}&recursive=true&limit=1000`)).json();
    assert.equal(showItems.TotalRecordCount, fixtures.series.length + fixtures.seasons.length + fixtures.episodes.length);
    const poster = await get(`/Items/${fixtures.movies[0].Id}/Images/Primary`, "none");
    assert.equal(poster.headers.get("content-type"), "image/png");
    const requests = await (await get("/seerr/api/v1/request?take=100")).json();
    assert.equal(requests.results.length, fixtures.requests.length);
    const movie = await (await get(`/seerr/api/v1/movie/${fixtures.movies[0].ProviderIds.Tmdb}`)).json();
    assert.equal(movie.title, fixtures.movies[0].Name);
    assert.ok(movie.credits.cast.length > 0);
    const person = await (await get(`/seerr/api/v1/person/${fixtures.people[0].id}/combined_credits`)).json();
    assert.ok(Array.isArray(person.cast));
    assert.equal((await fetch(`${base}/seerr/api/v1/request`, { method: "POST", headers: { "X-Api-Key": "k" } })).status, 403);
    assert.equal((await (await fetch(`${base}/wizarr/api/invitations`)).json()).invitations.length, 3);
  } finally {
    server.close();
  }
});

test("read-only demo lets reads, sign-in and sign-out through and blocks changes", () => {
  assert.equal(isAllowedInReadOnly("GET", "/api/getconfig"), true);
  assert.equal(isAllowedInReadOnly("POST", "/auth/login"), true);
  assert.equal(isAllowedInReadOnly("POST", "/stats/getMostViewedByType"), true);
  assert.equal(isAllowedInReadOnly("POST", "/api/getItemDetails"), true);
  assert.equal(isAllowedInReadOnly("DELETE", "/api/login-sessions/current"), true);
  assert.equal(isAllowedInReadOnly("POST", "/api/startTask"), false);
  assert.equal(isAllowedInReadOnly("GET", "/api/startTask"), false);
  assert.equal(isAllowedInReadOnly("GET", "/sync/beginSync"), false);
  assert.equal(isAllowedInReadOnly("POST", "/stats/home/demoSessions"), false);
  assert.equal(isAllowedInReadOnly("DELETE", "/api/keys"), false);
  assert.equal(isAllowedInReadOnly("PUT", "/api/requests/rules"), false);
  assert.equal(isAllowedInReadOnly("POST", "/auth/createuser"), false);
});

test("placeholder artwork is a valid PNG and the same for the same item", () => {
  const png = placeholderPng("item-1");
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 240);
  assert.equal(png.readUInt32BE(20), 360);
  assert.ok(placeholderPng("item-1").equals(png));
  assert.ok(!placeholderPng("item-2").equals(png));
});
