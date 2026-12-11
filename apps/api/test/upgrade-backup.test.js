const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const upgrade = require("../classes/upgrade-backup");

function setup({ version = "1.4.4", schema = true, dump = null, env = {} } = {}) {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-upgrade-"));
  const calls = [];
  const deps = {
    version,
    env,
    configDir,
    backupDir: path.join(configDir, "backups"),
    now: () => new Date("2026-12-03T12:00:00Z"),
    hasExistingSchema: async () => schema,
    createDump: async (options) => {
      calls.push(options);
      if (dump instanceof Error) throw dump;
      return { name: "pre-upgrade_2026-12-03 12-00-00.dump", size: 1234 };
    },
    log: () => {},
  };
  return { deps, calls, configDir };
}

test("an existing install starting a new version gets a safety copy before migrations", async () => {
  const { deps, calls } = setup();
  const result = await upgrade.beforeMigrations(deps);
  assert.equal(result.upgraded, true);
  assert.equal(result.from, null, "1.4.3 kept no record, so the old version is unknown");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prefix, "pre-upgrade");
  upgrade.afterMigrations(result, deps);
  assert.deepEqual(upgrade.lastUpgrade(deps).backup, { name: "pre-upgrade_2026-12-03 12-00-00.dump", size: 1234 });

  // Next start on the same version: no new copy, the last upgrade stays visible.
  const again = await upgrade.beforeMigrations(deps);
  assert.equal(again.upgraded, false);
  upgrade.afterMigrations(again, deps);
  assert.equal(calls.length, 1);
  assert.equal(upgrade.lastUpgrade(deps).to, "1.4.4");

  // A later version records where it came from.
  const next = await upgrade.beforeMigrations({ ...deps, version: "1.4.5" });
  assert.equal(next.from, "1.4.4");
  assert.equal(calls.length, 2);
});

test("a brand new database is not backed up", async () => {
  const { deps, calls } = setup({ schema: false });
  const result = await upgrade.beforeMigrations(deps);
  assert.equal(result.upgraded, false);
  upgrade.afterMigrations(result, deps);
  assert.equal(calls.length, 0);
  assert.equal(upgrade.lastUpgrade(deps), null);
  assert.equal((await upgrade.beforeMigrations(deps)).upgraded, false, "the version is remembered");
});

test("a failed copy is recorded and never stops startup", async () => {
  const { deps } = setup({ dump: new Error("pg_dump missing") });
  const result = await upgrade.beforeMigrations(deps);
  assert.equal(result.error, "pg_dump missing");
  upgrade.afterMigrations(result, deps);
  assert.equal(upgrade.lastUpgrade(deps).error, "pg_dump missing");
});

test("JG_UPGRADE_BACKUP=0 skips the copy but still records the upgrade", async () => {
  const { deps, calls } = setup({ env: { JG_UPGRADE_BACKUP: "0" } });
  const result = await upgrade.beforeMigrations(deps);
  upgrade.afterMigrations(result, deps);
  assert.equal(calls.length, 0);
  assert.equal(upgrade.lastUpgrade(deps).skipped, "switched-off");
});

test("after a rollback the previous version starts normally and the new one is a fresh upgrade", async () => {
  const { deps } = setup();
  upgrade.afterMigrations(await upgrade.beforeMigrations({ ...deps, version: "1.4.3" }), { ...deps, version: "1.4.3" });
  const result = await upgrade.beforeMigrations({ ...deps, version: "1.4.4" });
  upgrade.afterMigrations(result, { ...deps, version: "1.4.4" });
  upgrade.markRolledBack(deps);
  assert.ok(upgrade.lastUpgrade(deps).rolledBackAt);
  assert.equal((await upgrade.beforeMigrations({ ...deps, version: "1.4.3" })).upgraded, false, "1.4.3 starts as itself");
  const again = await upgrade.beforeMigrations({ ...deps, version: "1.4.4" });
  assert.equal(again.upgraded, true);
  assert.equal(again.from, "1.4.3");
});
