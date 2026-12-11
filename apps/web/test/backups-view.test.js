import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { BACKUP_TYPES, EMPTY_SCHEDULE, isNotificationDirty, notificationForm, pickedTargets, scheduleBody, targetNames, toggleScheduleTarget, isScheduleDirty, notificationStatusKey, scheduleForm, scheduleProblems, triggerKey, DEFAULT_RETENTION, ageInDays, canCopyOffbox, contentsOf, countByType, describeCron, offboxStateOf, splitSafety, destinationProblems, formatFileSize, isDestinationDirty, normalizeDestination, sortNewestFirst, summarizeBackups } from "../src/lib/backups-view.js";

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
    // Settings files are a file type with their own retention, but not a schedule type.
    assert.deepEqual(Object.keys(DEFAULT_RETENTION), [...BACKUP_TYPES, "settings"]);
    const files = [{ type: "json" }, { type: "json" }, { type: "database" }, { type: "full" }, { type: "settings" }, { type: "database", safety: true }];
    assert.deepEqual(countByType(files), { json: 2, database: 1, full: 1, settings: 1, safety: 1 });
    assert.deepEqual(countByType([]), { json: 0, database: 0, full: 0, settings: 0, safety: 0 });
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

import { LOCATION_TYPES, changeLocationType, copyChips, formatPercent, locationForm, locationPayload, locationProblems, locationTarget, resolveTargets, toggleTarget } from "../src/lib/backups-view.js";

describe("backup locations helpers", () => {
  test("builds forms and payloads without leaking secrets back", () => {
    assert.deepEqual(LOCATION_TYPES, ["smb", "nfs", "ftp", "sftp", "webdav", "s3"]);
    const form = locationForm({ id: "a", type: "ftp", name: "Box", host: "ftp.example.com", port: 990, security: "implicit", hasPassword: true, retention: { keepLast: 4, keepDays: 0 } });
    assert.equal(form.password, "");
    assert.equal(form.hasPassword, true);
    const payload = locationPayload(form);
    assert.equal(payload.password, undefined, "a blank password keeps the saved one");
    assert.deepEqual(payload.retention, { keepLast: 4, keepDays: 0 });
    assert.equal(payload.security, "implicit");
    assert.equal(payload.share, undefined);
    assert.equal(locationPayload({ ...form, password: "pw" }).password, "pw");
    assert.equal(locationPayload({ ...locationForm({ type: "nfs" }), path: "/mnt/x", password: "pw" }).password, undefined);
    assert.equal(changeLocationType(locationForm({ type: "smb" }), "sftp").port, 22);
    assert.equal(locationForm({}).type, "smb");
  });

  test("flags missing fields per type", () => {
    assert.deepEqual(locationProblems(locationForm({ type: "smb" })).sort(), ["host", "share", "username"]);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "smb" }), host: "nas", share: "b", username: "me", folder: "../x" }), ["folder"]);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "nfs" }), path: "/mnt/nas" }), []);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "nfs" }), path: "mnt" }), ["path"]);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "ftp" }), host: "ftp.example.com" }), []);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "sftp" }), host: "h", username: "u" }), ["password"]);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "sftp", hasPrivateKey: true }), host: "h", username: "u" }), []);
    assert.deepEqual(locationProblems({ ...locationForm({ type: "s3" }), url: "https://s3.example.com" }).sort(), ["bucket", "password", "username"]);
  });

  test("describes where a location points", () => {
    assert.equal(locationTarget({ type: "smb", host: "nas", share: "backups", folder: "jg/nightly" }), "\\\\nas\\backups\\jg\\nightly");
    assert.equal(locationTarget({ type: "nfs", path: "/mnt/nas" }), "/mnt/nas");
    assert.equal(locationTarget({ type: "ftp", host: "f", port: 21, security: "explicit", folder: "bk" }), "ftps://f/bk");
    assert.equal(locationTarget({ type: "sftp", host: "h", port: 2222, username: "me" }), "sftp://me@h:2222");
    assert.equal(locationTarget({ type: "s3", url: "https://s3.example.com", bucket: "b" }), "b · s3.example.com");
    assert.equal(locationTarget({ type: "webdav", url: "https://dav/x" }), "https://dav/x");
  });

  test("lists copies and resolves which locations a run uses", () => {
    const chips = copyChips({ copies: [{ id: "a", name: "NAS", type: "smb", ok: false, error: "denied" }] });
    assert.deepEqual(chips.map((chip) => [chip.id, chip.ok]), [["local", true], ["a", false]]);
    assert.equal(copyChips({}).length, 1);
    const locations = [{ id: "a" }, { id: "b", enabled: false }, { id: "c" }];
    assert.deepEqual(resolveTargets(locations, null), ["a", "c"]);
    assert.deepEqual(resolveTargets(locations, ["b", "gone"]), ["b"]);
    assert.deepEqual(toggleTarget(locations, null, "a"), ["c"]);
    assert.equal(toggleTarget(locations, ["c"], "a"), null);
    assert.deepEqual(toggleTarget(locations, null, "b"), ["a", "b", "c"]);
    assert.equal(formatPercent(25, 100), 25);
    assert.equal(formatPercent(1, 0), 0);
  });

  test("schedule form keeps the destination list and notices changes to it", () => {
    assert.equal(scheduleForm({}).destinations, null);
    assert.deepEqual(scheduleForm({ destinations: ["a"] }).destinations, ["a"]);
    assert.equal(isScheduleDirty({ destinations: ["a"] }, { destinations: ["a"] }), false);
    assert.equal(isScheduleDirty({ destinations: ["a"] }, { destinations: null }), true);
  });

  test("a stored schedule fills the form, including its retention", () => {
    const form = scheduleForm({ name: "Nightly", enabled: true, type: "full", retention: { keepLast: 7, keepDays: 30 }, id: "x" });
    assert.deepEqual({ name: form.name, keepLast: form.keepLast, keepDays: form.keepDays }, { name: "Nightly", keepLast: 7, keepDays: 30 });
    assert.equal("id" in form, false);
    assert.equal(isScheduleDirty(form, { ...form, keepLast: 8 }), true);
    assert.equal(isScheduleDirty(form, { ...form, name: "Other" }), true);
  });

  test("schedule problems cover the name and the retention numbers", () => {
    assert.deepEqual(scheduleProblems({ name: "x".repeat(61) }), ["name"]);
    assert.deepEqual(scheduleProblems({ keepLast: -1 }), ["keepLast"]);
    assert.deepEqual(scheduleProblems({ keepLast: 366, keepDays: 3651 }), ["keepLast", "keepDays"]);
    assert.deepEqual(scheduleProblems({ keepLast: "", keepDays: 1.5 }), ["keepLast", "keepDays"]);
    assert.deepEqual(scheduleProblems({ keepLast: "7", keepDays: "30" }), []);
  });

  test("the schedule body nests retention as numbers and trims the name", () => {
    const body = scheduleBody({ name: "  Weekly JSON ", enabled: true, frequency: "weekly", weekday: "1", time: "04:00", type: "json", keepLast: "4", keepDays: "", destinations: ["ftp"] });
    assert.deepEqual(body, { name: "Weekly JSON", enabled: true, frequency: "weekly", time: "04:00", weekday: 1, cron: "0 3 * * *", type: "json", offbox: true, destinations: ["ftp"], retention: { keepLast: 4, keepDays: 0 } });
  });

  test("notification choices are their own form", () => {
    assert.deepEqual(notificationForm({}), { notifyOnSuccess: false, notifyOnFailure: true });
    assert.deepEqual(notificationForm({ notifyOnSuccess: true, extra: 1 }), { notifyOnSuccess: true, notifyOnFailure: true });
    assert.equal(isNotificationDirty({ notifyOnSuccess: true }, {}), true);
    assert.equal(isNotificationDirty({}, { notifyOnFailure: true }), false);
  });

  test("the copy-to list of a schedule and its one-line targets", () => {
    const locations = [
      { id: "nas", name: "NAS", enabled: true },
      { id: "ftp", name: "FTP", enabled: true },
      { id: "s3", name: "Cloud", enabled: false },
    ];
    assert.deepEqual(pickedTargets(locations, { offbox: true, destinations: null }), ["nas", "ftp"]);
    assert.deepEqual(pickedTargets(locations, { offbox: false, destinations: null }), []);
    assert.deepEqual(pickedTargets(locations, { offbox: true, destinations: ["ftp", "gone"] }), ["ftp"]);
    assert.deepEqual(toggleScheduleTarget(locations, { offbox: true, destinations: null }, "ftp"), { offbox: true, destinations: ["nas"] });
    assert.deepEqual(toggleScheduleTarget(locations, { offbox: true, destinations: ["nas"] }, "ftp"), { offbox: true, destinations: null });
    assert.deepEqual(toggleScheduleTarget(locations, { offbox: true, destinations: ["nas"] }, "nas"), { offbox: false, destinations: null });
    assert.deepEqual(toggleScheduleTarget(locations, { offbox: false, destinations: null }, "nas"), { offbox: true, destinations: ["nas"] });
    assert.deepEqual(targetNames(locations, { offbox: true, destinations: ["ftp", "nas"] }), ["NAS", "FTP"]);
    assert.deepEqual(targetNames(locations, { offbox: false }), []);
  });
});

describe("describeCron", () => {
  test("reads the common shapes", () => {
    assert.deepEqual(describeCron("0 */6 * * *"), { kind: "hours", count: 6 });
    assert.deepEqual(describeCron("*/15 * * * *"), { kind: "minutes", count: 15 });
    assert.deepEqual(describeCron("30 3 * * *"), { kind: "daily", time: "03:30" });
    assert.deepEqual(describeCron("5 4 * * 7"), { kind: "weekly", weekday: 0, time: "04:05" });
  });

  test("leaves anything else to be shown as typed", () => {
    for (const cron of ["", "0 3 1 * *", "15 */6 * * *", "0 3 * * 1-5", "61 3 * * *", "0 */0 * * *", "a b c d e"]) {
      assert.equal(describeCron(cron), null, cron);
    }
  });
});
