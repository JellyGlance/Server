// A backup is only known to be good once it has been restored. This restores the newest Database or
// Full backup into a throwaway database, checks what came back, and drops it again. The live database
// is never touched. Runs weekly in the background (not where automation is switched off) and on demand
// from the Backups page; the last result is kept in settings (BackupVerification) and shown on the
// Backups and Health pages.
const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const SETTINGS_KEY = "BackupVerification";
const EVERY_MS = 7 * 24 * 60 * 60 * 1000;
let running = false;

function defaultDeps() {
  const full = require("./full-backup");
  const { listBackupFiles, isSafetyCopy } = require("../utils/backup-files");
  const admin = require("./admin-history");
  return {
    now: () => new Date(),
    backupDir: require("../utils/storage-paths").getBackupDir(),
    listFiles: (dir) => listBackupFiles(dir).filter((file) => ["database", "full"].includes(file.type) && !isSafetyCopy(file.name)),
    full,
    getSettings: () => admin.getSettings(),
    mergeSettings: (patch) => admin.mergeSettings(patch),
    connect: async (database) => {
      const params = full.connectionParams({ database });
      const client = new Client({ host: params.host, port: Number(params.port), user: params.user, password: params.password, database: params.database });
      await client.connect();
      return client;
    },
  };
}

function newest(files) {
  return [...files].sort((a, b) => new Date(b.datecreated || 0) - new Date(a.datecreated || 0))[0] || null;
}

// Restores `file` into a scratch database and reports { ok, file, tables, expectedTables, hasConfig, error }.
async function verifyFile(file, deps) {
  const scratch = `jg_verify_${Date.now().toString(36)}`;
  const filePath = path.join(deps.backupDir, file.name);
  const result = { file: file.name, type: file.type, ok: false, tables: null, expectedTables: null, hasConfig: false, error: null };
  let tempDir = null;
  const admin = await deps.connect();
  try {
    try {
      await admin.query(`CREATE DATABASE "${scratch}"`);
    } catch (error) {
      result.error = /permission denied/i.test(error.message)
        ? "The database user cannot create a scratch database to test in (it needs CREATEDB)."
        : `Could not create a scratch database: ${error.message}`;
      return result;
    }
    let dumpPath = filePath;
    if (deps.full.isZip(filePath)) {
      tempDir = deps.full.tempDirFor(deps.backupDir);
      dumpPath = (await require("./backup-zip").extractVerified(filePath, tempDir)).dumpPath;
    }
    const info = await deps.full.inspectDump(dumpPath, { force: true });
    if (!info.ok) {
      result.error = info.error || "The backup could not be read";
      return result;
    }
    result.expectedTables = info.tables ?? null;
    const capabilities = await deps.full.getCapabilities();
    const restored = await deps.full.restoreInTransaction(dumpPath, deps.full.connectionParams({ database: scratch }), { serverMajor: capabilities.serverMajor });
    if (!restored.ok) {
      result.error = `The restore failed: ${deps.full.summariseSqlError(restored.stderr)}`;
      return result;
    }
    const check = await deps.connect(scratch);
    try {
      const tables = await check.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'");
      result.tables = tables.rows[0].n;
      const config = await check.query("SELECT COUNT(*)::int AS n FROM app_config").catch(() => ({ rows: [{ n: 0 }] }));
      result.hasConfig = config.rows[0].n > 0;
    } finally {
      await check.end().catch(() => {});
    }
    if (result.expectedTables != null && result.tables < result.expectedTables) {
      result.error = `Only ${result.tables} of ${result.expectedTables} tables came back`;
    } else if (!result.hasConfig) {
      result.error = "The restored database has no app settings row";
    } else {
      result.ok = true;
    }
    return result;
  } catch (error) {
    result.error = error.message;
    return result;
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    await admin.query(`DROP DATABASE IF EXISTS "${scratch}"`).catch(() => {});
    await admin.end().catch(() => {});
  }
}

// Verifies the newest Database or Full backup now and records the result.
async function verifyLatest(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  if (running) return { ok: false, error: "A restore test is already running", busy: true };
  running = true;
  const startedAt = deps.now();
  try {
    const capabilities = await deps.full.getCapabilities();
    let record;
    if (!capabilities.available) {
      record = { ok: null, file: null, error: `Database tools are not available here (${capabilities.reason})` };
    } else {
      const file = newest(deps.listFiles(deps.backupDir));
      record = file ? await verifyFile(file, deps) : { ok: null, file: null, error: "There is no Database or Full backup to test yet" };
    }
    record = { ...record, at: startedAt.toISOString(), durationMs: deps.now() - startedAt };
    await deps.mergeSettings({ [SETTINGS_KEY]: record });
    if (record.ok === false) console.warn(`[BACKUP] Restore test of ${record.file} failed: ${record.error}`);
    return record;
  } finally {
    running = false;
  }
}

// Background: once a week, unless automation is switched off.
async function maybeVerify(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  if (process.env.JG_DISABLE_SERVER_AUTOMATION === "1") return null;
  const last = (await deps.getSettings().catch(() => ({})))?.[SETTINGS_KEY];
  if (last?.at && deps.now() - new Date(last.at) < EVERY_MS) return null;
  return verifyLatest(overrides);
}

async function lastResult() {
  const settings = await require("./admin-history").getSettings().catch(() => ({}));
  return settings?.[SETTINGS_KEY] || null;
}

module.exports = { verifyLatest, maybeVerify, lastResult, SETTINGS_KEY, EVERY_MS };
