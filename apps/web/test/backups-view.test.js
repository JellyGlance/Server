import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { BACKUP_TYPES, EMPTY_SCHEDULE, isScheduleDirty, notificationStatusKey, scheduleForm, scheduleProblems, triggerKey, DEFAULT_RETENTION, ageInDays, canCopyOffbox, contentsOf, countByType, offboxStateOf, splitSafety, destinationProblems, formatFileSize, isDestinationDirty, normalizeDestination, sortNewestFirst, summarizeBackups } from "../src/lib/backups-view.js";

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

import { canConfirmFullRestore, clampRetentionValue, compatItems, isRetentionDirty } from "../src/lib/backups-view.js";

describe("full backup helpers", () => {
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

  test("three backup types and counts per type", () => {
    assert.deepEqual(BACKUP_TYPES, ["json", "database", "full"]);
    assert.deepEqual(Object.keys(DEFAULT_RETENTION), BACKUP_TYPES);
    const files = [{ type: "json" }, { type: "json" }, { type: "database" }, { type: "full" }, { type: "database", safety: true }];
    assert.deepEqual(countByType(files), { json: 2, database: 1, full: 1, safety: 1 });
    assert.deepEqual(countByType([]), { json: 0, database: 0, full: 0, safety: 0 });
  });

  test("safety copies are split from the real backups", () => {
    const { backups, safety } = splitSafety([{ name: "a" }, { name: "pre", safety: true }, { name: "b" }]);
    assert.deepEqual(backups.map((f) => f.name), ["a", "b"]);
    assert.deepEqual(safety.map((f) => f.name), ["pre"]);
  });

  test("contents carry their unit so different types are not compared", () => {
    assert.deepEqual(contentsOf({ type: "json", tables: 9 }), { kind: "datasets", count: 9 });
    assert.deepEqual(contentsOf({ type: "database", tables: 34 }), { kind: "tables", count: 34 });
    assert.deepEqual(contentsOf({ type: "full", tables: 34 }), { kind: "full", count: 34 });
    assert.deepEqual(contentsOf({ type: "full", tables: null }), { kind: "unknown", count: null });
    assert.equal(contentsOf({ type: "full", damaged: true }).kind, "damaged");
  });

  test("off-box cell is neutral without a destination and only offers copies for real backups", () => {
    assert.equal(offboxStateOf({}, "local"), "off");
    assert.equal(offboxStateOf({}, "webdav"), "pending");
    assert.equal(offboxStateOf({ safety: true }, "webdav"), "none");
    assert.equal(offboxStateOf({ offbox: { ok: true } }, "s3"), "copied");
    assert.equal(offboxStateOf({ offbox: { ok: false } }, "s3"), "failed");
    assert.equal(canCopyOffbox({ type: "json" }, "local"), false);
    assert.equal(canCopyOffbox({ type: "json" }, "s3"), true);
    assert.equal(canCopyOffbox({ type: "database", safety: true }, "s3"), false);
    assert.equal(canCopyOffbox({ type: "full", damaged: true }, "s3"), false);
  });

  test("schedule form keeps only editable fields and spots changes", () => {
    const form = scheduleForm({ enabled: true, type: "full", enabledAt: "2026-12-01T00:00:00Z", extra: 1, weekday: "2" });
    assert.deepEqual(form, { ...EMPTY_SCHEDULE, enabled: true, type: "full", weekday: 2 });
    assert.equal(isScheduleDirty(form, { ...form, enabledAt: "x" }), false);
    assert.equal(isScheduleDirty(form, { ...form, time: "04:00" }), true);
    assert.equal(isScheduleDirty({}, EMPTY_SCHEDULE), false);
  });

  test("schedule problems depend on the frequency", () => {
    assert.deepEqual(scheduleProblems({ frequency: "daily", time: "03:00" }), []);
    assert.deepEqual(scheduleProblems({ frequency: "daily", time: "" }), ["time"]);
    assert.deepEqual(scheduleProblems({ frequency: "weekly", time: "24:10" }), ["time"]);
    assert.deepEqual(scheduleProblems({ frequency: "custom", cron: "0 3 * * *" }), []);
    assert.deepEqual(scheduleProblems({ frequency: "custom", cron: "0 3 *" }), ["cron"]);
    assert.deepEqual(scheduleProblems({ frequency: "custom", time: "", cron: "*/15 * * * *" }), []);
  });

  test("notification and trigger labels fall back safely", () => {
    assert.equal(notificationStatusKey("no-channel"), "NO_CHANNEL");
    assert.equal(notificationStatusKey("something else"), "OFF");
    assert.equal(triggerKey("Scheduled"), "SCHEDULED");
    assert.equal(triggerKey("odd"), "MANUAL");
  });
});
