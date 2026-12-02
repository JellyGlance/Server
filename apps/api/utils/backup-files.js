const fs = require("fs");
const path = require("path");

// Everything the Backups page needs to know about the files in the backup folder.

const tableCountCache = new Map();

function classifyBackupFile(name) {
  if (/\.json$/i.test(name)) return "json";
  return null;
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
  for await (const chunk of fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 })) {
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
      result = summariseTables(JSON.parse(fs.readFileSync(filePath, "utf8")));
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

function listBackupFiles(directoryPath, { offbox = {} } = {}) {
  if (!fs.existsSync(directoryPath)) fs.mkdirSync(directoryPath, { recursive: true });
  return fs
    .readdirSync(directoryPath)
    .map((name) => ({ name, type: classifyBackupFile(name) }))
    .filter((file) => file.type)
    .map(({ name, type }) => {
      const filePath = path.join(directoryPath, name);
      const stats = fs.statSync(filePath);
      const counts = type === "json" ? countJsonBackup(filePath, stats.size, stats.mtimeMs) : { tables: null, rows: null };
      const copy = offbox && typeof offbox === "object" ? offbox[name] : null;
      return {
        name,
        type,
        size: stats.size,
        datecreated: getBirthtimeFallback(stats, name),
        tables: counts.tables,
        rows: counts.rows,
        offbox: copy ? { ok: Boolean(copy.ok), at: copy.at || null, kind: copy.kind || null, error: copy.error || null } : null,
      };
    });
}

module.exports = { classifyBackupFile, getBirthtimeFallback, countJsonBackup, scanJsonBackup, listBackupFiles };
