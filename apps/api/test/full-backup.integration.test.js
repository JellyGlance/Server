// Needs a PostgreSQL server, pg_dump, pg_restore and psql. Skipped unless JG_FULLBACKUP_TEST=1.
// Uses two disposable databases named by POSTGRES_DB (source) and JG_FULLBACKUP_TEST_TARGET (restore target);
// the target is created and dropped by the test. Never point it at a database you care about.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Client } = require("pg");

const enabled = process.env.JG_FULLBACKUP_TEST === "1";
const target = process.env.JG_FULLBACKUP_TEST_TARGET || "jg_fullbackup_test";

function client(database) {
  return new Client({ host: process.env.POSTGRES_IP, port: Number(process.env.POSTGRES_PORT || 5432), user: process.env.POSTGRES_USER, password: process.env.POSTGRES_PASSWORD, database });
}

async function tableCounts(database) {
  const c = client(database);
  await c.connect();
  try {
    const { rows } = await c.query("select tablename from pg_tables where schemaname='public' order by 1");
    const out = {};
    for (const row of rows) out[row.tablename] = Number((await c.query(`select count(*) from "${row.tablename}"`)).rows[0].count);
    return out;
  } finally {
    await c.end();
  }
}

test("full backup round trip into a throwaway database", { skip: !enabled }, async () => {
  const fb = require("../classes/full-backup");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-full-"));
  const admin = client("postgres");
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${target}"`);
  await admin.query(`CREATE DATABASE "${target}"`);
  try {
    const created = await fb.createDatabaseDump({ dir });
    assert.ok(created.size > 0);
    const check = await fb.checkRestore(created.path);
    assert.equal(check.compat.ok, true, JSON.stringify(check.compat));

    await fb.restoreBackup(created.path, { dir, overrides: { database: target }, runMigrations: false });
    assert.deepEqual(await tableCounts(target), await tableCounts(process.env.POSTGRES_DB || "jellyglance"));
    assert.ok(fs.readdirSync(dir).some((name) => name.startsWith("pre-restore_")), "a safety copy is made first");

    // A failure part way through leaves the target as it was.
    const t = client(target);
    await t.connect();
    await t.query("CREATE VIEW zz_blocker AS SELECT * FROM app_config");
    await t.end();
    const before = await tableCounts(target);
    await assert.rejects(() => fb.restoreBackup(created.path, { dir, overrides: { database: target }, runMigrations: false }), (error) => error.code === "restore-failed");
    assert.deepEqual(await tableCounts(target), before);
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${target}"`);
    await admin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("full zip backup round trip into a throwaway database", { skip: !enabled }, async () => {
  const fb = require("../classes/full-backup");
  const zip = require("../classes/backup-zip");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-fullzip-"));
  const admin = client("postgres");
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${target}"`);
  await admin.query(`CREATE DATABASE "${target}"`);
  try {
    const created = await fb.createFullZipBackup({ dir });
    assert.ok(created.name.endsWith(".zip"));
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith(".partial")), [], "no partial files are left behind");
    const info = await zip.inspectZip(created.path);
    assert.equal(info.ok, true);
    assert.ok(info.manifest.tables > 0);

    const check = await fb.checkRestore(created.path, {}, { dir });
    assert.equal(check.compat.ok, true, JSON.stringify(check.compat));

    await fb.restoreBackup(created.path, { dir, overrides: { database: target }, runMigrations: false });
    assert.deepEqual(await tableCounts(target), await tableCounts(process.env.POSTGRES_DB || "jellyglance"));
    assert.ok(fs.readdirSync(dir).some((name) => name.startsWith("pre-restore_")), "a safety copy is made first");
    assert.deepEqual(fs.readdirSync(dir).filter((name) => !name.startsWith("pre-restore_") && !name.endsWith(".zip")), [], "temporary extraction is cleaned up");

    // A damaged zip is refused and the target is untouched.
    const bytes = fs.readFileSync(created.path);
    const damaged = path.join(dir, "damaged.zip");
    fs.writeFileSync(damaged, bytes.subarray(0, Math.floor(bytes.length / 2)));
    const before = await tableCounts(target);
    const refused = await fb.checkRestore(damaged, {}, { dir });
    assert.equal(refused.compat.ok, false);
    await assert.rejects(() => fb.restoreBackup(damaged, { dir, overrides: { database: target }, runMigrations: false }));
    assert.deepEqual(await tableCounts(target), before);
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS "${target}"`);
    await admin.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
