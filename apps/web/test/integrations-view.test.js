import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { displayUrl, groupArrApps, integrationState, isLiveConnected, summarizeStates, urlStatus } from "../src/lib/integrations-view.js";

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
