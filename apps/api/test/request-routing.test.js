const test = require("node:test");
const assert = require("node:assert/strict");
const routing = require("../classes/request-routing");

const routes = routing.normalizeRoutes([
  { id: "kids", name: "Kids animation", users: ["kid1"], genres: ["Animation"], action: "approve" },
  { id: "horror", name: "Hold horror", genres: ["horror"], action: "hold" },
  { id: "mum-tv", name: "Mum TV", users: ["mum"], mediaType: "tv", action: "approve" },
  { id: "off", name: "Disabled", enabled: false, action: "approve" },
]);

test("matches user and genre together, case-insensitively", () => {
  const r = routing.decide(routes, { userKey: "kid1", mediaType: "movie", genres: ["animation", "Family"] });
  assert.equal(r.action, "approve");
  assert.equal(r.route.id, "kids");
});

test("first matching rule wins", () => {
  const r = routing.decide(routes, { userKey: "kid1", mediaType: "movie", genres: ["Animation", "Horror"] });
  assert.equal(r.route.id, "kids");
});

test("genre-only rule holds for anyone", () => {
  assert.equal(routing.decide(routes, { userKey: "dad", mediaType: "movie", genres: ["Horror"] }).action, "hold");
});

test("media type limits a rule", () => {
  assert.equal(routing.decide(routes, { userKey: "mum", mediaType: "tv", genres: [] }).route.id, "mum-tv");
  assert.equal(routing.decide(routes, { userKey: "mum", mediaType: "movie", genres: [] }).action, null);
});

test("disabled rules and unmatched requests return no decision", () => {
  assert.equal(routing.decide(routes, { userKey: "stranger", mediaType: "movie", genres: ["Drama"] }).action, null);
});

test("missing genres never satisfy a genre rule", () => {
  assert.equal(routing.decide(routes, { userKey: "kid1", mediaType: "movie" }).action, null);
});

test("normalises bad input safely", () => {
  const [route] = routing.normalizeRoutes([{ id: "<x>", action: "delete", mediaType: "music", users: "a, b ,a", genres: null }]);
  assert.equal(route.id, "x");
  assert.equal(route.action, "hold");
  assert.equal(route.mediaType, "any");
  assert.deepEqual(route.users, ["a", "b"]);
  assert.deepEqual(route.genres, []);
  assert.deepEqual(routing.normalizeRoutes("nope"), []);
  assert.equal(routing.normalizeRoutes(Array.from({ length: 80 }, () => ({}))).length, routing.MAX_ROUTES);
});

test("duplicate ids are made unique", () => {
  const list = routing.normalizeRoutes([{ id: "a" }, { id: "a" }]);
  assert.notEqual(list[0].id, list[1].id);
});

test("route targets are cleaned and only apply to their own media type and Seerr", () => {
  assert.equal(routing.normalizeTarget({ mediaType: "any", serverId: 1 }), null);
  assert.equal(routing.normalizeTarget({ mediaType: "movie", serverId: "x" }), null);
  const target = routing.normalizeTarget({ mediaType: "movie", serverId: "2", serverName: "Radarr 4K", rootFolder: " /movies-4k ", sourceId: "Jellyseerr-0", is4k: true });
  assert.deepEqual(target, { mediaType: "movie", sourceId: "Jellyseerr-0", serverId: 2, serverName: "Radarr 4K", rootFolder: "/movies-4k", is4k: true });

  const route = routing.normalizeRoute({ name: "4K", mediaType: "movie", action: "approve", target });
  assert.deepEqual(route.target, target);
  assert.equal(routing.normalizeRoute({ name: "plain" }).target, null);

  assert.deepEqual(routing.targetFor(route, { mediaType: "movie", sourceId: "Jellyseerr-0" }), target);
  assert.deepEqual(routing.targetFor(route, { mediaType: "movie" }), target, "no source named means the default Seerr");
  assert.equal(routing.targetFor(route, { mediaType: "tv", sourceId: "Jellyseerr-0" }), null);
  assert.equal(routing.targetFor(route, { mediaType: "movie", sourceId: "Overseerr-1" }), null);
  assert.equal(routing.targetFor(null, { mediaType: "movie" }), null);
});

test("a target places the request unless someone picked a server by hand", () => {
  const target = { mediaType: "movie", serverId: 2 };
  assert.equal(routing.useTarget(null, {}), false);
  assert.equal(routing.useTarget(target, {}), true, "no server named");
  assert.equal(routing.useTarget(target, { serverId: 0, placementChosen: false }), true, "prefilled form from the requests page");
  assert.equal(routing.useTarget(target, { serverId: 0, placementChosen: true }), false, "changed by hand");
  assert.equal(routing.useTarget(target, { serverId: 1 }), false, "an API caller naming a server");
  assert.equal(routing.useTarget(target, { serverId: "" }), true);
});
