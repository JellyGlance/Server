import { test } from "node:test";
import assert from "node:assert/strict";

import { formatBytes, instanceSummary, overlapKinds } from "../src/lib/arr-instances-view.js";

test("an instance is ok only when reachable with no error-level warning", () => {
  assert.deepEqual(instanceSummary({ ok: true, health: [{ type: "warning" }] }), { ok: true, errors: 0, warnings: 1 });
  assert.equal(instanceSummary({ ok: true, health: [{ type: "error" }] }).ok, false);
  assert.equal(instanceSummary({ ok: false }).ok, false);
});

test("comparison is offered for a kind with two or more instances", () => {
  const instances = [{ kind: "radarr" }, { kind: "radarr" }, { kind: "sonarr" }, { kind: "bazarr" }, { kind: "bazarr" }];
  assert.deepEqual(overlapKinds(instances).map((entry) => entry.kind), ["radarr"]);
  assert.deepEqual(overlapKinds([]), []);
});

test("formats byte sizes", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(5 * 1024 ** 4), "5.0 TB");
  assert.equal(formatBytes(null), "—");
  assert.equal(formatBytes(-1), "—");
});
