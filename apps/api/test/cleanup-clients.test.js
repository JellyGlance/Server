const test = require("node:test");
const assert = require("node:assert/strict");
const { findArrMatch } = require("../classes/cleanup-clients");

const hd = { name: "Radarr HD" };
const uhd = { name: "Radarr 4K" };

// A fake Arr API: `byQuery` answers provider-ID queries, `library` answers the full list.
function fakeArr(data) {
  return async (app, _path, params) => (params ? data[app.name].byQuery || [] : data[app.name].library || []);
}

test("a provider-ID match on a later instance beats a title match on an earlier one", async () => {
  const arrGet = fakeArr({
    "Radarr HD": { byQuery: [], library: [{ id: 1, title: "Heat", year: 1995 }] },
    "Radarr 4K": { byQuery: [{ id: 9, title: "Heat", year: 1995 }], library: [] },
  });
  const hit = await findArrMatch([hd, uhd], "/api/v3/movie", { tmdbId: 949 }, { name: "Heat", year: 1995 }, {}, arrGet);
  assert.equal(hit.app, uhd);
  assert.equal(hit.row.id, 9);
});

test("an IMDb match is used before a title match", async () => {
  const arrGet = fakeArr({
    "Radarr HD": { library: [{ id: 1, title: "Heat", year: 1995, imdbId: "tt0000001" }] },
    "Radarr 4K": { library: [{ id: 9, title: "Heat", year: 1995, imdbId: "tt0113277" }] },
  });
  const hit = await findArrMatch([hd, uhd], "/api/v3/movie", null, { name: "Heat", year: 1995 }, { imdb: "tt0113277" }, arrGet);
  assert.equal(hit.row.id, 9);
});

test("a title that matches on more than one instance resolves to nothing", async () => {
  const arrGet = fakeArr({
    "Radarr HD": { library: [{ id: 1, title: "Heat" }] },
    "Radarr 4K": { library: [{ id: 9, title: "Heat" }] },
  });
  assert.equal(await findArrMatch([hd, uhd], "/api/v3/movie", null, { name: "Heat" }, {}, arrGet), null);
});

test("a single title match across all instances is used", async () => {
  const arrGet = fakeArr({
    "Radarr HD": { library: [{ id: 1, title: "Heat", year: 1995 }] },
    "Radarr 4K": { library: [{ id: 9, title: "Heat", year: 2024 }] },
  });
  const hit = await findArrMatch([hd, uhd], "/api/v3/movie", null, { name: "Heat", year: 1995 }, {}, arrGet);
  assert.equal(hit.app, hd);
  assert.equal(hit.row.id, 1);
});
