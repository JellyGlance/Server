const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { parseDumpHeader, countDumpTables, parseMigrationNames, parseToolVersion, assessCompatibility, localMigrationNames, timestampName, inspectDump } = require("../classes/full-backup");

const LISTING = `;
; Archive created at 2026-12-02 19:00:00 UTC
;     dbname: jellyglance
;     TOC Entries: 412
;     Compression: gzip
;     Dump Version: 1.16-0
;     Format: CUSTOM
;     Integer: 4 bytes
;     Offset: 8 bytes
; Dumped from database version: 16.16 (Debian 16.16-1.pgdg12+1)
; Dumped by pg_dump version: 18.1 (Debian 18.1-1.pgdg12+2)
;
;
; Selected TOC Entries:
;
5; 2615 2200 SCHEMA - public pg_database_owner
220; 1259 16400 TABLE public app_config postgres
3501; 0 16400 TABLE DATA public app_config postgres
3502; 0 16410 TABLE DATA public jf_users postgres
3503; 0 16420 TABLE DATA public knex_migrations postgres
`;

test("reads the header of a pg_restore listing", () => {
  const header = parseDumpHeader(LISTING);
  assert.equal(header.database, "jellyglance");
  assert.equal(header.serverVersion, "16.16");
  assert.equal(header.serverMajor, 16);
  assert.equal(header.pgDumpVersion, "18.1");
  assert.equal(header.pgDumpMajor, 18);
  assert.equal(header.tocEntries, 412);
  assert.equal(header.createdAt, "2026-12-02 19:00:00 UTC");
  assert.equal(countDumpTables(LISTING), 3);
});

test("reads tool versions", () => {
  assert.deepEqual(parseToolVersion("pg_dump (PostgreSQL) 18.1 (Debian 18.1-1.pgdg12+2)"), { version: "18.1", major: 18 });
  assert.equal(parseToolVersion("nothing"), null);
});

test("reads migration names from a COPY block", () => {
  const text = "--\n-- Data for Name: knex_migrations\n--\nCOPY public.knex_migrations (id, name, batch, migration_time) FROM stdin;\n1\t001_a.js\t1\t2026-01-01\n2\t002_b.js\t1\t2026-01-01\n\\.\n";
  assert.deepEqual(parseMigrationNames(text), ["001_a.js", "002_b.js"]);
  assert.equal(parseMigrationNames("-- nothing here"), null);
});

const base = { ok: true, serverMajor: 16, pgDumpMajor: 18, migrations: ["001_a.js", "002_b.js"] };
const here = { restoreMajor: 18, serverMajor: 16, localMigrations: ["001_a.js", "002_b.js"] };

test("a matching backup is compatible without warnings", () => {
  assert.deepEqual(assessCompatibility(base, here), { ok: true, blockers: [], warnings: [], details: { pendingMigrations: 0, unknownMigrations: 0 } });
});

test("a backup from a newer app is blocked", () => {
  const result = assessCompatibility({ ...base, migrations: ["001_a.js", "002_b.js", "003_c.js"] }, here);
  assert.equal(result.ok, false);
  assert.deepEqual(result.blockers, ["newer-app"]);
  assert.equal(result.details.unknownMigrations, 1);
});

test("a backup from an older app is allowed with a warning", () => {
  const result = assessCompatibility({ ...base, migrations: ["001_a.js"] }, here);
  assert.equal(result.ok, true);
  assert.deepEqual(result.warnings, ["older-app"]);
  assert.equal(result.details.pendingMigrations, 1);
});

test("a dump from a newer PostgreSQL server is blocked, an older one is a warning", () => {
  assert.deepEqual(assessCompatibility({ ...base, serverMajor: 17 }, here).blockers, ["newer-server"]);
  const older = assessCompatibility({ ...base, serverMajor: 14 }, here);
  assert.equal(older.ok, true);
  assert.deepEqual(older.warnings, ["older-server"]);
});

test("a dump made by a newer pg_dump than the local pg_restore is blocked", () => {
  assert.deepEqual(assessCompatibility({ ...base, pgDumpMajor: 19 }, here).blockers, ["newer-archive"]);
});

test("missing tools, unreadable files and other databases are blocked", () => {
  assert.ok(assessCompatibility(base, { ...here, restoreMajor: null }).blockers.includes("tools-missing"));
  assert.deepEqual(assessCompatibility({ ok: false, code: "not-a-dump" }, here).blockers, ["unreadable"]);
  assert.deepEqual(assessCompatibility({ ok: false, code: "unsupported-archive" }, here).blockers, ["newer-archive"]);
  assert.deepEqual(assessCompatibility({ ...base, migrations: null }, here).blockers, ["not-jellyglance"]);
});

test("local migrations are listed and file names are stable", () => {
  const names = localMigrationNames();
  assert.ok(names.length > 100);
  assert.ok(names.every((name) => name.endsWith(".js")));
  assert.equal(timestampName("backup_full", new Date(2026, 11, 2, 9, 5, 7)), "backup_full_2026-12-02 09-05-07.dump");
});

test("a file that is not a dump is rejected before any tool runs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-dump-"));
  const file = path.join(dir, "fake.dump");
  fs.writeFileSync(file, "this is not a dump");
  const info = await inspectDump(file);
  assert.equal(info.ok, false);
  assert.equal(info.code, "not-a-dump");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the transaction_timeout line is dropped from the restore script", () => {
  const { stripTransactionTimeout } = require("../classes/full-backup");
  const script = Buffer.from("SET lock_timeout = 0;\nSET transaction_timeout = 0;\nSET client_encoding = 'UTF8';\n");
  assert.equal(stripTransactionTimeout(script).toString(), "SET lock_timeout = 0;\nSET client_encoding = 'UTF8';\n");
  assert.equal(stripTransactionTimeout(Buffer.from("SELECT 1;\n")).toString(), "SELECT 1;\n");
});

test("restore errors are summarised from the ERROR and DETAIL lines", () => {
  const { summariseSqlError } = require("../classes/full-backup");
  const text = "psql:<stdin>:99: ERROR:  cannot drop table app_config because other objects depend on it\nDETAIL:  view zz depends on table app_config\nHINT:  Use DROP ... CASCADE";
  assert.equal(summariseSqlError(text), "psql:<stdin>:99: ERROR:  cannot drop table app_config because other objects depend on it DETAIL:  view zz depends on table app_config");
  assert.equal(summariseSqlError(""), "unknown error");
});
