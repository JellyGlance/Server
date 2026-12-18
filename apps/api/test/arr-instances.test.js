const test = require("node:test");
const assert = require("node:assert/strict");
const {
  arrLabel,
  kindOf,
  listArrApps,
  defaultArrApp,
  pickArrApp,
  firstArrMatch,
  nextDefaultLabel,
  ensureUniqueInstanceIds,
  instanceIdsChanged,
  matchExistingIntegration,
} = require("../classes/arr-instances");

const radarrA = {
  name: "Radarr",
  slug: "radarr",
  instanceId: "Radarr-2",
  connected: true,
  values: { url: "http://radarr-hd", secret: "a" },
};
const radarrB = {
  name: "Radarr",
  slug: "radarr",
  instanceId: "Radarr-extra",
  connected: true,
  values: { url: "http://radarr-4k", secret: "b", label: "Radarr 4K" },
};
const sonarr = {
  name: "Sonarr",
  slug: "sonarr",
  instanceId: "Sonarr-0",
  connected: true,
  values: { url: "http://sonarr", secret: "c" },
};
const emptyRadarr = {
  name: "Radarr",
  slug: "radarr",
  instanceId: "Radarr-blank",
  connected: false,
  values: {},
};
const integrations = { arrApps: [radarrA, radarrB, sonarr, emptyRadarr] };

test("labels fall back to the app name and use a custom name when set", () => {
  assert.equal(arrLabel(radarrA), "Radarr");
  assert.equal(arrLabel(radarrB), "Radarr 4K");
  assert.equal(kindOf(radarrA), "radarr");
});

test("lists every connected instance of a kind and keeps the first as the default", () => {
  const radarrs = listArrApps(integrations, { kind: "radarr" });
  assert.equal(radarrs.length, 2);
  assert.equal(radarrs[0].instanceId, "Radarr-2");
  assert.equal(radarrs[1].values.label, "Radarr 4K");
  assert.equal(defaultArrApp(integrations, "radarr").instanceId, "Radarr-2");
  assert.equal(defaultArrApp({ arrApps: [emptyRadarr] }, "radarr"), null);
});

test("pickArrApp prefers an instance id and otherwise uses the first connected app", () => {
  assert.equal(pickArrApp(integrations, { kind: "radarr", instanceId: "Radarr-extra" }).values.label, "Radarr 4K");
  assert.equal(pickArrApp(integrations, { kind: "radarr" }).instanceId, "Radarr-2");
  assert.equal(pickArrApp(integrations, { kind: "radarr", instanceId: "missing" }).instanceId, "Radarr-2");
});

test("firstArrMatch walks instances until one returns a result", async () => {
  const hit = await firstArrMatch(integrations, "radarr", async (app) => (app.values.label === "Radarr 4K" ? app.values.url : null));
  assert.equal(hit.app.instanceId, "Radarr-extra");
  assert.equal(hit.result, "http://radarr-4k");
  const miss = await firstArrMatch(integrations, "lidarr", async () => "x");
  assert.equal(miss, null);
});

test("nextDefaultLabel numbers extra instances of the same app", () => {
  assert.equal(nextDefaultLabel("Radarr", []), "Radarr");
  assert.equal(nextDefaultLabel("Radarr", [radarrA]), "Radarr 2");
  assert.equal(nextDefaultLabel("Radarr", [radarrA, radarrB]), "Radarr 2");
});

test("ensureUniqueInstanceIds fills blanks and collisions without touching unique ids", () => {
  const unique = ensureUniqueInstanceIds({
    arrApps: [
      { name: "Radarr", instanceId: "Radarr-2" },
      { name: "Radarr", instanceId: "Radarr-2" },
      { name: "Sonarr" },
    ],
  });
  const ids = unique.arrApps.map((app) => app.instanceId);
  assert.equal(ids[0], "Radarr-2");
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids[1].startsWith("Radarr-"));
  assert.ok(ids[2].startsWith("Sonarr-"));
  const same = ensureUniqueInstanceIds(integrations);
  assert.equal(same, integrations);
  assert.equal(instanceIdsChanged(integrations, unique), true);
});

test("secret matching uses instanceId when two apps share a slug", () => {
  const current = [radarrA, radarrB];
  const next = [
    { ...radarrA, values: { url: radarrA.values.url, secret: "" } },
    { ...radarrB, values: { url: radarrB.values.url, secret: "" } },
  ];
  assert.equal(matchExistingIntegration(current, next[0], next).values.secret, "a");
  assert.equal(matchExistingIntegration(current, next[1], next).values.secret, "b");
  // A single Radarr can still be found by slug, as older saves did.
  assert.equal(matchExistingIntegration(current, { slug: "radarr", values: {} }, [{ slug: "radarr" }]).instanceId, "Radarr-2");
});

const { normalizeArrApps, arrAppsChanged, normalizeTags, hasTag, pairedArrApps, isArrKind } = require("../classes/arr-instances");

test("a stored kind wins over the name, so a renamed app is never misread", () => {
  const renamed = { name: "Movies 4K", slug: "", kind: "radarr", instanceId: "m4k", connected: true, values: { url: "http://x", secret: "k" } };
  assert.equal(kindOf(renamed), "radarr");
  assert.equal(isArrKind(renamed, "radarr"), true);
  assert.equal(isArrKind(renamed, "sonarr"), false);
  assert.equal(listArrApps({ arrApps: [renamed] }, { kind: "radarr" }).length, 1);
});

test("normalizeArrApps stamps kinds, cleans tags and pairings, and reports when ids or kinds changed", () => {
  const before = {
    arrApps: [
      { name: "Radarr", slug: "radarr", instanceId: "r1", values: { tags: " 4K, Anime,4k " } },
      { name: "Bazarr", slug: "bazarr", instanceId: "b1", values: { pairedWith: "r1, ,r1" } },
      { name: "Jellyseerr", slug: "jellyseerr", instanceId: "s1", values: {} },
    ],
  };
  const after = normalizeArrApps(before);
  assert.equal(after.arrApps[0].kind, "radarr");
  assert.deepEqual(after.arrApps[0].values.tags, ["4k", "anime"]);
  assert.deepEqual(after.arrApps[1].values.pairedWith, ["r1"]);
  assert.equal(after.arrApps[2].kind, undefined, "Seerr is not an *arr kind");
  assert.equal(arrAppsChanged(before, after), true);
  assert.equal(normalizeArrApps(after), after, "already clean input comes back unchanged");
  assert.equal(arrAppsChanged(after, normalizeArrApps(after)), false);
});

test("tags filter instances", () => {
  assert.deepEqual(normalizeTags(["Kids TV", "kids-tv", "!!"]), ["kids-tv"]);
  const tagged = { ...radarrB, values: { ...radarrB.values, tags: ["4k"] } };
  assert.equal(hasTag(tagged, "4K"), true);
  assert.equal(listArrApps({ arrApps: [radarrA, tagged] }, { kind: "radarr", tag: "4k" })[0].instanceId, "Radarr-extra");
});

test("a Bazarr pairs only with Sonarr/Radarr instances that still exist", () => {
  const bazarr = { name: "Bazarr", slug: "bazarr", instanceId: "b", values: { pairedWith: ["Radarr-extra", "gone", "Sonarr-0"] } };
  const paired = pairedArrApps({ arrApps: [radarrA, radarrB, sonarr, bazarr] }, bazarr);
  assert.deepEqual(paired.map((app) => app.instanceId), ["Radarr-extra", "Sonarr-0"]);
  assert.deepEqual(pairedArrApps({ arrApps: [bazarr] }, { values: {} }), []);
});

test("ensureUniqueInstanceIds never gives a blank app an ID a later app already has", () => {
  const unique = ensureUniqueInstanceIds({
    arrApps: [
      { name: "Radarr", instanceId: "" },
      { name: "Radarr", instanceId: "Radarr-0" },
    ],
  });
  const ids = unique.arrApps.map((app) => app.instanceId);
  assert.equal(ids[1], "Radarr-0", "the later app keeps its saved ID");
  assert.notEqual(ids[0], "Radarr-0");
  assert.equal(new Set(ids).size, 2);
});
