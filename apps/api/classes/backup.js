const { Pool } = require("pg");
const fs = require("fs");
const zlib = require("zlib");
const path = require("path");
const configClass = require("./config");

const dayjs = require("dayjs");
const Logging = require("./logging");
const { getBackupDir } = require("../utils/storage-paths");
const { uploadBackupRemote } = require("./command-center");

const taskstate = require("../logging/taskstate");
const { tables } = require("../global/backup_tables");
const {
  classifyBackupFile,
  listBackupFiles,
  selectFilesToPrune,
} = require("../utils/backup-files");
const scheduleList = require("./backup-schedule-list");
const { createDatabaseDump, createFullZipBackup } = require("./full-backup");

// Database connection parameters
const postgresUser = process.env.POSTGRES_USER;
const postgresPassword = process.env.POSTGRES_PASSWORD;
const postgresIp = process.env.POSTGRES_IP;
const postgresPort = process.env.POSTGRES_PORT;
const postgresDatabase = process.env.POSTGRES_DB || "jellyglance";

function checkFolderWritePermission(folderPath) {
  try {
    const testFile = `${folderPath}/.writableTest`;
    fs.writeFileSync(testFile, "");
    fs.unlinkSync(testFile);
    return true;
  } catch (error) {
    return false;
  }
}
const BACKUP_TYPES = ["json", "database", "full", "settings"];
const TYPE_LABELS = { json: "JSON", database: "Database", full: "Full", settings: "Settings" };

function normalizeBackupType(type) {
  const value = String(type || "json").toLowerCase();
  return BACKUP_TYPES.includes(value) ? value : "json";
}

function failRun(refLog, message) {
  refLog.logData.push({ color: "red", Message: `Backup Failed: ${message}` });
  refLog.logData.push({ color: "red", Message: "Backup Failed with errors" });
}

// Deletes files beyond the retention rules and returns how many were removed. Backups made by a schedule that has its
// own retention follow that schedule's rule; everything else follows the per-type rules.
function selectPruneVictims(files, retention, { origins = {}, schedules = [], now = Date.now() } = {}) {
  const governed = scheduleList.governedNames(files, origins, schedules);
  const byName = new Map();
  for (const file of [...scheduleList.selectScheduleVictims(files, origins, schedules), ...selectFilesToPrune(files, retention, now, governed)]) {
    byName.set(file.name, file);
  }
  return [...byName.values()];
}

// What the next run would delete: the same rules, with the run's own new backup counted in (it is what
// pushes the oldest file of its type out). next: { type, scheduleId } of the next scheduled run, if any.
function previewPrune(directoryPath, retention, { origins = {}, schedules = [], next = null, now = Date.now() } = {}) {
  const files = listBackupFiles(directoryPath);
  const placeholder = "\u0000next-run";
  const withNext = next?.type ? [...files, { name: placeholder, type: next.type, datecreated: new Date(now).toISOString() }] : files;
  const withOrigin = next?.scheduleId ? { ...origins, [placeholder]: { scheduleId: next.scheduleId } } : origins;
  return selectPruneVictims(withNext, retention, { origins: withOrigin, schedules, now })
    .filter((file) => file.name !== placeholder)
    .map((file) => ({ name: file.name, type: file.type, size: file.size, datecreated: file.datecreated }));
}

function pruneBackups(directoryPath, retention, refLog, { origins = {}, schedules = [] } = {}) {
  const files = listBackupFiles(directoryPath);
  const doomed = selectPruneVictims(files, retention, { origins, schedules });
  for (const file of doomed) {
    const target = path.join(directoryPath, file.name);
    fs.unlinkSync(target);
    refLog.logData.push({
      color: "yellow",
      Message: `${target} has been deleted.`,
    });
  }
  refLog.logData.push({
    color: "lawngreen",
    Message: doomed.length + " backups removed.",
  });
  return doomed.length;
}

async function createJsonBackup({ config, backuppath, refLog }) {
  const startedAt = Date.now();
  const pool = new Pool({
    user: postgresUser,
    password: postgresPassword,
    host: postgresIp,
    port: postgresPort,
    database: postgresDatabase,
  });
  try {
    const ExcludedTables = (config.settings?.ExcludedTables || []).filter(
      (table) => table !== "app_config",
    );
    const filteredTables = tables.filter(
      (table) =>
        table.value === "app_config" || !ExcludedTables.includes(table.value),
    );
    if (filteredTables.length === 0) {
      throw new Error("No tables to backup");
    }
    const filePath = path.join(
      backuppath,
      `backup_${dayjs().format("YYYY-MM-DD HH-mm-ss")}.json.gz`,
    );
    refLog.logData.push({
      color: "yellow",
      Message: "Begin Backup " + filePath,
    });
    // Compact JSON, gzip compressed as it is written. The format is the same array of {table: rows} as before.
    const gzip = zlib.createGzip({ level: 6 });
    const partialPath = `${filePath}.partial`;
    const out = fs.createWriteStream(partialPath, { flags: "w", mode: 0o600 });
    const finished = new Promise((resolve, reject) => {
      out.on("finish", resolve);
      out.on("error", reject);
      gzip.on("error", reject);
    });
    finished.catch(() => {});
    gzip.pipe(out);
    const write = (text) =>
      gzip.write(text)
        ? Promise.resolve()
        : new Promise((resolve) => gzip.once("drain", resolve));
    try {
      await write("[");
      let first = true;
      for (const table of filteredTables) {
        const { rows } = await pool.query(`SELECT * FROM ${table.value}`);
        refLog.logData.push({
          color: "dodgerblue",
          Message: `Saving ${rows.length} rows for table ${table.value}`,
        });
        await write(`${first ? "" : ","}{${JSON.stringify(table.value)}:[`);
        first = false;
        for (let i = 0; i < rows.length; i += 500) {
          await write(
            (i ? "," : "") +
              rows
                .slice(i, i + 500)
                .map((row) => JSON.stringify(row))
                .join(","),
          );
        }
        await write("]}");
      }
      await write("]");
      gzip.end();
      await finished;
      fs.renameSync(partialPath, filePath);
    } catch (error) {
      gzip.destroy();
      out.destroy();
      fs.rmSync(partialPath, { force: true });
      throw error;
    }
    return {
      type: "json",
      name: path.basename(filePath),
      path: filePath,
      size: fs.statSync(filePath).size,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await pool.end();
  }
}

async function createDatabaseBackup({ backuppath, refLog }) {
  const result = await createDatabaseDump({
    dir: backuppath,
    log: (message) =>
      refLog.logData.push({ color: "yellow", Message: message }),
  });
  return {
    type: "database",
    name: result.name,
    path: result.path,
    size: result.size,
    durationMs: result.durationMs,
  };
}

async function createFullBackupFile({ backuppath, refLog }) {
  const result = await createFullZipBackup({
    dir: backuppath,
    log: (message) =>
      refLog.logData.push({ color: "yellow", Message: message }),
  });
  return {
    type: "full",
    name: result.name,
    path: result.path,
    size: result.size,
    durationMs: result.durationMs,
  };
}

// A passphrase-protected settings file. The passphrase comes from the request (manual backups) or
// JG_SETTINGS_PASSPHRASE (schedules and Full backups); it is never stored by JellyGlance.
async function createSettingsBackup({ backuppath, passphrase, refLog }) {
  if (!passphrase) throw new Error("A settings backup needs a passphrase (or JG_SETTINGS_PASSPHRASE on the server).");
  const startedAt = Date.now();
  const settingsBundle = require("./settings-bundle");
  const { timestampName } = require("./full-backup");
  const client = await require("../db").pool.connect();
  let file;
  try {
    file = await settingsBundle.exportFromDatabase(client, passphrase, { appVersion: require("../package.json").version });
  } finally {
    client.release();
  }
  const name = timestampName("backup_settings", new Date(), settingsBundle.EXTENSION);
  const target = path.join(backuppath, name);
  fs.writeFileSync(`${target}.partial`, JSON.stringify(file, null, 2), { mode: 0o600 });
  fs.renameSync(`${target}.partial`, target);
  refLog.logData.push({ color: "yellow", Message: `Settings: ${file.summary.settings.length} sections, ${Object.keys(file.summary.tables).length} tables, ${file.summary.secrets} saved keys` });
  return { type: "settings", name, path: target, size: fs.statSync(target).size, durationMs: Date.now() - startedAt };
}

// Backup function. options.type is "json" (default), "database" or "full". Resolves to a summary the caller can report.
async function backup(refLog, options = {}) {
  const type = normalizeBackupType(options.type);
  const startedAt = Date.now();
  const summary = {
    ok: true,
    type,
    trigger: options.trigger || null,
    scheduleId: options.scheduleId || null,
    scheduleName: options.scheduleName || null,
    files: [],
    removed: 0,
    error: null,
    durationMs: 0,
  };
  const config = await new configClass().getConfig();

  if (config.error) {
    failRun(refLog, "Failed to get config");
    await Logging.updateLog(refLog.uuid, refLog.logData, taskstate.FAILED);
    return { ...summary, ok: false, error: "Failed to get config" };
  }

  refLog.logData.push({
    color: "lawngreen",
    Message: `Starting ${TYPE_LABELS[type]} Backup`,
  });

  const backuppath = getBackupDir();
  try {
    if (!fs.existsSync(backuppath)) {
      fs.mkdirSync(backuppath, { recursive: true });
    }
    if (!checkFolderWritePermission(backuppath)) {
      throw new Error("No write permissions for the folder: " + backuppath);
    }
  } catch (error) {
    failRun(refLog, error.message);
    await Logging.updateLog(refLog.uuid, refLog.logData, taskstate.FAILED);
    return {
      ...summary,
      ok: false,
      error: error.message,
      durationMs: Date.now() - startedAt,
    };
  }

  // A Full backup also writes a settings file when the server has a settings passphrase, so moving
  // to a new server never depends on JWT_SECRET.
  const envPassphrase = process.env.JG_SETTINGS_PASSPHRASE || "";
  const wanted = type === "full" && envPassphrase ? ["full", "settings"] : [type];
  const errors = [];
  const made = {};
  for (const kind of wanted) {
    try {
      const created =
        kind === "json"
          ? await createJsonBackup({ config, backuppath, refLog })
          : kind === "database"
            ? await createDatabaseBackup({ backuppath, refLog })
            : kind === "settings"
              ? await createSettingsBackup({ backuppath, passphrase: options.passphrase || envPassphrase, refLog })
              : await createFullBackupFile({ backuppath, refLog });
      refLog.logData.push({
        color: "lawngreen",
        Message: `${TYPE_LABELS[kind]} backup complete (${created.name})`,
      });
      const copy =
        options.offbox === false
          ? { skipped: true }
          : await uploadBackupRemote(created.path, refLog, options.locations ?? null);
      Object.assign(made, scheduleList.recordOrigin({}, created.name, { scheduleId: options.scheduleId, scheduleName: options.scheduleName, trigger: options.trigger }));
      summary.files.push({
        type: created.type,
        name: created.name,
        size: created.size,
        durationMs: created.durationMs,
        offbox: copy,
      });
    } catch (error) {
      console.log(error);
      errors.push(`${TYPE_LABELS[kind]} backup: ${error.message}`);
      failRun(refLog, error.message);
    }
  }

  try {
    refLog.logData.push({
      color: "dodgerblue",
      Message: "Removing old backups",
    });
    // Schedules and the record of who made what are read fresh: they may have changed since the run started.
    const admin = require("./admin-history");
    const fresh = (await admin.getSettings().catch(() => null)) || config.settings || {};
    const origins = { ...(fresh.BackupOrigins || {}), ...made };
    summary.removed = pruneBackups(
      backuppath,
      config.settings?.BackupRetention,
      refLog,
      { origins, schedules: Array.isArray(fresh.BackupSchedules) ? fresh.BackupSchedules : [] },
    );
    // Remember which schedule made each backup that is still there.
    const remaining = fs.readdirSync(backuppath).filter((name) => classifyBackupFile(name));
    await admin.updateSettings((stored) => {
      stored.BackupOrigins = scheduleList.tidyOrigins({ ...(stored.BackupOrigins || {}), ...made }, remaining);
    });
  } catch (error) {
    console.log(error);
    refLog.logData.push({
      color: "orange",
      Message: `Removing old backups failed: ${error.message}`,
    });
  }

  summary.durationMs = Date.now() - startedAt;
  if (errors.length) {
    summary.ok = false;
    summary.error = errors.join("; ");
    await Logging.updateLog(refLog.uuid, refLog.logData, taskstate.FAILED);
  }
  return summary;
}

module.exports = backup;
module.exports.normalizeBackupType = normalizeBackupType;
module.exports.pruneBackups = pruneBackups;
module.exports.previewPrune = previewPrune;
module.exports.createSettingsBackup = createSettingsBackup;
