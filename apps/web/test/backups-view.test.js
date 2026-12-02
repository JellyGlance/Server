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

import { canConfirmFullRestore, clampRetentionValue, compatItems, countByType, isRetentionDirty } from "../src/lib/backups-view.js";

describe("full backup helpers", () => {
  test("counts files by type and keeps safety copies apart", () => {
    assert.deepEqual(countByType([{ type: "json" }, { type: "full" }, { type: "full", safety: true }, { type: "full" }]), { json: 1, full: 2, safety: 1 });
    assert.deepEqual(countByType([]), { json: 0, full: 0, safety: 0 });
  });

  test("compatibility items list blockers before warnings", () => {
    assert.deepEqual(compatItems({ blockers: ["newer-app"], warnings: ["older-server"] }), [
      { kind: "block", code: "newer-app" },
      { kind: "warn", code: "older-server" },
    ]);
    assert.deepEqual(compatItems(null), []);
  });

  test("restore needs the typed word and a compatible backup", () => {
    assert.equal(canConfirmFullRestore("RESTORE", { ok: true }), true);
    assert.equal(canConfirmFullRestore(" RESTORE ", { ok: true }), true);
    assert.equal(canConfirmFullRestore("restore", { ok: true }), false);
    assert.equal(canConfirmFullRestore("RESTORE", { ok: false }), false);
    assert.equal(canConfirmFullRestore("RESTORE", null), false);
  });

  test("retention values are whole numbers within limits", () => {
    assert.equal(clampRetentionValue("7.9", 365), 7);
    assert.equal(clampRetentionValue("-3", 365), 0);
    assert.equal(clampRetentionValue("abc", 365), 0);
    assert.equal(clampRetentionValue(5000, 365), 365);
    assert.equal(isRetentionDirty({ a: 1 }, { a: 1 }), false);
    assert.equal(isRetentionDirty({ a: 1 }, { a: 2 }), true);
  });
});
