import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  configuredFirst,
  credentialState,
  displayUrl,
  failingInstanceIds,
  filterApps,
  appDisplayName,
  matchesQuery,
  recentChecks,
  groupArrApps,
  healthSummary,
  healthTimeline,
  integrationState,
  isLiveConnected,
  markFailingChecks,
  summarizeStates,
  urlStatus,
} from "../src/lib/integrations-view.js";

describe("integration state", () => {
  test("connected wins over everything else", () => {
    assert.equal(isLiveConnected({ connected: true }), true);
    assert.equal(integrationState({ connected: true, values: {} }), "connected");
    assert.equal(integrationState({ message: "Connected to 5.0.0", values: { url: "http://a" } }), "connected");
    assert.equal(integrationState({ version: "1.0", values: {} }), "connected");
  });

  test("a failed check is never connected", () => {
    const app = { messageType: "error", message: "Connected to nothing", version: "1", values: { url: "http://a" } };
    assert.equal(isLiveConnected(app), false);
    assert.equal(integrationState(app), "attention");
  });

  test("filled in but not answering needs attention, empty is not set up", () => {
    assert.equal(integrationState({ values: { url: "https://sonarr.local" } }), "attention");
    assert.equal(integrationState({ values: { url: "   " } }), "unset");
    assert.equal(integrationState({}), "unset");
  });

  test("a newer failed health check overrides a saved connected state", () => {
    const history = [
      { instanceId: "a", ok: true, checkedAt: "2026-12-01T10:00:00Z" },
      { instanceId: "a", ok: false, checkedAt: "2026-12-02T10:00:00Z" },
      { instanceId: "b", ok: false, checkedAt: "2026-12-01T10:00:00Z" },
      { instanceId: "b", ok: true, checkedAt: "2026-12-02T10:00:00Z" },
    ];
    const failing = failingInstanceIds(history);
    assert.deepEqual([...failing], ["a"]);
    const apps = [
      { instanceId: "a", connected: true, values: { url: "http://a" } },
      { instanceId: "b", connected: true, values: { url: "http://b" } },
    ];
    const marked = markFailingChecks(apps, failing);
    assert.equal(integrationState(marked[0]), "attention");
    assert.equal(integrationState(marked[1]), "connected");
    assert.equal(apps[0].lastCheckFailed, undefined);
    assert.equal(markFailingChecks(apps, new Set()), apps);
  });

  test("summaries count each state once", () => {
    const summary = summarizeStates([{ connected: true }, { values: { url: "http://x" } }, {}, { connected: true }]);
    assert.deepEqual(summary, { connected: 2, attention: 1, unset: 1, total: 4 });
  });
});

describe("url helpers", () => {
  test("urlStatus", () => {
    assert.equal(urlStatus(""), "empty");
    assert.equal(urlStatus("  "), "empty");
    assert.equal(urlStatus("https://tv.example.com/"), "valid");
    assert.equal(urlStatus("http://tdarr:8265"), "valid");
    assert.equal(urlStatus("tv.example.com"), "invalid");
    assert.equal(urlStatus("http://"), "invalid");
    assert.equal(urlStatus("https://a b"), "invalid");
  });

  test("displayUrl drops protocol and trailing slash", () => {
    assert.equal(displayUrl("https://tv.example.com/"), "tv.example.com");
    assert.equal(displayUrl("http://tdarr:8265//"), "tdarr:8265");
    assert.equal(displayUrl(undefined), "");
  });
});

describe("groupArrApps", () => {
  const app = (slug, id) => ({ slug, name: slug, instanceId: id });

  test("groups by purpose and keeps instances of one app together", () => {
    const groups = groupArrApps([app("bazarr", "b"), app("sonarr", "s1"), app("radarr", "r"), app("sonarr", "s2"), app("sickchill", "sc"), app("prowlarr", "p")]);
    assert.deepEqual(
      groups.map((group) => [group.id, group.apps.map((item) => item.instanceId)]),
      [
        ["library", ["s1", "s2", "r"]],
        ["indexers", ["p", "b"]],
        ["tvAlternative", ["sc"]],
      ]
    );
  });

  test("skips empty groups and keeps unknown apps visible", () => {
    assert.deepEqual(groupArrApps([]), []);
    const groups = groupArrApps([app("whisparr", "w"), app("prowlarr", "p")]);
    assert.deepEqual(groups.map((group) => group.id), ["library", "indexers"]);
    assert.equal(groups[0].apps[0].instanceId, "w");
  });
});

describe("credentialState", () => {
  test("optional keys are never missing", () => {
    assert.equal(credentialState({ values: { url: "http://a" } }, { secretOptional: true }), "optional");
  });

  test("a saved key, or an app that answers, counts as saved", () => {
    assert.equal(credentialState({ values: { url: "http://a", secret: "x" } }), "saved");
    assert.equal(credentialState({ connected: true, values: { url: "http://a", secret: "" } }), "saved");
  });

  test("filled in with nothing usable saved is missing", () => {
    assert.equal(credentialState({ values: { url: "http://a", secret: "" } }), "missing");
    assert.equal(credentialState({ messageType: "error", message: "Connected to x", values: { url: "http://a" } }), "missing");
  });

  test("an app that is not set up has nothing to flag", () => {
    assert.equal(credentialState({ values: {} }), "saved");
  });
});

describe("health helpers", () => {
  const entry = (ok, at) => ({ ok, checkedAt: at });

  test("healthSummary with no checks", () => {
    assert.deepEqual(healthSummary([]), { total: 0, percent: null, latest: null, failingSince: null });
    assert.equal(healthSummary(undefined).total, 0);
  });

  test("healthSummary percent and failing streak (newest first)", () => {
    const entries = [entry(false, "2026-12-02T10:00:00Z"), entry(false, "2026-12-02T09:00:00Z"), entry(true, "2026-12-02T08:00:00Z"), entry(true, "2026-12-02T07:00:00Z")];
    const summary = healthSummary(entries);
    assert.equal(summary.percent, 50);
    assert.equal(summary.total, 4);
    assert.equal(summary.failingSince, "2026-12-02T09:00:00Z");
    assert.equal(healthSummary([entry(true, "2026-12-02T10:00:00Z")]).failingSince, null);
  });

  test("healthTimeline is oldest first and capped", () => {
    const entries = Array.from({ length: 30 }, (_, index) => entry(true, `2026-12-01T${String(index % 24).padStart(2, "0")}:00:00Z`));
    const line = healthTimeline(entries, 24);
    assert.equal(line.length, 24);
    assert.ok(new Date(line[0].checkedAt) <= new Date(line[23].checkedAt));
  });
});

describe("configuredFirst", () => {
  test("moves apps that are not set up to the end, keeping order otherwise", () => {
    const apps = [{ id: "a" }, { id: "b", connected: true }, { id: "c", values: { url: "http://c" } }, { id: "d" }];
    assert.deepEqual(configuredFirst(apps).map((app) => app.id), ["b", "c", "a", "d"]);
  });
});

describe("filterApps", () => {
  const apps = [
    { name: "Sonarr", purpose: "Series automation", connected: true, values: { url: "https://tv.example.org", label: "Main" } },
    { name: "Radarr", purpose: "Movie automation", values: { url: "https://films.example.org" } },
    { name: "Lidarr", purpose: "Music automation", values: {} },
  ];

  test("matches name, label, address and purpose, all words", () => {
    assert.equal(matchesQuery(apps[0], "main"), true);
    assert.equal(matchesQuery(apps[0], "TV example"), true);
    assert.equal(matchesQuery(apps[1], "movie"), true);
    assert.equal(matchesQuery(apps[1], "movie music"), false);
    assert.equal(matchesQuery(apps[2], ""), true);
  });

  test("filters by status and query together", () => {
    assert.deepEqual(filterApps(apps, { status: "connected" }).map((app) => app.name), ["Sonarr"]);
    assert.deepEqual(filterApps(apps, { status: "attention" }).map((app) => app.name), ["Radarr"]);
    assert.deepEqual(filterApps(apps, { status: "unset" }).map((app) => app.name), ["Lidarr"]);
    assert.deepEqual(filterApps(apps, { query: "automation", status: "all" }).length, 3);
    assert.deepEqual(filterApps(apps, { query: "zzz" }), []);
  });
});

describe("recentChecks", () => {
  test("newest first and capped", () => {
    const entries = Array.from({ length: 10 }, (_, index) => ({ ok: true, checkedAt: `2026-12-0${(index % 9) + 1}T00:00:00Z` }));
    const list = recentChecks(entries, 4);
    assert.equal(list.length, 4);
    assert.ok(new Date(list[0].checkedAt) >= new Date(list[3].checkedAt));
    assert.deepEqual(recentChecks(undefined), []);
  });
});

describe("appDisplayName", () => {
  test("shows Overseerr as Seerr/Overseerr and finds it by that name", () => {
    const overseerr = { name: "Overseerr", slug: "overseerr", purpose: "Request management" };
    assert.equal(appDisplayName(overseerr), "Seerr/Overseerr");
    assert.equal(appDisplayName({ name: "Sonarr", slug: "sonarr" }), "Sonarr");
    assert.equal(matchesQuery(overseerr, "Seerr/Overseerr"), true);
    assert.equal(matchesQuery(overseerr, "overseerr"), true);
  });
});
