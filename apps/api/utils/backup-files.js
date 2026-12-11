const fs = require("fs");
const zlib = require("zlib");
const path = require("path");

// Everything the Backups page needs to know about the files in the backup folder.

const tableCountCache = new Map();

// json: portable JSON (.json, or .json.gz as written now). database: a plain pg_dump (.dump).
// full: a zip holding the dump, config.json and a manifest.
// settings: a passphrase-protected settings file (.jgsettings, see classes/settings-bundle).
const BACKUP_TYPES = ["json", "database", "full", "settings"];

function classifyBackupFile(name) {
  if (/\.json(\.gz)?$/i.test(name)) return "json";
  if (/\.dump$/i.test(name)) return "database";
  if (/\.zip$/i.test(name)) return "full";
  if (/\.jgsettings$/i.test(name)) return "settings";
  return null;
}

// Safety copies are kept apart from the normal retention: "pre-restore" is made right before a Full
// restore, "pre-upgrade" when the server starts on a new version, before its migrations run.
function isSafetyCopy(name) {
  return /^pre-(restore|upgrade)_.*\.dump$/i.test(name);
}

function safetyKind(name) {
  const match = /^pre-(restore|upgrade)_/i.exec(String(name || ""));
  return match ? match[1].toLowerCase() : null;
}

const DEFAULT_RETENTION = { json: { keepLast: 5, keepDays: 0 }, database: { keepLast: 3, keepDays: 0 }, full: { keepLast: 3, keepDays: 0 }, settings: { keepLast: 5, keepDays: 0 } };
const SAFETY_COPIES_KEPT = 2;

function cleanLimit(value, fallback, max) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.min(number, max);
}

// keepLast: newest N files to keep per type (0 = no limit). keepDays: delete files older than D days (0 = no limit).
function normalizeRetention(value = {}) {
  const result = {};
  for (const type of BACKUP_TYPES) {
    const input = value && typeof value === "object" ? value[type] || {} : {};
    const keepLast = cleanLimit(input.keepLast, DEFAULT_RETENTION[type].keepLast, 365);
    const keepDays = cleanLimit(input.keepDays, DEFAULT_RETENTION[type].keepDays, 3650);
    result[type] = { keepLast, keepDays };
  }
  return result;
}

// Which files to delete. A file goes when it is beyond the newest keepLast of its type or older than keepDays.
// The newest file of a type is never deleted, so a bad setting cannot empty the folder.
// exempt: names of files that follow another rule (a schedule's own retention) and are left out here.
function selectFilesToPrune(files, retention, now = Date.now(), exempt = new Set()) {
  const rules = normalizeRetention(retention);
  const doomed = [];
  const byTime = (a, b) => new Date(b.datecreated || 0) - new Date(a.datecreated || 0);
  for (const type of BACKUP_TYPES) {
    const group = files.filter((file) => file.type === type && !exempt.has(file.name) && !(type === "database" && isSafetyCopy(file.name))).sort(byTime);
    group.forEach((file, index) => {
      if (index === 0) return;
      const { keepLast, keepDays } = rules[type];
      const tooMany = keepLast > 0 && index >= keepLast;
      const time = new Date(file.datecreated || 0).getTime();
      const tooOld = keepDays > 0 && time > 0 && now - time > keepDays * 86400000;
      if (tooMany || tooOld) doomed.push(file);
    });
  }
  // The newest two of each kind, so a couple of restores never push out the copy taken before an upgrade.
  for (const kind of ["restore", "upgrade"]) {
    files
      .filter((file) => file.type === "database" && safetyKind(file.name) === kind)
      .sort(byTime)
      .slice(SAFETY_COPIES_KEPT)
      .forEach((file) => doomed.push(file));
  }
  return doomed;
}

function readSettingsSummary(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed?.format === "jellyglance-settings" ? parsed : null;
  } catch {
    return null;
  }
}

function getBirthtimeFallback(fileStats, fileName) {
  if (fileStats.birthtime && fileStats.birthtime.getTime() > 0) return fileStats.birthtime;
  if (fileStats.ctime && fileStats.ctime.getTime() > 0) return fileStats.ctime;
  if (fileStats.mtime && fileStats.mtime.getTime() > 0) return fileStats.mtime;

  // Last resort: the date in the file name, e.g. 2026-12-02 10-30-00
  const matches = String(fileName).match(/(\d{4})-(\d{2})-(\d{2})[ _T](\d{2})[-:](\d{2})[-:](\d{2})/);
  if (!matches) return null;
  for (let i = 1; i < 7; i++) {
    if (Number.isNaN(Number(matches[i]))) return null;
  }
  return new Date(matches[1], matches[2] - 1, matches[3], matches[4], matches[5], matches[6]);
}

// How many tables and rows a JSON backup holds. Small files are parsed in one go. Big files
// are scanned in the background in chunks (and remembered), so the list never waits on them.
const SYNC_PARSE_BYTES = 8 * 1024 * 1024;
const inFlightScans = new Map();

function summariseTables(data) {
  if (!Array.isArray(data)) return { tables: null, rows: null };
  let tables = 0;
  let rows = 0;
  for (const entry of data) {
    const keys = entry && typeof entry === "object" && !Array.isArray(entry) ? Object.keys(entry) : [];
    if (keys.length === 1 && Array.isArray(entry[keys[0]])) {
      tables += 1;
      rows += entry[keys[0]].length;
    }
  }
  return { tables, rows };
}

// Backups are `[ {table: [row, ...]}, ... ]`. Walk the bytes tracking depth and strings:
// an object opening at depth 2 is a table, one opening at depth 4 is a row.
async function scanJsonBackup(filePath) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let tables = 0;
  let rows = 0;
  let started = false;
  const source = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  const input = /\.gz$/i.test(filePath) ? source.pipe(zlib.createGunzip()) : source;
  // pipe() does not pass errors on: a file deleted while it is being read (retention) must end the scan, not the process.
  if (input !== source) source.on("error", (error) => input.destroy(error));
  for await (const chunk of input) {
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (byte === 0x5c) escaped = true;
        else if (byte === 0x22) inString = false;
        continue;
      }
      if (byte === 0x22) inString = true;
      else if (byte === 0x7b || byte === 0x5b) {
        if (!started && byte !== 0x5b) return { tables: null, rows: null };
        started = true;
        depth += 1;
        if (byte === 0x7b && depth === 2) tables += 1;
        else if (byte === 0x7b && depth === 4) rows += 1;
      } else if (byte === 0x7d || byte === 0x5d) depth -= 1;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (!started || depth !== 0) return { tables: null, rows: null };
  return { tables, rows };
}

function countJsonBackup(filePath, size, mtimeMs) {
  const key = `${filePath}:${size}:${mtimeMs}`;
  if (tableCountCache.has(key)) return tableCountCache.get(key);
  if (size <= SYNC_PARSE_BYTES) {
    let result = { tables: null, rows: null };
    try {
      const raw = fs.readFileSync(filePath);
      result = summariseTables(JSON.parse((/\.gz$/i.test(filePath) ? zlib.gunzipSync(raw) : raw).toString("utf8")));
    } catch {
      result = { tables: null, rows: null };
    }
    if (tableCountCache.size > 200) tableCountCache.clear();
    tableCountCache.set(key, result);
    return result;
  }
  if (!inFlightScans.has(key)) {
    const scan = scanJsonBackup(filePath)
      .catch(() => ({ tables: null, rows: null }))
      .then((result) => {
        if (tableCountCache.size > 200) tableCountCache.clear();
        tableCountCache.set(key, result);
        inFlightScans.delete(key);
        return result;
      });
    inFlightScans.set(key, scan);
  }
  return { tables: null, rows: null };
}

function listBackupFiles(directoryPath, { offbox = {}, inspect = null } = {}) {
  if (!fs.existsSync(directoryPath)) fs.mkdirSync(directoryPath, { recursive: true });
  return fs
    .readdirSync(directoryPath)
    .map((name) => ({ name, type: classifyBackupFile(name) }))
    .filter((file) => file.type)
    .map(({ name, type }) => {
      const filePath = path.join(directoryPath, name);
      const stats = fs.statSync(filePath);
      let counts = { tables: null, rows: null };
      let pg = null;
      let appVersion = null;
      let damaged = false;
      if (type === "json") counts = countJsonBackup(filePath, stats.size, stats.mtimeMs);
      else if (type === "settings") {
        // The summary is readable without the passphrase.
        const info = readSettingsSummary(filePath);
        if (info) {
          counts = { tables: info.summary?.settings?.length ?? null, rows: null };
          appVersion = info.appVersion || null;
        } else damaged = true;
      } else if (typeof inspect === "function") {
        const info = inspect(filePath);
        if (info?.ok) {
          counts = { tables: info.tables ?? null, rows: null };
          pg = { server: info.serverVersion || null, dump: info.pgDumpVersion || null, migrations: Array.isArray(info.migrations) ? info.migrations.length : info.migrationsCount ?? null };
          appVersion = info.appVersion || null;
        } else if (info && info.ok === false) damaged = true;
      }
      const copy = offbox && typeof offbox === "object" ? offbox[name] : null;
      return {
        name,
        type,
        size: stats.size,
        datecreated: getBirthtimeFallback(stats, name),
        tables: counts.tables,
        rows: counts.rows,
        safety: type === "database" && isSafetyCopy(name),
        safetyKind: type === "database" ? safetyKind(name) : null,
        // What "tables" counts differs by type: JSON counts the selected datasets, database and full count PostgreSQL tables.
        tablesKind: type === "json" ? "datasets" : type === "settings" ? "settings" : "tables",
        includesConfig: type === "full" || type === "settings",
        appVersion,
        damaged,
        pg,
        offbox: copy ? { ok: Boolean(copy.ok), at: copy.at || null, kind: copy.kind || null, error: copy.error || null } : null,
      };
    });
}

// Resolves when the background scans of large JSON backups have finished (or after maxMs).
function settleScans(maxMs = 5000) {
  if (!inFlightScans.size) return Promise.resolve();
  return Promise.race([Promise.allSettled([...inFlightScans.values()]), new Promise((resolve) => setTimeout(resolve, maxMs).unref())]);
}

module.exports = { settleScans, isSafetyCopy, safetyKind, normalizeRetention, selectFilesToPrune, DEFAULT_RETENTION, classifyBackupFile, getBirthtimeFallback, countJsonBackup, scanJsonBackup, listBackupFiles };
