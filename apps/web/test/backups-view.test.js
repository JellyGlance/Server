import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { ageInDays, destinationProblems, formatFileSize, isDestinationDirty, normalizeDestination, sortNewestFirst, summarizeBackups } from "../src/lib/backups-view.js";

describe("backups view helpers", () => {
  test("formats sizes", () => {
    assert.equal(formatFileSize(0), "0 B");
    assert.equal(formatFileSize(1536), "1.5 KB");
    assert.equal(formatFileSize(5 * 1024 * 1024), "5.00 MB");
  });

  test("age in whole days", () => {
    const now = new Date("2026-12-10T12:00:00Z").getTime();
    assert.equal(ageInDays("2026-12-08T13:00:00Z", now), 1);
    assert.equal(ageInDays("2026-12-10T11:00:00Z", now), 0);
    assert.equal(ageInDays(null, now), null);
    assert.equal(ageInDays("nonsense", now), null);
  });

  test("sorts newest first and summarises", () => {
    const files = [
      { name: "old", size: 100, datecreated: "2026-11-01T00:00:00Z" },
      { name: "new", size: 300, datecreated: "2026-12-01T00:00:00Z" },
    ];
    assert.deepEqual(sortNewestFirst(files).map((file) => file.name), ["new", "old"]);
    const summary = summarizeBackups(files, [{ Excluded: false }, { Excluded: true }, { Excluded: false }]);
    assert.deepEqual({ count: summary.count, totalSize: summary.totalSize, latest: summary.latest.name, included: summary.tablesIncluded, total: summary.tablesTotal }, { count: 2, totalSize: 400, latest: "new", included: 2, total: 3 });
    assert.equal(summarizeBackups([], []).latest, null);
  });

  test("destination dirty check ignores missing fields", () => {
    assert.equal(isDestinationDirty({ kind: "local" }, undefined), false);
    assert.equal(isDestinationDirty({ kind: "webdav", url: "https://x" }, { kind: "webdav", url: "https://x", username: "" }), false);
    assert.equal(isDestinationDirty({ kind: "webdav", url: "https://y" }, { kind: "webdav", url: "https://x" }), true);
    assert.equal(normalizeDestination({ kind: "ftp" }).kind, "local");
  });

  test("destination problems depend on the kind", () => {
    assert.deepEqual(destinationProblems({ kind: "local" }), []);
    assert.deepEqual(destinationProblems({ kind: "webdav", url: "" }), ["url"]);
    assert.deepEqual(destinationProblems({ kind: "webdav", url: "files.example" }), ["url"]);
    assert.deepEqual(destinationProblems({ kind: "webdav", url: "https://files.example/backups" }), []);
    assert.deepEqual(destinationProblems({ kind: "s3", url: "https://s3.example", bucket: "b", username: "k", secret: "s" }), []);
    assert.deepEqual(destinationProblems({ kind: "s3", url: "s3.example" }), ["bucket", "username", "secret"]);
  });
});
