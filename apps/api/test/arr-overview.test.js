const test = require("node:test");
const assert = require("node:assert/strict");
const { compareLibraries, normalizeHealth, normalizeRootFolders, checkInstance } = require("../classes/arr-overview");

test("compares Radarr libraries: shared, only-in and monitored differently", () => {
  const report = compareLibraries(
    [
      { instanceId: "hd", label: "Radarr", items: [
        { tmdbId: 1, title: "Alien", year: 1979, monitored: true, hasFile: true },
        { tmdbId: 2, title: "Brazil", monitored: true, hasFile: true },
        { tmdbId: 0, title: "No id" },
      ] },
      { instanceId: "uhd", label: "Radarr 4K", items: [
        { tmdbId: 1, title: "Alien", year: 1979, monitored: false, hasFile: false },
        { tmdbId: 3, title: "Contact", monitored: true },
      ] },
    ],
    "radarr"
  );
  assert.equal(report.sharedCount, 1);
  assert.equal(report.mismatchCount, 1);
  assert.deepEqual(report.mismatched[0].in.map((where) => [where.label, where.monitored, where.hasFile]), [["Radarr", true, true], ["Radarr 4K", false, false]]);
  assert.deepEqual(report.instances.map((instance) => [instance.label, instance.total, instance.onlyCount]), [["Radarr", 3, 1], ["Radarr 4K", 2, 1]]);
  assert.equal(report.instances[0].only[0].title, "Brazil");
});

test("Sonarr comparison keys on tvdbId and reads files from statistics", () => {
  const report = compareLibraries(
    [
      { instanceId: "a", label: "Sonarr", items: [{ tvdbId: 9, title: "Show", monitored: true, statistics: { episodeFileCount: 4 } }] },
      { instanceId: "b", label: "Sonarr Anime", items: [{ tvdbId: 9, title: "Show", monitored: true, statistics: { episodeFileCount: 0 } }] },
    ],
    "sonarr"
  );
  assert.equal(report.sharedCount, 1);
  assert.equal(report.mismatchCount, 0);
  assert.deepEqual(report.shared[0].in.map((where) => where.hasFile), [true, false]);
});

test("health rows are cleaned and sorted errors first; root folders keep free and total space", () => {
  const health = normalizeHealth([
    { type: "warning", message: "Indexer slow" },
    { type: "error", message: "Download client unavailable", source: "DownloadClientCheck" },
    { type: "ok", message: "fine" },
    { type: "notice", message: "" },
  ]);
  assert.deepEqual(health.map((row) => row.type), ["error", "warning"]);
  assert.deepEqual(normalizeRootFolders([{ path: "/movies", freeSpace: 10, totalSpace: 0 }, { freeSpace: 5 }]), [
    { path: "/movies", freeSpace: 10, totalSpace: null, accessible: true },
  ]);
});

test("checkInstance uses the right API version and reports an unreachable instance", async () => {
  const seen = [];
  const http = {
    get: async (url) => {
      seen.push(url);
      if (url.endsWith("/system/status")) return { data: { version: "2.1.0" } };
      if (url.endsWith("/health")) return { data: [{ type: "warning", message: "Update available" }] };
      return { data: [] };
    },
  };
  const lidarr = { instanceId: "l", name: "Lidarr", slug: "lidarr", kind: "lidarr", connected: true, values: { url: "http://lidarr:8686", secret: "k" } };
  const result = await checkInstance(lidarr, { arrApps: [lidarr] }, http);
  assert.equal(result.ok, true);
  assert.equal(result.version, "2.1.0");
  assert.ok(seen.every((url) => url.includes("/api/v1/")));
  assert.equal(result.health.length, 1);

  const down = await checkInstance(lidarr, { arrApps: [lidarr] }, { get: async () => Promise.reject(Object.assign(new Error("x"), { code: "ECONNREFUSED" })) });
  assert.equal(down.ok, false);
  assert.equal(down.error, "Not reachable (ECONNREFUSED)");
});

test("an instance whose key cannot be read is reported, not skipped", async () => {
  const radarr = { instanceId: "r", name: "Radarr", kind: "radarr", secretUnreadable: true, values: { url: "http://radarr:7878", secret: "" } };
  const result = await checkInstance(radarr, { arrApps: [radarr] }, { get: async () => assert.fail("no request without a key") });
  assert.equal(result.ok, false);
  assert.match(result.error, /can't be read/);
});

test("Bazarr health ({ object, issue }) reads as warnings", () => {
  const rows = normalizeHealth({ data: [{ object: "/movies", issue: "This Radarr root directory does not seem to be accessible by Bazarr." }] });
  assert.deepEqual(rows, [{ type: "warning", message: "/movies: This Radarr root directory does not seem to be accessible by Bazarr.", source: null }]);
});
