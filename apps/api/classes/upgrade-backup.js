// A database safety copy taken when the server starts on a new version, before its migrations run.
// It is a "pre-upgrade" safety copy (see utils/backup-files): listed under Safety copies, restorable
// like any database backup, and kept out of the normal retention (the newest two are kept).
//
// The last started version is kept in a small file in the config folder, not in the database, so it
// can be read before the schema exists and is never part of what a restore puts back.
// Nothing here stops the server from starting: a failed copy is logged and shown on the Backups page.
const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

const STATE_FILE = "last-started-version.json";

function defaultDeps() {
  const storage = require("../utils/storage-paths");
  return {
    version: require("../package.json").version,
    env: process.env,
    configDir: storage.getConfigDir(),
    backupDir: storage.getBackupDir(),
    now: () => new Date(),
    hasExistingSchema,
    createDump: (options) => require("./full-backup").createDatabaseDump(options),
    log: (...args) => console.log("[UPGRADE]", ...args),
  };
}

function statePath(configDir) {
  return path.join(configDir, STATE_FILE);
}

function readState(configDir) {
  try {
    return JSON.parse(fs.readFileSync(statePath(configDir), "utf8"));
  } catch {
    return null;
  }
}

function writeState(configDir, state) {
  fs.mkdirSync(configDir, { recursive: true });
  const target = statePath(configDir);
  fs.writeFileSync(`${target}.partial`, JSON.stringify(state, null, 2));
  fs.renameSync(`${target}.partial`, target);
}

// An install that already has tables (as opposed to a brand new, empty database).
async function hasExistingSchema() {
  const client = new Client({
    host: process.env.POSTGRES_IP,
    port: Number(process.env.POSTGRES_PORT || 5432),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD ?? "",
    database: process.env.POSTGRES_DB || "jellyglance",
    ssl: process.env.POSTGRES_SSL_ENABLED === "true" ? { rejectUnauthorized: process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED !== "false" } : undefined,
  });
  await client.connect();
  try {
    const result = await client.query("SELECT to_regclass('public.knex_migrations') IS NOT NULL AS present");
    return Boolean(result.rows[0]?.present);
  } finally {
    await client.end().catch(() => {});
  }
}

// Runs before the migrations. Returns what happened, for afterMigrations and the Backups page.
async function beforeMigrations(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  const previous = readState(deps.configDir);
  const from = previous?.version || null;
  if (from === deps.version) return { upgraded: false, version: deps.version, previous };

  const event = { upgraded: true, from, to: deps.version, at: deps.now().toISOString(), backup: null, error: null, skipped: null };
  if (deps.env.JG_UPGRADE_BACKUP === "0") {
    event.skipped = "switched-off";
    deps.log("Started a new version; the safety copy is switched off (JG_UPGRADE_BACKUP=0).");
    return { ...event, previous };
  }
  try {
    if (!from && !(await deps.hasExistingSchema())) {
      // A new install: nothing to protect yet.
      return { upgraded: false, version: deps.version, previous, fresh: true };
    }
    deps.log(`Starting ${deps.version}${from ? ` (was ${from})` : ""}: saving a database safety copy before migrations.`);
    const made = await deps.createDump({ dir: deps.backupDir, prefix: "pre-upgrade", now: deps.now() });
    event.backup = { name: made.name, size: made.size };
    deps.log(`Safety copy saved as ${made.name}.`);
  } catch (error) {
    event.error = error?.message || String(error);
    deps.log(`Could not save the safety copy (${event.error}). Starting anyway; take a backup by hand before relying on this version.`);
  }
  return { ...event, previous };
}

// Called once the migrations succeeded: remembers this version, and the upgrade for the Backups page.
function afterMigrations(result, overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  if (!result || (!result.upgraded && !result.fresh && result.previous)) return;
  const lastUpgrade = result.upgraded
    ? { from: result.from, to: result.to, at: result.at, backup: result.backup, error: result.error, skipped: result.skipped }
    : result.previous?.lastUpgrade || null;
  try {
    writeState(deps.configDir, { version: deps.version, startedAt: deps.now().toISOString(), lastUpgrade });
  } catch (error) {
    deps.log(`Could not record the started version: ${error.message}`);
  }
}

// What the Backups page shows about the most recent upgrade.
function lastUpgrade(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  return readState(deps.configDir)?.lastUpgrade || null;
}

// After the pre-upgrade copy has been restored: the database is the previous version's again, so the
// record goes back to that version. Starting the new version later is then a fresh upgrade (with a
// fresh safety copy); starting the previous version is a normal start.
function markRolledBack(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  const state = readState(deps.configDir) || {};
  const upgrade = state.lastUpgrade || {};
  writeState(deps.configDir, {
    version: upgrade.from || "before-upgrade",
    startedAt: state.startedAt || null,
    lastUpgrade: { ...upgrade, rolledBackAt: deps.now().toISOString() },
  });
}

module.exports = { beforeMigrations, afterMigrations, lastUpgrade, markRolledBack, STATE_FILE };
