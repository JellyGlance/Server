const express = require("express");
const { Pool } = require("pg");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { randomUUID, randomBytes, timingSafeEqual } = require("crypto");
const multer = require("multer");
const jwt = require("jsonwebtoken");

const Logging = require("../classes/logging");
const triggertype = require("../logging/triggertype");
const taskstate = require("../logging/taskstate");
const taskName = require("../logging/taskName");
const sanitizeFilename = require("../utils/sanitizer");
const { getBackupDir, getConfigDir } = require("../utils/storage-paths");
const { listBackupFiles, classifyBackupFile, normalizeRetention, isSafetyCopy, settleScans } = require("../utils/backup-files");
const backupRun = require("../classes/backup-run");
const scheduleList = require("../classes/backup-schedule-list");
const { verifyZip } = require("../classes/backup-zip");
// Saved-key recovery is Owner/Admin only, on top of the Settings permission the /backup mount checks.
const { requireAdminSettings } = require("../classes/route-guards");
const { uploadBackupRemote } = require("../classes/command-center");
const { store: locationStore } = require("../classes/backup-copy");
const backupLocations = require("../classes/backup-locations");
const fullBackup = require("../classes/full-backup");
const { getSettings, mergeSettings } = require("../classes/admin-history");
const { assertPathInside, safeJoin, fileRateLimit } = require("../utils/security");
const db = require("../db");
const { addAuditEntry } = require("../classes/admin-history");
const { tables } = require("../global/backup_tables");
const configClass = require("../classes/config");

const { sendUpdate } = require("../ws");

const { jsonActionTwin } = require("../utils/json-action");
const router = express.Router();
router.use(fileRateLimit);
const TaskManager = require("../classes/task-manager-singleton");
const TaskScheduler = require("../classes/task-scheduler-singleton");
const restorableTables = new Set(tables.map((table) => table.value));

// Database connection parameters
const postgresUser = process.env.POSTGRES_USER;
const postgresPassword = process.env.POSTGRES_PASSWORD;
const postgresIp = process.env.POSTGRES_IP;
const postgresPort = process.env.POSTGRES_PORT;
const postgresDatabase = process.env.POSTGRES_DB || "jellyglance";
const postgresSslRejectUnauthorized = process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED === undefined ? true : process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED === "true";
const jwtSecret = process.env.JWT_SECRET;

// Restore function

// baseDir is the only folder the file may come from: the backups folder for Settings restores,
// the first-run upload folder for setup restores.
function readFile(filePath, baseDir = getBackupDir()) {
  const safePath = assertPathInside(baseDir, filePath);
  return new Promise((resolve, reject) => {
    fs.readFile(safePath, (err, raw) => {
      if (err) {
        reject(err);
        return;
      }
      try {
        // .json.gz backups are recognised by the gzip header, whatever the file is called.
        const data = raw.length > 2 && raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw;
        resolve(JSON.parse(data.toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function quoteIdentifier(identifier) {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function getTableColumns(pool, tableName) {
  const { rows } = await pool.query(
    `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
      AND table_name = $1
    `,
    [tableName]
  );

  return new Set(rows.map((row) => row.column_name));
}

function getBackupTableEntry(table) {
  if (!table || typeof table !== "object" || Array.isArray(table)) {
    return null;
  }

  const keys = Object.keys(table);
  if (keys.length !== 1) {
    return null;
  }

  const tableName = keys[0];
  const data = table[tableName];

  if (!Array.isArray(data)) {
    return null;
  }

  return { tableName, data };
}

const RESTORE_BATCH_SIZE = Number(process.env.RESTORE_BATCH_SIZE || 500);

function normalizeRestoreValue(value) {
  return value && typeof value === "object" ? JSON.stringify(value) : value;
}

async function insertRestoreRows(pool, tableName, tableColumns, data, skippedColumns) {
  let restoredRows = 0;
  const validRows = [];
  const usedColumns = new Set();

  for (const row of data) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      continue;
    }

    const rowKeys = Object.keys(row);
    const filteredKeys = rowKeys.filter((key) => tableColumns.has(key));
    const ignoredKeys = rowKeys.filter((key) => !tableColumns.has(key));

    if (ignoredKeys.length > 0) {
      skippedColumns[tableName] = Array.from(new Set([...(skippedColumns[tableName] || []), ...ignoredKeys]));
    }

    if (filteredKeys.length === 0) {
      continue;
    }

    filteredKeys.forEach((key) => usedColumns.add(key));
    validRows.push(row);
  }

  if (validRows.length === 0) {
    return 0;
  }

  const keys = [...usedColumns].sort();
  const keyString = keys.map(quoteIdentifier).join(", ");
  // App config is a single-row table; always replace so auth/settings come back on restore.
  const conflictClause =
    tableName === "app_config"
      ? `ON CONFLICT ("ID") DO UPDATE SET ${keys
          .filter((key) => key !== "ID")
          .map((key) => `${quoteIdentifier(key)} = EXCLUDED.${quoteIdentifier(key)}`)
          .join(", ")}`
      : "ON CONFLICT DO NOTHING";

  for (let offset = 0; offset < validRows.length; offset += RESTORE_BATCH_SIZE) {
    const batch = validRows.slice(offset, offset + RESTORE_BATCH_SIZE);
    const values = [];
    let paramIndex = 1;
    const rowPlaceholders = batch.map((row) => {
      const placeholders = keys.map((key) => {
        values.push(Object.prototype.hasOwnProperty.call(row, key) ? normalizeRestoreValue(row[key]) : null);
        return `$${paramIndex++}`;
      });
      return `(${placeholders.join(", ")})`;
    });

    const query = `INSERT INTO ${quoteIdentifier(tableName)} (${keyString}) VALUES ${rowPlaceholders.join(", ")} ${conflictClause}`;
    const result = await pool.query(query, values);
    restoredRows += result.rowCount;
  }

  return restoredRows;
}

async function restore(file, refLog, options = {}) {
  const deferViewRefresh = options.deferViewRefresh === true;
  refLog.logData.push({ color: "lawngreen", Message: "Starting Restore" });
  refLog.logData.push({
    color: "yellow",
    Message: "Restoring from Backup: " + file,
  });

  let jsonData;

  try {
    jsonData = options.jsonData || (await readFile(file, options.baseDir));
  } catch (err) {
    refLog.logData.push({
      color: "red",
      Message: `Failed to read backup file`,
    });
    Logging.updateLog(refLog.uuid, refLog.logData, taskstate.FAILED);
    console.error(err);
    if (err instanceof SyntaxError) {
      throw new Error("Backup file is not valid JSON. Re-export the backup or upload a complete .json file.");
    }
    throw err;
  }

  // console.log(jsonData);
  if (!jsonData) {
    console.log("No Data");
    return;
  }

  if (!Array.isArray(jsonData)) {
    throw new Error("Backup file must be a JSON array of table exports");
  }

  const restoredTables = [];
  const skippedTables = [];
  const skippedColumns = {};
  let restoredRows = 0;

  const pool = new Pool({
    user: postgresUser,
    password: postgresPassword,
    host: postgresIp,
    port: postgresPort,
    database: postgresDatabase,
    ...(process.env.POSTGRES_SSL_ENABLED === "true"
      ? { ssl: { rejectUnauthorized: postgresSslRejectUnauthorized } }
      : {}),
  });

  try {
    for (let table of jsonData) {
      const tableEntry = getBackupTableEntry(table);

      if (!tableEntry) {
        refLog.logData.push({
          color: "yellow",
          Message: "Skipping invalid backup table entry",
        });
        continue;
      }

      const { data, tableName } = tableEntry;

      if (!restorableTables.has(tableName)) {
        skippedTables.push(tableName);
        refLog.logData.push({
          color: "yellow",
          key: tableName,
          Message: `Skipping unsupported table ${tableName}`,
        });
        continue;
      }

      const tableColumns = await getTableColumns(pool, tableName);
      restoredTables.push(tableName);
      refLog.logData.push({
        color: "dodgerblue",
        key: tableName,
        Message: `Restoring ${tableName} (${data.length.toLocaleString()} rows)`,
      });
      console.log(`[BACKUP] Restoring ${tableName} (${data.length.toLocaleString()} rows)...`);
      const tableStartedAt = Date.now();
      restoredRows += await insertRestoreRows(pool, tableName, tableColumns, data, skippedColumns);
      console.log(`[BACKUP] Finished ${tableName} in ${((Date.now() - tableStartedAt) / 1000).toFixed(1)}s`);
    }

    if (deferViewRefresh) {
      db.scheduleMaterializedViewRefreshes();
      refLog.logData.push({
        color: "yellow",
        Message: "Scheduled materialized view refresh in background",
      });
    } else {
      for (const view of db.materializedViews) {
        const refresh = await db.refreshMaterializedView(view);
        refLog.logData.push({
          color: refresh.Result === "SUCCESS" ? "lawngreen" : "red",
          Message: refresh.message,
        });
      }
    }

    if (!restoredTables.includes("app_config")) {
      refLog.logData.push({
        color: "yellow",
        Message: "Backup did not include app_config. Auth method was not restored — finish setup or re-save authentication.",
      });
      console.warn("[BACKUP] Restore finished without app_config; auth method was not restored");
    }

    refLog.logData.push({ color: "lawngreen", Message: "Restore Complete" });

    return {
      restoredRows,
      restoredTables,
      skippedTables,
      skippedColumns,
      refreshedViews: db.materializedViews,
    };
  } finally {
    await pool.end();
  }
}

function createPool() {
  return new Pool({
    user: postgresUser,
    password: postgresPassword,
    host: postgresIp,
    port: postgresPort,
    database: postgresDatabase,
    ...(process.env.POSTGRES_SSL_ENABLED === "true"
      ? { ssl: { rejectUnauthorized: postgresSslRejectUnauthorized } }
      : {}),
  });
}

async function clearRestorableTables(pool) {
  for (const tableName of restorableTables) {
    const columns = await getTableColumns(pool, tableName);
    if (!columns.size) continue;
    await pool.query(`TRUNCATE TABLE ${quoteIdentifier(tableName)} CASCADE`);
  }
}

async function assertFirstRunAvailable() {
  const config = await new configClass().getConfig();
  if (config.state != null && config.state >= 2) {
    const error = new Error("Setup is already complete. Sign in instead, or restore backups from Settings > Backups.");
    error.statusCode = 403;
    throw error;
  }
}

const firstRunRestoreStatus = {
  status: "idle",
  setupState: null,
  restoredRows: 0,
  error: null,
  updatedAt: null,
};

function setFirstRunRestoreStatus(nextStatus) {
  Object.assign(firstRunRestoreStatus, nextStatus, { updatedAt: new Date().toISOString() });
}

function getFirstRunRestoreStatusHandler(req, res) {
  res.json(firstRunRestoreStatus);
}

async function runFirstRunRestore(filePath) {
  const uuid = randomUUID();
  const refLog = { logData: [], uuid };
  Logging.insertLog(uuid, triggertype.Manual, taskName.restore);

  // Read and parse the upload before clearing anything, so an unreadable or invalid file leaves the
  // existing data in place.
  const jsonData = await readFile(filePath, getFirstRunTempDir());

  const pool = createPool();
  try {
    await clearRestorableTables(pool);
    refLog.logData.push({ color: "yellow", Message: "Cleared existing tables for first-run restore" });
  } finally {
    await pool.end();
  }

  try {
    const restoreResult = await restore(filePath, refLog, { deferViewRefresh: true, jsonData });
    Logging.updateLog(uuid, refLog.logData, taskstate.SUCCESS);
    const config = await new configClass().getConfig();
    return {
      ...restoreResult,
      setupState: config.state ?? 0,
      message: "Restore completed successfully",
    };
  } catch (error) {
    refLog.logData.push({ color: "red", Message: `Restore failed: ${error.message}` });
    Logging.updateLog(uuid, refLog.logData, taskstate.FAILED);
    throw error;
  }
}

// Route handler for backup endpoint
// A second request for the same type within this many seconds is treated as a double click.
const DUPLICATE_WINDOW_MS = 15000;
const lastManualStart = {};

const beginBackupAction = async (req, res) => {
  try {
    const requested = String(req.query.type || "json");
    if (!["json", "database", "full"].includes(requested)) {
      res.status(400).send("Unknown backup type");
      return;
    }
    const backupType = requested;
    if (backupType !== "json") {
      const capabilities = await fullBackup.getCapabilities();
      if (!capabilities.available) {
        res.status(400).send(`${backupType === "full" ? "Full" : "Database"} backups are not available on this server (${capabilities.reason}).`);
        return;
      }
    }
    if (Date.now() - (lastManualStart[backupType] || 0) < DUPLICATE_WINDOW_MS) {
      res.status(429).send("A backup of this type was just started. Wait a few seconds before starting another.");
      return;
    }
    const taskManager = new TaskManager().getInstance();
    const taskScheduler = new TaskScheduler().getInstance();
    const success = taskManager.addTask({
      task: taskManager.taskList.Backup,
      onComplete: async () => {
        console.log("Backup completed successfully");
        await taskScheduler.getTaskHistory();
        res.send("Backup completed successfully");
        sendUpdate("BackupTask", { type: "Success", message: "Manual Backup completed", triggerType: triggertype.Manual, taskName: taskName.backup });
      },
      onError: (error) => {
        console.error(error);
        res.status(500).send("Backup failed");
        sendUpdate("BackupTask", { type: "Error", message: "Error: Backup failed", triggerType: triggertype.Manual, taskName: taskName.backup });
      },
    });
    if (!success) {
      res.status(500).send("Backup already running");
      sendUpdate("BackupTask", { type: "Error", message: "Backup is already running", triggerType: triggertype.Manual, taskName: taskName.backup });
      return;
    }

    lastManualStart[backupType] = Date.now();
    // locations: "" copies nowhere, a comma list copies to those, absent copies to every enabled location.
    const locations = req.query.locations === undefined ? null : String(req.query.locations).split(",").map((id) => id.trim()).filter(Boolean);
    taskManager.startTask(taskManager.taskList.Backup, triggertype.Manual, { type: backupType, trigger: triggertype.Manual, locations, offbox: locations && locations.length === 0 ? false : undefined });
    sendUpdate("BackupTask", { type: "Start", message: `Manual ${backupType === "json" ? "" : backupType === "full" ? "Full " : "Database "}Backup started`, triggerType: triggertype.Manual, taskName: taskName.backup });
  } catch (error) {
    console.error(error);
    res.status(500).send("Backup failed");
  }
};
router.get("/beginBackup", beginBackupAction);
router.post("/beginBackup", jsonActionTwin(beginBackupAction));

router.get("/restore/:filename", async (req, res) => {
  const uuid = randomUUID();
  let refLog = { logData: [], uuid: uuid };

  try {
    Logging.insertLog(uuid, triggertype.Manual, taskName.restore);

    const filename = sanitizeFilename(req.params.filename);
    const filePath = path.join(getBackupDir(), filename);
    if (classifyBackupFile(filename) !== "json") {
      res.status(400).send("Database and Full backups are restored with the typed confirmation (restore-full), not this endpoint.");
      return;
    }

    const pool = createPool();
    try {
      await clearRestorableTables(pool);
      refLog.logData.push({ color: "yellow", Message: "Cleared existing tables before restore" });
    } finally {
      await pool.end();
    }

    const restoreResult = await restore(filePath, refLog, { deferViewRefresh: true });
    Logging.updateLog(uuid, refLog.logData, taskstate.SUCCESS);
    await addAuditEntry(req, "backup.restored", { filename, restoredRows: restoreResult?.restoredRows || 0 });

    const config = await new configClass().getConfig();
    res.json({
      message: "Restore completed successfully",
      setupState: config.state ?? 0,
      ...restoreResult,
    });
    sendUpdate("GeneralAlert", { type: "Success", message: "Restore completed successfully. Dashboard data refreshed.", triggerType: triggertype.Manual, taskName: taskName.restore });
    sendUpdate("BackupRestore", { type: "Success", message: "Restore completed successfully", triggerType: triggertype.Manual, taskName: taskName.restore, setupState: config.state ?? 0, ...restoreResult });
  } catch (error) {
    console.error(error);
    refLog.logData.push({ color: "red", Message: `Restore failed: ${error.message}` });
    Logging.updateLog(uuid, refLog.logData, taskstate.FAILED);
    res.status(500).send(error.message || "Restore failed");
  }
});

async function listWithDetails() {
  const directory = getBackupDir();
  // Reading a dump's header or a zip's manifest is cached per file, so only new files cost a pg_restore call.
  const heavy = fs.existsSync(directory) ? fs.readdirSync(directory).filter((name) => ["database", "full"].includes(classifyBackupFile(name))) : [];
  await Promise.all(heavy.map((name) => fullBackup.inspectForList(path.join(directory, name)).catch(() => null)));
  const { list: remotes, copies } = await locationStore().list().catch(() => ({ list: [], copies: {} }));
  const offbox = {};
  for (const filename of Object.keys(copies)) {
    const summary = backupLocations.summarizeCopies(backupLocations.copiesForFile(copies, filename, remotes));
    if (summary) offbox[filename] = summary;
  }
  const options = { offbox, inspect: fullBackup.cachedInspection };
  listBackupFiles(directory, options);
  await settleScans();
  const { schedules, origins } = await backupRun.originContext().catch(() => ({ schedules: [], origins: {} }));
  return listBackupFiles(directory, options).map((file) => ({ ...file, copies: backupLocations.copiesForFile(copies, file.name, remotes), origin: scheduleList.originView(origins, file.name, schedules) }));
}

router.get("/files", async (req, res) => {
  try {
    res.json(await listWithDetails());
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to read directory");
  }
});

// ---- Settings files (.jgsettings) ------------------------------------------------------------
// The passphrase always travels in the request body, never in a URL, and is never stored.

function settingsFilePath(filename) {
  const name = sanitizeFilename(String(filename || ""));
  if (classifyBackupFile(name) !== "settings") {
    const error = new Error("Choose a settings file (.jgsettings).");
    error.statusCode = 400;
    throw error;
  }
  const filePath = assertPathInside(getBackupDir(), path.join(getBackupDir(), name));
  if (!fs.existsSync(filePath)) {
    const error = new Error("That settings file is no longer here.");
    error.statusCode = 404;
    throw error;
  }
  return filePath;
}

function settingsError(res, error, fallback) {
  const status = error.statusCode || (error.code ? 400 : 500);
  if (status >= 500) console.error(fallback, error);
  res.status(status).json({ error: error.code || status < 500 ? error.message : fallback, code: error.code || null });
}

router.post("/settings/create", async (req, res) => {
  try {
    const passphrase = String(req.body?.passphrase || "");
    require("../classes/settings-bundle").buildBundle({ config: {}, tables: {} }, passphrase); // checks the passphrase first
    const created = await require("../classes/backup").createSettingsBackup({ backuppath: getBackupDir(), passphrase, refLog: { logData: [] } });
    const settings = await getSettings().catch(() => ({}));
    await mergeSettings({ BackupOrigins: scheduleList.recordOrigin(settings.BackupOrigins || {}, created.name, { trigger: "Manual" }) });
    await addAuditEntry(req, "backup.settings_created", { filename: created.name }).catch(() => {});
    res.json({ name: created.name, size: created.size });
  } catch (error) {
    settingsError(res, error, "Unable to save the settings file");
  }
});

router.post("/settings/inspect", async (req, res) => {
  try {
    const { bundle, payload } = require("../classes/settings-bundle").openFile(fs.readFileSync(settingsFilePath(req.body?.filename)), String(req.body?.passphrase || ""));
    res.json({ appVersion: bundle.appVersion, createdAt: bundle.createdAt, summary: bundle.summary, jellyfinHost: payload.server?.JF_HOST || null });
  } catch (error) {
    settingsError(res, error, "Unable to open the settings file");
  }
});

router.post("/settings/restore", async (req, res) => {
  try {
    const settingsBundle = require("../classes/settings-bundle");
    const filename = req.body?.filename;
    const { payload } = settingsBundle.openFile(fs.readFileSync(settingsFilePath(filename)), String(req.body?.passphrase || ""));
    const applied = await settingsBundle.applyToDatabase(require("../db").pool, payload, { includeJellyfin: req.body?.includeJellyfin !== false });
    await addAuditEntry(req, "backup.settings_restored", { filename: sanitizeFilename(String(filename)), settings: applied.settings, tables: applied.tables }).catch(() => {});
    res.json(applied);
  } catch (error) {
    settingsError(res, error, "Unable to restore the settings file");
  }
});

// Restore test: the last result, and running one now.
router.get("/verify", async (req, res) => {
  res.json({ last: await require("../classes/backup-verify").lastResult() });
});

router.post("/verify", async (req, res) => {
  try {
    req.setTimeout(0);
    const result = await require("../classes/backup-verify").verifyLatest();
    if (result.busy) return res.status(409).json({ error: result.error });
    res.json({ last: result });
  } catch (error) {
    console.error("Backup restore test failed:", error);
    res.status(500).json({ error: "The restore test could not run" });
  }
});

// The most recent version change and its pre-upgrade safety copy (null before the first upgrade).
router.get("/upgrade", (req, res) => {
  res.json({ lastUpgrade: require("../classes/upgrade-backup").lastUpgrade() });
});

router.get("/summary", async (req, res) => {
  try {
    const backupFiles = (await listWithDetails()).sort((a, b) => new Date(b.datecreated) - new Date(a.datecreated));
    res.json({
      count: backupFiles.length,
      latestBackup: backupFiles[0] || null,
    });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to read backup summary");
  }
});

// Whether Full backups can run on this server (pg_dump and pg_restore present and new enough).
router.get("/capabilities", async (req, res) => {
  try {
    res.json({ full: await fullBackup.getCapabilities() });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to check backup tools");
  }
});

router.get("/retention", async (req, res) => {
  const settings = await getSettings().catch(() => ({}));
  res.json(normalizeRetention(settings.BackupRetention));
});

// The files the next backup run would delete, with the run's own new backup counted in.
router.get("/retention/preview", async (req, res) => {
  try {
    const settings = await getSettings().catch(() => ({}));
    const overview = await backupRun.overview().catch(() => null);
    const nextRun = overview?.upcoming?.[0] || null;
    const next = nextRun ? { type: nextRun.type, scheduleId: nextRun.id, at: nextRun.at } : null;
    const files = require("../classes/backup").previewPrune(getBackupDir(), settings.BackupRetention, {
      origins: settings[scheduleList.ORIGINS_KEY] || {},
      schedules: Array.isArray(settings.BackupSchedules) ? settings.BackupSchedules : [],
      next,
    });
    res.json({ next, files });
  } catch (error) {
    console.error("Retention preview failed:", error);
    res.status(500).send({ error: "Unable to work out which backups would be removed" });
  }
});

router.post("/retention", async (req, res) => {
  try {
    const retention = normalizeRetention(req.body);
    await mergeSettings({ BackupRetention: retention });
    await addAuditEntry(req, "backup.retention_changed", retention).catch(() => {});
    res.json(retention);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to save retention");
  }
});

// ---- Schedule and notifications ----------------------------------------------------------------

// Every schedule with its next run and last run, the combined next runs, and the global notification choice.
// /schedule is the older single-schedule address; it answers with the same overview.
async function sendOverview(res) {
  res.json(await backupRun.overview());
}

router.get(["/schedule", "/schedules"], async (req, res) => {
  try {
    await sendOverview(res);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to load the backup schedules");
  }
});

function scheduleAudit(schedule) {
  return { id: schedule.id, name: schedule.name, enabled: schedule.enabled, frequency: schedule.frequency, type: schedule.type };
}

function rejectSchedule(res, result) {
  if (result.notFound) {
    res.status(404).json({ error: "That schedule no longer exists" });
    return;
  }
  const error = result.errors?.includes("limit") ? "There is a limit on how many schedules can be set up" : "Some schedule settings are not valid";
  res.status(400).json({ error, errors: result.errors });
}

// The older single-schedule call: edits the first schedule (or creates it); may also carry the notification toggles.
router.post("/schedule", async (req, res) => {
  try {
    const result = await backupRun.saveSchedule(req.body);
    if (!result.ok) return rejectSchedule(res, result);
    await addAuditEntry(req, "backup.schedule_changed", scheduleAudit(result.schedule)).catch(() => {});
    await sendOverview(res);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to save the backup schedule");
  }
});

router.post("/schedules", async (req, res) => {
  try {
    const result = await backupRun.createSchedule(req.body);
    if (!result.ok) return rejectSchedule(res, result);
    await addAuditEntry(req, "backup.schedule_added", scheduleAudit(result.schedule)).catch(() => {});
    await sendOverview(res);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to add the backup schedule");
  }
});

router.put("/schedules/:id", async (req, res) => {
  try {
    const result = await backupRun.updateSchedule(req.params.id, req.body);
    if (!result.ok) return rejectSchedule(res, result);
    await addAuditEntry(req, "backup.schedule_changed", scheduleAudit(result.schedule)).catch(() => {});
    await sendOverview(res);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to save the backup schedule");
  }
});

router.delete("/schedules/:id", async (req, res) => {
  try {
    const result = await backupRun.deleteSchedule(req.params.id);
    if (!result.ok) return rejectSchedule(res, result);
    await addAuditEntry(req, "backup.schedule_removed", scheduleAudit(result.schedule)).catch(() => {});
    await sendOverview(res);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to remove the backup schedule");
  }
});

// Success and failure notifications are one choice for all schedules.
router.post("/notifications", async (req, res) => {
  try {
    const result = await backupRun.saveNotifications(req.body);
    await addAuditEntry(req, "backup.notifications_changed", result.notifications).catch(() => {});
    await sendOverview(res);
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to save the notification settings");
  }
});

// Sends (or, where notifications are switched off in this environment, only previews) a sample notification.
router.post("/schedule/test-notification", async (req, res) => {
  try {
    res.json(await backupRun.sendTestNotification({ kind: req.body?.kind === "failure" ? "failure" : "success" }));
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to send the test notification");
  }
});

// Dry run: says whether a run would start at the given moment (default: now) without starting anything.
router.post("/schedule/check", async (req, res) => {
  try {
    const at = req.body?.at ? new Date(req.body.at) : null;
    if (at && Number.isNaN(at.getTime())) {
      res.status(400).send("Invalid date");
      return;
    }
    res.json(await backupRun.maybeRunScheduledBackup({ now: at || undefined, dryRun: true }));
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to check the schedule");
  }
});

// Compatibility report for a Full backup: versions it was made with and whether it can be restored here.
router.get("/files/:filename/inspect", async (req, res) => {
  try {
    const filename = sanitizeFilename(req.params.filename);
    const filePath = assertPathInside(getBackupDir(), path.join(getBackupDir(), filename));
    if (!fs.existsSync(filePath)) {
      res.status(404).send("Backup file not found");
      return;
    }
    if (classifyBackupFile(filename) === "json" || !classifyBackupFile(filename)) {
      res.status(400).send("Only database and Full backups can be inspected");
      return;
    }
    res.json(await fullBackup.checkRestore(filePath, {}, { dir: getBackupDir() }));
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to inspect the backup");
  }
});

let fullRestoreRunning = false;

// Roll back an upgrade: restore the pre-upgrade safety copy as it is, without running this version's
// migrations, so the previous version can be started on it. The server should be switched to the
// previous version straight after; the Backups page says so.
router.post("/rollback", async (req, res) => {
  if (fullRestoreRunning) {
    res.status(409).json({ error: "A restore is already running" });
    return;
  }
  const upgradeBackup = require("../classes/upgrade-backup");
  const upgrade = upgradeBackup.lastUpgrade();
  if (!upgrade?.backup?.name || upgrade.rolledBackAt) {
    res.status(404).json({ error: "There is no upgrade to roll back." });
    return;
  }
  if (String(req.body?.confirm || "").trim() !== "ROLLBACK") {
    res.status(400).json({ error: "Type ROLLBACK to confirm" });
    return;
  }
  const uuid = randomUUID();
  const refLog = { logData: [], uuid };
  try {
    const filePath = assertPathInside(getBackupDir(), path.join(getBackupDir(), sanitizeFilename(upgrade.backup.name)));
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `The safety copy ${upgrade.backup.name} is no longer in the backup folder.` });
      return;
    }
    fullRestoreRunning = true;
    req.setTimeout(0);
    Logging.insertLog(uuid, triggertype.Manual, taskName.restore);
    refLog.logData.push({ color: "yellow", Message: `Rolling back to ${upgrade.from || "the previous version"} from ${upgrade.backup.name}` });
    const result = await fullBackup.restoreBackup(filePath, {
      dir: getBackupDir(),
      runMigrations: false,
      log: (message) => refLog.logData.push({ color: "dodgerblue", Message: message }),
    });
    upgradeBackup.markRolledBack();
    refLog.logData.push({ color: "lawngreen", Message: "Rollback complete. Start the previous version now." });
    Logging.updateLog(uuid, refLog.logData, taskstate.SUCCESS);
    await addAuditEntry(req, "backup.upgrade_rolled_back", { from: upgrade.to, to: upgrade.from, filename: upgrade.backup.name, safetyCopy: result.safetyCopy }).catch(() => {});
    console.warn(`[UPGRADE] Database rolled back to ${upgrade.from || "the previous version"}. Start that version of JellyGlance now.`);
    res.json({ from: upgrade.to, to: upgrade.from, safetyCopy: result.safetyCopy });
  } catch (error) {
    refLog.logData.push({ color: "red", Message: error.message });
    Logging.updateLog(uuid, refLog.logData, taskstate.FAILED);
    res.status(error.statusCode || 500).json({ error: error.message || "Rollback failed" });
  } finally {
    fullRestoreRunning = false;
  }
});

router.post("/restore-full/:filename", async (req, res) => {
  const uuid = randomUUID();
  const refLog = { logData: [], uuid };
  if (fullRestoreRunning) {
    res.status(409).send("A restore is already running");
    return;
  }
  try {
    const filename = sanitizeFilename(req.params.filename);
    const filePath = assertPathInside(getBackupDir(), path.join(getBackupDir(), filename));
    if (!["database", "full"].includes(classifyBackupFile(filename))) {
      res.status(400).send("Only database and Full backups are restored here");
      return;
    }
    if (!fs.existsSync(filePath)) {
      res.status(404).send("Backup file not found");
      return;
    }
    if (String(req.body?.confirm || "").trim() !== "RESTORE") {
      res.status(400).send('Type RESTORE to confirm a full database restore');
      return;
    }
    const taskManager = new TaskManager().getInstance();
    if (taskManager.tasks?.[taskManager.taskList.Backup.name]) {
      res.status(409).send("A backup is running. Try again when it has finished.");
      return;
    }

    fullRestoreRunning = true;
    req.setTimeout(0);
    Logging.insertLog(uuid, triggertype.Manual, taskName.restore);
    refLog.logData.push({ color: "yellow", Message: `Database restore of ${filename}` });
    const result = await fullBackup.restoreBackup(filePath, {
      dir: getBackupDir(),
      log: (message) => refLog.logData.push({ color: "dodgerblue", Message: message }),
    });
    refLog.logData.push({ color: "lawngreen", Message: "Restore Complete" });
    Logging.updateLog(uuid, refLog.logData, taskstate.SUCCESS);
    await addAuditEntry(req, "backup.full_restored", { filename, safetyCopy: result.safetyCopy }).catch(() => {});
    const config = await new configClass().getConfig().catch(() => ({}));
    res.json({
      message: "Full restore completed successfully",
      setupState: config.state ?? 0,
      safetyCopy: result.safetyCopy,
      migrationsApplied: result.migrationsApplied,
      durationMs: result.durationMs,
      warnings: result.compat.warnings,
    });
    sendUpdate("GeneralAlert", { type: "Success", message: "Full restore completed successfully.", triggerType: triggertype.Manual, taskName: taskName.restore });
    sendUpdate("BackupRestore", { type: "Success", message: "Full restore completed successfully", triggerType: triggertype.Manual, taskName: taskName.restore, setupState: config.state ?? 0 });
  } catch (error) {
    console.error(error);
    refLog.logData.push({ color: "red", Message: `Restore failed: ${error.message}` });
    Logging.updateLog(uuid, refLog.logData, taskstate.FAILED);
    res.status(error.statusCode || 500).json({ error: error.message || "Restore failed", code: error.code || null, compat: error.compat || null, safetyCopy: error.safetyCopy || null });
  } finally {
    fullRestoreRunning = false;
  }
});

router.get("/files/:filename/ticket", (req, res) => {
  try {
    const filename = sanitizeFilename(req.params.filename);
    const filePath = path.join(getBackupDir(), filename);

    if (!fs.existsSync(filePath)) {
      res.status(404).send("Backup file not found");
      return;
    }

    const ticket = jwt.sign(
      {
        purpose: "backup-download",
        filename,
      },
      jwtSecret,
      { expiresIn: "2m" }
    );

    res.json({
      url: `/backup-download/${encodeURIComponent(filename)}?ticket=${encodeURIComponent(ticket)}`,
      expiresInSeconds: 120,
    });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to create backup download link");
  }
});

// ---- Backup locations: this server's backup folder plus any number of remote copies.
function locationError(res, result) {
  res.status(result.status || 400).json({ error: result.status === 404 ? "Location not found" : "Check the highlighted fields", fields: result.errors || [] });
}

router.get("/locations", async (req, res) => {
  try {
    res.json(await locationStore().overview());
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to read backup locations");
  }
});

router.post("/locations", async (req, res) => {
  try {
    const result = await locationStore().save(req.body || {});
    if (!result.ok) return locationError(res, result);
    await addAuditEntry(req, "backup.location_created", { id: result.location.id, type: result.location.type, name: result.location.name }).catch(() => {});
    res.json({ ok: true, location: backupLocations.publicLocation(result.location) });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to save the location");
  }
});

router.put("/locations/:id", async (req, res) => {
  try {
    const result = await locationStore().save(req.body || {}, String(req.params.id));
    if (!result.ok) return locationError(res, result);
    await addAuditEntry(req, "backup.location_changed", { id: result.location.id, type: result.location.type, name: result.location.name }).catch(() => {});
    res.json({ ok: true, location: backupLocations.publicLocation(result.location) });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to save the location");
  }
});

router.delete("/locations/:id", async (req, res) => {
  try {
    const result = await locationStore().remove(String(req.params.id));
    if (!result.ok) return locationError(res, result);
    await addAuditEntry(req, "backup.location_removed", { id: String(req.params.id) }).catch(() => {});
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to remove the location");
  }
});

// Tests the form as typed (blank password = the saved one for body.id) by writing and removing a small file.
router.post("/locations/test", async (req, res) => {
  try {
    res.json(await locationStore().test(req.body || {}));
  } catch (error) {
    console.error(error);
    res.status(500).json({ ok: false, message: "Unable to test the location" });
  }
});

// Copies one existing backup to the off-box destination. Safety copies from restores are not offered unless asked for.
router.post("/files/:filename/offbox", async (req, res) => {
  try {
    const filename = sanitizeFilename(req.params.filename);
    const filePath = assertPathInside(getBackupDir(), path.join(getBackupDir(), filename));
    if (!fs.existsSync(filePath) || !classifyBackupFile(filename)) {
      res.status(404).send("Backup file not found");
      return;
    }
    if (isSafetyCopy(filename) && req.body?.includeSafety !== true) {
      res.status(400).send("Safety copies are not copied off-box unless you ask for it explicitly");
      return;
    }
    const ids = Array.isArray(req.body?.locations) ? req.body.locations.map(String) : null;
    const result = await uploadBackupRemote(filePath, null, ids);
    if (result.skipped) {
      res.status(409).send(ids ? "None of the chosen locations exist any more" : "No backup location is set up");
      return;
    }
    if (!result.ok) {
      res.status(502).json({ error: result.error || "The off-box copy failed", results: result.results || [] });
      return;
    }
    res.json({ ok: true, results: result.results || [] });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to copy the backup off-box");
  }
});

//download backup file
router.get("/files/:filename", (req, res) => {
  try {
    const filename = sanitizeFilename(req.params.filename);
    const filePath = path.join(getBackupDir(), filename);

    if (!fs.existsSync(filePath)) {
      res.status(404).send("Backup file not found");
      return;
    }

    res.download(filePath, filename, (error) => {
      if (error && !res.headersSent) {
        console.error(error);
        res.status(500).send("Unable to download backup file");
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).send("Unable to download backup file");
  }
});

//delete backup
router.delete("/files/:filename", (req, res) => {
  try {
    const filename = sanitizeFilename(req.params.filename);
    const filePath = path.join(getBackupDir(), filename);

    fs.unlink(filePath, (err) => {
      if (err) {
        console.error(err);
        res.status(500).send("An error occurred while deleting the file.");
        return;
      }

      console.log(`${filePath} has been deleted.`);
      res.status(200).send(`${filePath} has been deleted.`);
    });
  } catch (error) {
    res.status(500).send("An error occurred while deleting the file.");
  }
});

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const destination = getBackupDir();
    if (!fs.existsSync(destination)) {
      fs.mkdirSync(destination, { recursive: true });
    }
    cb(null, destination);
  },
  filename: function (req, file, cb) {
    cb(null, sanitizeFilename(file.originalname));
  },
});

const upload = multer({
  storage: storage,
  fileFilter: function (req, file, cb) {
    const safeName = sanitizeFilename(file.originalname);
    if (!classifyBackupFile(safeName)) {
      cb(new Error("Only JSON (.json, .json.gz), database (.dump), Full (.zip) or settings (.jgsettings) backup files can be uploaded"));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 1024 * 1024 * 1024 * 8 },
});

router.post("/upload", (req, res) => {
  upload.single("file")(req, res, async (error) => {
    if (error) {
      res.status(400).send(error.message);
      return;
    }

    if (!req.file) {
      res.status(400).send("No backup file uploaded");
      return;
    }

    // Work from the backup directory plus multer's (sanitized) file name, never the path the
    // upload reports, so every file operation below stays inside the backup directory.
    let uploadedPath;
    try {
      uploadedPath = safeJoin(getBackupDir(), req.file.filename);
    } catch {
      res.status(400).send("Invalid backup file name");
      return;
    }
    const kind = classifyBackupFile(req.file.filename);
    const reject = (message) => {
      fs.rmSync(uploadedPath, { force: true });
      res.status(400).send(message);
    };
    const head = (() => {
      try {
        const fd = fs.openSync(uploadedPath, "r");
        const buffer = Buffer.alloc(5);
        fs.readSync(fd, buffer, 0, 5, 0);
        fs.closeSync(fd);
        return buffer;
      } catch {
        return Buffer.alloc(0);
      }
    })();
    if (kind === "database" && head.toString("latin1") !== "PGDMP") {
      reject("That file is not a PostgreSQL custom-format dump");
      return;
    }
    if (kind === "full") {
      const checked = await verifyZip(uploadedPath);
      if (!checked.ok) {
        reject(`That zip is not a valid Full backup: ${checked.error}`);
        return;
      }
    }
    if (kind === "json" && /\.gz$/i.test(req.file.filename) && !(head[0] === 0x1f && head[1] === 0x8b)) {
      reject("That file is not a gzip compressed JSON backup");
      return;
    }

    res.json({
      fileName: req.file.filename,
      filePath: uploadedPath,
    });
  });
});


// First-run restores must never land in the live backup directory before we know
// setup is still open (GHSA-pjwm-mr57-hjv4). Random name, then unlink on failure.
// The folder lives under the app's own config directory with owner-only permissions, not in the
// shared OS temp directory, where other local users could read or pre-create files.
let firstRunTempDir = null;
function getFirstRunTempDir() {
  if (!firstRunTempDir || !fs.existsSync(firstRunTempDir)) {
    const dir = path.join(getConfigDir(), ".first-run-uploads");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    firstRunTempDir = dir;
  }
  return firstRunTempDir;
}
const firstRunStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, getFirstRunTempDir());
  },
  filename: function (req, file, cb) {
    cb(null, `${randomUUID()}${FIRST_RUN_EXTENSIONS[firstRunBackupKind(file.originalname)] || ".json"}`);
  },
});

// Setup accepts every backup JellyGlance makes: JSON (.json, .json.gz), Database (.dump) and Full (.zip).
// Settings files (.jgsettings) have their own form and route.
const FIRST_RUN_EXTENSIONS = { json: ".json", database: ".dump", full: ".zip" };

function firstRunBackupKind(originalName) {
  const kind = classifyBackupFile(sanitizeFilename(originalName || ""));
  return Object.prototype.hasOwnProperty.call(FIRST_RUN_EXTENSIONS, kind) ? kind : null;
}

const firstRunUpload = multer({
  storage: firstRunStorage,
  fileFilter: function (req, file, cb) {
    if (!firstRunBackupKind(file.originalname)) {
      cb(new Error("Only JSON (.json, .json.gz), Database (.dump) or Full (.zip) backup files can be restored here"));
      return;
    }
    cb(null, true);
  },
  // Database and Full backups hold the whole database, so they get more room than JSON exports.
  limits: { fileSize: 1024 * 1024 * 1024 * 4 },
});

// Restoring a Database or Full backup runs the SQL inside it as the database user, so during setup
// (before anyone can sign in) it needs a one-time code that only the person running the server can
// see: printed in the server log at startup, or set with JG_SETUP_RESTORE_CODE. JSON restores only
// insert rows and stay open as before.
let setupRestoreCode = null;
function getSetupRestoreCode() {
  if (!setupRestoreCode) {
    const fromEnv = String(process.env.JG_SETUP_RESTORE_CODE || "").trim().toUpperCase();
    if (fromEnv) {
      setupRestoreCode = fromEnv;
    } else {
      const raw = randomBytes(5).toString("hex").toUpperCase();
      setupRestoreCode = `${raw.slice(0, 5)}-${raw.slice(5)}`;
    }
  }
  return setupRestoreCode;
}

function setupRestoreCodeMatches(input) {
  const expected = Buffer.from(getSetupRestoreCode());
  const given = Buffer.from(String(input || "").trim().toUpperCase());
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function announceSetupRestoreCode() {
  try {
    const config = await new configClass().getConfig();
    if ((config.state ?? 0) >= 2) return;
    const shown = process.env.JG_SETUP_RESTORE_CODE ? "(set by JG_SETUP_RESTORE_CODE)" : getSetupRestoreCode();
    console.log(`[SETUP] To restore a Database or Full backup from the setup page, enter this code: ${shown}`);
  } catch {
    /* config not readable yet: the code is still required, just not announced */
  }
}

// Setup is not signed in, so a Full backup's unpacked database is capped as well as the upload:
// twice the upload limit, as database dumps are already compressed and barely shrink in a zip.
const FIRST_RUN_MAX_ENTRY_BYTES = 1024 * 1024 * 1024 * 8;

// Reads the first bytes so a renamed file is caught before anything is restored.
function readFileHead(filePath, length = 5) {
  try {
    const fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, 0);
    fs.closeSync(fd);
    return buffer;
  } catch {
    return Buffer.alloc(0);
  }
}

async function checkFirstRunUpload(filePath, kind) {
  if (kind === "database" && readFileHead(filePath).toString("latin1") !== "PGDMP") {
    return "That file is not a PostgreSQL custom-format dump (.dump).";
  }
  if (kind === "full") {
    const checked = await verifyZip(filePath, { maxEntryBytes: FIRST_RUN_MAX_ENTRY_BYTES });
    if (!checked.ok) return `That zip is not a valid Full backup: ${checked.error}`;
  }
  return null;
}

// Database and Full backups go through the same restore as Settings > Backups: a compatibility check,
// a safety copy of the current database, then one pg_restore in a transaction.
// The caller holds fullRestoreRunning for the whole job (see firstRunRestoreHandler).
async function runFirstRunDatabaseRestore(filePath) {
  const uuid = randomUUID();
  const refLog = { logData: [], uuid };
  Logging.insertLog(uuid, triggertype.Manual, taskName.restore);
  refLog.logData.push({ color: "yellow", Message: "First-run database restore" });
  try {
    const result = await fullBackup.restoreBackup(filePath, {
      dir: getBackupDir(),
      log: (message) => refLog.logData.push({ color: "dodgerblue", Message: message }),
    });
    refLog.logData.push({ color: "lawngreen", Message: "Restore Complete" });
    Logging.updateLog(uuid, refLog.logData, taskstate.SUCCESS);
    const config = await new configClass().getConfig().catch(() => ({}));
    return { setupState: config.state ?? 0, restoredRows: null, wholeDatabase: true, safetyCopy: result.safetyCopy };
  } catch (error) {
    refLog.logData.push({ color: "red", Message: `Restore failed: ${error.message}` });
    Logging.updateLog(uuid, refLog.logData, taskstate.FAILED);
    throw error;
  }
}

const discardFirstRunUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024 * 512 },
});

// Only remove uploads that multer wrote under our own upload directories.
function unlinkQuietly(filePath) {
  if (!filePath) return;
  const name = path.basename(String(filePath));
  for (const root of [firstRunTempDir, getBackupDir()].filter(Boolean)) {
    if (path.resolve(String(filePath)) !== path.resolve(root, name)) continue;
    let safePath;
    try {
      safePath = safeJoin(root, name);
    } catch {
      return;
    }
    fs.unlink(safePath, () => {});
    return;
  }
}

// First-run setup: restore settings from a .jgsettings file before an admin is set up. Same guard
// as the JSON restore below; the file is read in memory and never written to disk.
const firstRunSettingsUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 32 * 1024 * 1024, files: 1 } });

async function firstRunSettingsHandler(req, res) {
  try {
    await assertFirstRunAvailable();
  } catch (error) {
    res.status(error.statusCode || 403).json({ error: error.message || "Setup is already complete" });
    return;
  }
  firstRunSettingsUpload.single("file")(req, res, async (uploadError) => {
    if (uploadError) {
      res.status(400).json({ error: uploadError.message });
      return;
    }
    try {
      await assertFirstRunAvailable();
      if (!req.file) {
        res.status(400).json({ error: "Choose a settings file (.jgsettings)." });
        return;
      }
      const settingsBundle = require("../classes/settings-bundle");
      const { bundle, payload } = settingsBundle.openFile(req.file.buffer, String(req.body?.passphrase || ""));
      const applied = await settingsBundle.applyToDatabase(require("../db").pool, payload, { includeJellyfin: true });
      res.json({ ...applied, appVersion: bundle.appVersion, jellyfinHost: payload.server?.JF_HOST || null });
    } catch (error) {
      settingsError(res, error, "Unable to restore the settings file");
    }
  });
}

async function firstRunRestoreHandler(req, res) {
  let setupOpen = true;
  let setupError = null;
  try {
    await assertFirstRunAvailable();
  } catch (error) {
    setupOpen = false;
    setupError = error;
  }

  // If setup is already complete, consume the multipart body in memory only so
  // nothing is written under the backup directory, then return 403.
  const uploader = setupOpen ? firstRunUpload : discardFirstRunUpload;

  uploader.single("file")(req, res, async (error) => {
    if (!setupOpen) {
      res.status(setupError?.statusCode || 403).json({
        error: setupError?.message || "Setup is already complete",
      });
      return;
    }

    if (error) {
      unlinkQuietly(req.file?.path);
      const message = /boundary not found/i.test(error.message)
        ? "Upload failed. Try choosing the backup file again."
        : error.message;
      res.status(400).json({ error: message });
      return;
    }

    try {
      // Re-check after the upload in case setup finished while the file was in flight.
      await assertFirstRunAvailable();

      if (!req.file) {
        res.status(400).json({ error: "No backup file received. Choose a backup file and try again." });
        return;
      }

      // Rebuild the path from our own temp folder and multer's random file name rather than trusting
      // the path the upload reports, so every read and the restore stay inside firstRunTempDir.
      const filename = req.file.filename;
      let filePath;
      try {
        filePath = safeJoin(getFirstRunTempDir(), filename);
      } catch {
        unlinkQuietly(req.file.path);
        res.status(400).json({ error: "Invalid backup file name" });
        return;
      }
      const kind = firstRunBackupKind(req.file.originalname) || "json";
      const rejectUpload = (status, error) => {
        unlinkQuietly(filePath);
        res.status(status).json({ error });
      };
      if (kind !== "json" && !setupRestoreCodeMatches(req.body?.restoreCode)) {
        rejectUpload(403, "Enter the setup code from the server log to restore a Database or Full backup.");
        return;
      }
      // Cheap busy check first, so a running restore does not also pay for checking a new upload.
      if (fullRestoreRunning) {
        rejectUpload(409, "A restore is already running");
        return;
      }
      const invalid = await checkFirstRunUpload(filePath, kind);
      if (invalid) {
        rejectUpload(400, invalid);
        return;
      }
      // Checking a Full backup can take a while: setup may have finished meanwhile.
      try {
        await assertFirstRunAvailable();
      } catch (setupClosed) {
        rejectUpload(setupClosed.statusCode || 403, setupClosed.message || "Setup is already complete");
        return;
      }
      // One restore at a time, whatever its kind. Taken with no await between check and set, and
      // released when the job settles.
      if (fullRestoreRunning) {
        rejectUpload(409, "A restore is already running");
        return;
      }
      fullRestoreRunning = true;

      setFirstRunRestoreStatus({
        status: "running",
        setupState: null,
        restoredRows: 0,
        wholeDatabase: false,
        error: null,
      });

      res.status(202).json({
        status: "processing",
        message: "Backup uploaded. Restore is running in the background.",
        filename,
      });

      (kind === "json" ? runFirstRunRestore(filePath) : runFirstRunDatabaseRestore(filePath))
        .then(async (restoreResult) => {
          unlinkQuietly(filePath);
          setFirstRunRestoreStatus({
            status: "complete",
            setupState: restoreResult?.setupState ?? 0,
            restoredRows: restoreResult?.restoredRows || 0,
            wholeDatabase: Boolean(restoreResult?.wholeDatabase),
            error: null,
          });
          await addAuditEntry(req, "backup.first_run_restored", {
            filename,
            kind,
            restoredRows: restoreResult?.restoredRows || 0,
            setupState: restoreResult?.setupState,
          }).catch(() => {});

          sendUpdate("BackupRestore", {
            type: "Success",
            message: "First-run restore completed successfully",
            triggerType: triggertype.Manual,
            taskName: taskName.restore,
            ...restoreResult,
          });
        })
        .catch((restoreError) => {
          unlinkQuietly(filePath);
          console.error("[BACKUP] First-run restore failed:", restoreError);
          setFirstRunRestoreStatus({
            status: "failed",
            setupState: null,
            restoredRows: 0,
            wholeDatabase: false,
            error: restoreError.message || "Restore failed",
          });
          sendUpdate("BackupRestore", {
            type: "Error",
            message: restoreError.message || "Restore failed",
            triggerType: triggertype.Manual,
            taskName: taskName.restore,
          });
        })
        .finally(() => {
          fullRestoreRunning = false;
        });
    } catch (restoreError) {
      unlinkQuietly(req.file?.path);
      console.error("[BACKUP] First-run restore failed:", restoreError);
      res.status(restoreError.statusCode || 500).json({
        error: restoreError.message || "Restore failed",
      });
    }
  });
}

// Saved keys restored from a server with a different JWT_SECRET / INTEGRATION_SECRET_KEY cannot be read
// here. status counts them; unlock takes the old server's secret once and re-encrypts them with this
// server's key. The secret is only used in memory and never logged or stored.
router.get("/secrets/status", requireAdminSettings, async (req, res) => {
  try {
    res.json(await require("../classes/secret-rekey").getLockedSecretStatus());
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Unable to check saved keys" });
  }
});

router.post("/secrets/unlock", requireAdminSettings, async (req, res) => {
  const secret = typeof req.body?.secret === "string" ? req.body.secret : "";
  if (!secret.trim()) {
    res.status(400).json({ error: "Enter the old server's JWT_SECRET or INTEGRATION_SECRET_KEY." });
    return;
  }
  try {
    const result = await require("../classes/secret-rekey").unlockSecrets(secret);
    await addAuditEntry(req, "backup.secrets_unlocked", { unlocked: result.unlocked, stillLocked: result.stillLocked }).catch(() => {});
    if (result.unlocked === 0) {
      res.status(400).json({ ...result, error: "That secret did not unlock any saved keys. Check it is the one the backup's server used." });
      return;
    }
    res.json(result);
  } catch (error) {
    console.error("[BACKUP] Unlocking saved keys failed:", error.message);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Unable to unlock saved keys" });
  }
});

// Handle other routes
router.use((req, res) => {
  res.status(404).send({ error: "Not Found" });
});

module.exports = router;
module.exports.firstRunRestoreHandler = firstRunRestoreHandler;
module.exports.firstRunSettingsHandler = firstRunSettingsHandler;
module.exports.getFirstRunRestoreStatusHandler = getFirstRunRestoreStatusHandler;
module.exports.runFirstRunRestore = runFirstRunRestore;
module.exports.announceSetupRestoreCode = announceSetupRestoreCode;
