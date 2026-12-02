const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { classifyBackupFile, listBackupFiles, countJsonBackup, scanJsonBackup, getBirthtimeFallback } = require("../utils/backup-files");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "jg-backups-"));
}

test("classifies backup files by extension", () => {
  assert.equal(classifyBackupFile("backup_2026-12-02 10-00-00.json"), "json");
  assert.equal(classifyBackupFile("notes.txt"), null);
});

test("lists backups with table counts and the off-box result", () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, "a.json"), JSON.stringify([{ app_config: [{ ID: 1 }] }, { jf_users: [{ Id: "1" }, { Id: "2" }] }, { broken: "x" }]));
  fs.writeFileSync(path.join(dir, "readme.txt"), "x");
  const files = listBackupFiles(dir, { offbox: { "a.json": { ok: true, at: "2026-12-02T10:00:00Z", kind: "s3" } } });
  assert.equal(files.length, 1);
  assert.deepEqual({ type: files[0].type, tables: files[0].tables, rows: files[0].rows }, { type: "json", tables: 2, rows: 3 });
  assert.deepEqual(files[0].offbox, { ok: true, at: "2026-12-02T10:00:00Z", kind: "s3", error: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("files that are not backups of tables report no counts", () => {
  const dir = tempDir();
  const file = path.join(dir, "bad.json");
  fs.writeFileSync(file, "not json");
  assert.deepEqual(countJsonBackup(file, 8, 1), { tables: null, rows: null });
  assert.equal(listBackupFiles(dir)[0].offbox, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("date falls back to the name when the file has no usable times", () => {
  const stats = { birthtime: new Date(0), ctime: new Date(0), mtime: new Date(0) };
  const date = getBirthtimeFallback(stats, "backup_2026-12-02 10-30-00.json");
  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMinutes(), 30);
});

test("the streaming scan agrees with parsing, including tricky strings", async () => {
  const dir = tempDir();
  const file = path.join(dir, "scan.json");
  const data = [
    { jf_users: [{ Id: "1", Name: 'quote " brace { bracket [ \\', Extra: { nested: [1, { deep: true }] } }, { Id: "2" }] },
    { jf_libraries: [] },
    { jf_item_info: [{ Id: "x", Notes: "}]]}" }] },
  ];
  fs.writeFileSync(file, JSON.stringify(data));
  const scanned = await scanJsonBackup(file);
  assert.deepEqual(scanned, { tables: 3, rows: 3 });
  fs.writeFileSync(file, '{"not":"an array"}');
  assert.deepEqual(await scanJsonBackup(file), { tables: null, rows: null });
  fs.writeFileSync(file, "[{\"a\": [{\"b\":");
  assert.deepEqual(await scanJsonBackup(file), { tables: null, rows: null });
  fs.rmSync(dir, { recursive: true, force: true });
});

const { selectFilesToPrune, normalizeRetention, isSafetyCopy } = require("../utils/backup-files");

function file(name, type, daysAgo) {
  return { name, type, datecreated: new Date(Date.UTC(2026, 11, 10) - daysAgo * 86400000).toISOString() };
}

test("classifies Full backups and safety copies", () => {
  assert.equal(classifyBackupFile("backup_full_2026-12-02 10-00-00.dump"), "full");
  assert.equal(isSafetyCopy("pre-restore_2026-12-02 10-00-00.dump"), true);
  assert.equal(isSafetyCopy("backup_full_2026-12-02 10-00-00.dump"), false);
});

test("retention values are clamped and defaulted", () => {
  assert.deepEqual(normalizeRetention(undefined), { json: { keepLast: 5, keepDays: 0 }, full: { keepLast: 3, keepDays: 0 } });
  assert.deepEqual(normalizeRetention({ json: { keepLast: "2", keepDays: -4 }, full: { keepLast: 9999, keepDays: 30 } }), { json: { keepLast: 2, keepDays: 0 }, full: { keepLast: 365, keepDays: 30 } });
});

test("keeps the newest N of each type separately", () => {
  const files = [file("a.json", "json", 1), file("b.json", "json", 2), file("c.json", "json", 3), file("x.dump", "full", 1), file("y.dump", "full", 2)];
  const doomed = selectFilesToPrune(files, { json: { keepLast: 2 }, full: { keepLast: 1 } }, Date.UTC(2026, 11, 10)).map((f) => f.name).sort();
  assert.deepEqual(doomed, ["c.json", "y.dump"]);
});

test("removes files older than the age limit but never the newest of a type", () => {
  const files = [file("a.json", "json", 40), file("b.json", "json", 50), file("x.dump", "full", 5), file("y.dump", "full", 45)];
  const doomed = selectFilesToPrune(files, { json: { keepLast: 0, keepDays: 30 }, full: { keepLast: 0, keepDays: 30 } }, Date.UTC(2026, 11, 10)).map((f) => f.name).sort();
  assert.deepEqual(doomed, ["b.json", "y.dump"]);
});

test("safety copies are pruned on their own, keeping the two newest", () => {
  const files = [file("pre-restore_1.dump", "full", 3), file("pre-restore_2.dump", "full", 2), file("pre-restore_3.dump", "full", 1), file("x.dump", "full", 9)];
  const doomed = selectFilesToPrune(files, { full: { keepLast: 1 } }, Date.UTC(2026, 11, 10)).map((f) => f.name);
  assert.deepEqual(doomed, ["pre-restore_1.dump"]);
});
