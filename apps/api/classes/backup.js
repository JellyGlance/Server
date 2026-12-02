const { Pool } = require("pg");
const fs = require("fs");
const path = require("path");
const configClass = require("./config");

const dayjs = require("dayjs");
const Logging = require("./logging");
const { getBackupDir } = require("../utils/storage-paths");
const { uploadBackupRemote } = require("./command-center");

const taskstate = require("../logging/taskstate");
const { tables } = require("../global/backup_tables");
const { listBackupFiles, selectFilesToPrune } = require("../utils/backup-files");
const { createFullBackup } = require("./full-backup");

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
const BACKUP_TYPES = ["json", "full", "both"];

function normalizeBackupType(type) {
  const value = String(type || "json").toLowerCase();
  return BACKUP_TYPES.includes(value) ? value : "json";
}

function failRun(refLog, message) {
  refLog.logData.push({ color: "red", Message: `Backup Failed: ${message}` });
  refLog.logData.push({ color: "red", Message: "Backup Failed with errors" });
}

// Deletes files beyond the retention rules (per type) and returns how many were removed.
function pruneBackups(directoryPath, retention, refLog) {
  const files = listBackupFiles(directoryPath);
  const doomed = selectFilesToPrune(files, retention);
  for (const file of doomed) {
    const target = path.join(directoryPath, file.name);
    fs.unlinkSync(target);
    refLog.logData.push({ color: "yellow", Message: `${target} has been deleted.` });
  }
  refLog.logData.push({ color: "lawngreen", Message: doomed.length + " backups removed." });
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
    const ExcludedTables = (config.settings?.ExcludedTables || []).filter((table) => table !== "app_config");
    const filteredTables = tables.filter((table) => table.value === "app_config" || !ExcludedTables.includes(table.value));
    if (filteredTables.length === 0) {
      throw new Error("No tables to backup");
    }
    const filePath = path.join(backuppath, `backup_${dayjs().format("YYYY-MM-DD HH-mm-ss")}.json`);
    refLog.logData.push({ color: "yellow", Message: "Begin Backup " + filePath });
    const backupData = [];
    for (const table of filteredTables) {
      const { rows } = await pool.query(`SELECT * FROM ${table.value}`);
      refLog.logData.push({ color: "dodgerblue", Message: `Saving ${rows.length} rows for table ${table.value}` });
      backupData.push({ [table.value]: rows });
    }
    const stream = fs.createWriteStream(filePath, { flags: "a" });
    await new Promise((resolve, reject) => {
      stream.on("finish", resolve);
      stream.on("error", reject);
      stream.write(JSON.stringify(backupData, null, 2));
      stream.end();
    });
    return { type: "json", name: path.basename(filePath), path: filePath, size: fs.statSync(filePath).size, durationMs: Date.now() - startedAt };
  } finally {
    await pool.end();
  }
}

async function createFullDatabaseBackup({ backuppath, refLog }) {
  const result = await createFullBackup({ dir: backuppath, log: (message) => refLog.logData.push({ color: "yellow", Message: message }) });
  return { type: "full", name: result.name, path: result.path, size: result.size, durationMs: result.durationMs };
}

// Backup function. options.type is "json" (default), "full" or "both". Resolves to a summary the caller can report.
async function backup(refLog, options = {}) {
  const type = normalizeBackupType(options.type);
  const startedAt = Date.now();
  const summary = { ok: true, type, files: [], removed: 0, error: null, durationMs: 0 };
  const config = await new configClass().getConfig();

  if (config.error) {
    failRun(refLog, "Failed to get config");
    await Logging.updateLog(refLog.uuid, refLog.logData, taskstate.FAILED);
    return { ...summary, ok: false, error: "Failed to get config" };
  }

  refLog.logData.push({ color: "lawngreen", Message: `Starting ${type === "both" ? "JSON and Full" : type === "full" ? "Full" : "JSON"} Backup` });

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
    return { ...summary, ok: false, error: error.message, durationMs: Date.now() - startedAt };
  }

  const wanted = type === "both" ? ["json", "full"] : [type];
  const errors = [];
  for (const kind of wanted) {
    try {
      const created = kind === "json" ? await createJsonBackup({ config, backuppath, refLog }) : await createFullDatabaseBackup({ backuppath, refLog });
      refLog.logData.push({ color: "lawngreen", Message: `${kind === "json" ? "JSON" : "Full"} backup complete (${created.name})` });
      const copy = options.offbox === false ? { skipped: true } : await uploadBackupRemote(created.path, refLog);
      summary.files.push({ type: created.type, name: created.name, size: created.size, durationMs: created.durationMs, offbox: copy });
    } catch (error) {
      console.log(error);
      errors.push(`${kind === "json" ? "JSON" : "Full"} backup: ${error.message}`);
      failRun(refLog, error.message);
    }
  }

  try {
    refLog.logData.push({ color: "dodgerblue", Message: "Removing old backups" });
    summary.removed = pruneBackups(backuppath, config.settings?.BackupRetention, refLog);
  } catch (error) {
    console.log(error);
    refLog.logData.push({ color: "orange", Message: `Removing old backups failed: ${error.message}` });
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
