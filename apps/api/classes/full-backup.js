const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { Client } = require("pg");
const os = require("os");
const zipFormat = require("./backup-zip");
const appVersion = require("../package.json").version;

// Database backups: a pg_dump custom-format archive of the whole database (.dump). It is a normal
// pg_dump archive, so it can also be restored by hand with pg_restore.
// Full backups: a .zip holding that dump, config.json (app_config) and a manifest (see backup-zip.js).
// Secrets are not treated specially: app_config and the integration settings are inside the
// dump and config.json exactly as the app stores them (integration secrets AES-GCM encrypted with
// INTEGRATION_SECRET_KEY or JWT_SECRET, the off-box destination secret as saved).

const TOOL_TIMEOUT_MS = 60 * 60 * 1000;
const INSPECT_CACHE_LIMIT = 100;
const inspectCache = new Map();
let toolCache = null;

class FullBackupError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = "FullBackupError";
    this.code = code;
    Object.assign(this, extra);
  }
}

function connectionParams(overrides = {}) {
  return {
    host: overrides.host || process.env.POSTGRES_IP,
    port: String(overrides.port || process.env.POSTGRES_PORT || 5432),
    user: overrides.user || process.env.POSTGRES_USER,
    password: overrides.password ?? process.env.POSTGRES_PASSWORD ?? "",
    database: overrides.database || process.env.POSTGRES_DB || "jellyglance",
  };
}

function toolEnv(params, extra = {}) {
  const env = { ...process.env, PGPASSWORD: params.password || "", ...extra };
  if (process.env.POSTGRES_SSL_ENABLED === "true") env.PGSSLMODE = "require";
  return env;
}

function connectionArgs(params) {
  return ["--host", params.host, "--port", params.port, "--username", params.user, "--dbname", params.database];
}

// Runs a command, keeping at most maxOutput bytes of stdout. Rejects on spawn errors only.
function run(command, args, { env, maxOutput = 8 * 1024 * 1024, timeoutMs = TOOL_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    let truncated = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => {
      if (stdout.length < maxOutput) stdout += chunk.toString("utf8");
      else truncated = true;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, truncated });
    });
  });
}

// ---- Pure parsing helpers -------------------------------------------------------------------

function majorOf(version) {
  const match = String(version || "").match(/(\d+)(?:\.\d+)?/);
  if (!match) return null;
  const major = Number(match[1]);
  return Number.isFinite(major) ? major : null;
}

function parseToolVersion(text) {
  const match = String(text || "").match(/(\d+(?:\.\d+)*)/);
  return match ? { version: match[1], major: majorOf(match[1]) } : null;
}

// Reads the header comments `pg_restore --list` prints for a custom-format archive.
function parseDumpHeader(text) {
  const read = (label) => {
    const match = String(text || "").match(new RegExp(`^;\\s*${label}:\\s*(.+)$`, "m"));
    return match ? match[1].trim() : null;
  };
  const created = String(text || "").match(/^;\s*Archive created at\s+(.+)$/m);
  const serverVersion = read("Dumped from database version");
  const dumpVersion = read("Dumped by pg_dump version");
  const tocEntries = Number(read("TOC Entries"));
  return {
    createdAt: created ? created[1].trim() : null,
    database: read("dbname"),
    tocEntries: Number.isFinite(tocEntries) ? tocEntries : null,
    archiveVersion: read("Dump Version"),
    format: read("Format"),
    serverVersion: serverVersion ? serverVersion.split(/\s+/)[0] : null,
    serverMajor: majorOf(serverVersion),
    pgDumpVersion: dumpVersion ? dumpVersion.split(/\s+/)[0] : null,
    pgDumpMajor: majorOf(dumpVersion),
  };
}

function countDumpTables(text) {
  const matches = String(text || "").match(/^\d+;\s+\d+\s+\d+\s+TABLE DATA\s+/gm);
  return matches ? matches.length : 0;
}

// `pg_restore --data-only --table=knex_migrations` prints a COPY block; the second column is the migration name.
function parseMigrationNames(text) {
  const lines = String(text || "").split(/\r?\n/);
  const start = lines.findIndex((line) => /^COPY\s+(?:public\.)?"?knex_migrations"?\s*\(/i.test(line));
  if (start === -1) return null;
  const names = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i] === "\\.") break;
    const columns = lines[i].split("\t");
    if (columns[1]) names.push(columns[1]);
  }
  return names;
}

// Can this archive be restored here? blockers stop the restore, warnings are shown and allowed.
function assessCompatibility(info, env) {
  const blockers = [];
  const warnings = [];
  const details = { pendingMigrations: 0, unknownMigrations: 0 };
  if (!info || info.ok === false) {
    const code = info?.code;
    blockers.push(code === "unsupported-archive" ? "newer-archive" : code === "checksum" ? "checksum-mismatch" : code === "newer-format" ? "newer-format" : code === "invalid-backup" ? "invalid-backup" : "unreadable");
    return { ok: false, blockers, warnings, details };
  }
  if (!env.restoreMajor || !env.serverMajor) blockers.push("tools-missing");
  if (env.restoreMajor && info.pgDumpMajor && info.pgDumpMajor > env.restoreMajor) blockers.push("newer-archive");
  if (env.serverMajor && info.serverMajor && info.serverMajor > env.serverMajor) blockers.push("newer-server");
  if (env.serverMajor && info.serverMajor && info.serverMajor < env.serverMajor) warnings.push("older-server");

  if (!Array.isArray(info.migrations)) {
    blockers.push("not-jellyglance");
  } else if (Array.isArray(env.localMigrations)) {
    const local = new Set(env.localMigrations);
    const backed = new Set(info.migrations);
    details.unknownMigrations = info.migrations.filter((name) => !local.has(name)).length;
    details.pendingMigrations = env.localMigrations.filter((name) => !backed.has(name)).length;
    if (details.unknownMigrations > 0) blockers.push("newer-app");
    else if (details.pendingMigrations > 0) warnings.push("older-app");
  }
  return { ok: blockers.length === 0, blockers, warnings, details };
}

// The first ERROR (and DETAIL) lines of psql output, which say what went wrong better than the tail does.
function summariseSqlError(text) {
  const lines = String(text || "").split("\n").map((line) => line.trim()).filter(Boolean);
  const errors = lines.filter((line) => /ERROR:|DETAIL:/.test(line)).slice(0, 2);
  return (errors.length ? errors : lines.slice(-2)).join(" ").slice(0, 300) || "unknown error";
}

function localMigrationNames() {
  try {
    return fs
      .readdirSync(path.join(__dirname, "..", "migrations"))
      .filter((name) => name.endsWith(".js") && /^\d/.test(name))
      .sort();
  } catch {
    return null;
  }
}

// ---- Tools and database ---------------------------------------------------------------------

async function getToolVersions({ force = false } = {}) {
  if (toolCache && !force && Date.now() - toolCache.at < 60000) return toolCache.value;
  const value = {};
  for (const [key, command] of [["pgDump", "pg_dump"], ["pgRestore", "pg_restore"]]) {
    try {
      const result = await run(command, ["--version"], { env: process.env, timeoutMs: 10000 });
      value[key] = result.code === 0 ? parseToolVersion(result.stdout) : null;
    } catch {
      value[key] = null;
    }
  }
  toolCache = { at: Date.now(), value };
  return value;
}

async function getServerVersion(overrides = {}) {
  const params = connectionParams(overrides);
  const client = new Client({
    host: params.host,
    port: Number(params.port),
    user: params.user,
    password: params.password,
    database: params.database,
    connectionTimeoutMillis: 8000,
    ...(process.env.POSTGRES_SSL_ENABLED === "true" ? { ssl: { rejectUnauthorized: process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED !== "false" } } : {}),
  });
  await client.connect();
  try {
    const { rows } = await client.query("SHOW server_version");
    const version = String(rows[0]?.server_version || "").split(/\s+/)[0];
    return { version, major: majorOf(version) };
  } finally {
    await client.end().catch(() => {});
  }
}

// Whether Full backups can run here and why not. Reasons: tools-missing, tool-too-old, server-unreachable.
async function getCapabilities(overrides = {}) {
  const tools = await getToolVersions();
  let server = null;
  try {
    server = await getServerVersion(overrides);
  } catch {
    server = null;
  }
  const result = {
    available: false,
    reason: null,
    server: server?.version || null,
    serverMajor: server?.major || null,
    pgDump: tools.pgDump?.version || null,
    pgRestore: tools.pgRestore?.version || null,
    pgDumpMajor: tools.pgDump?.major || null,
    pgRestoreMajor: tools.pgRestore?.major || null,
  };
  if (!tools.pgDump || !tools.pgRestore) result.reason = "tools-missing";
  else if (!server) result.reason = "server-unreachable";
  else if (tools.pgDump.major < server.major || tools.pgRestore.major < server.major) result.reason = "tool-too-old";
  else result.available = true;
  return result;
}

// ---- Create ---------------------------------------------------------------------------------

function timestampName(prefix, now = new Date(), extension = ".dump") {
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  return `${prefix}_${stamp}${extension}`;
}

async function runDump(targetPath, params, log) {
  let result;
  try {
    result = await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", targetPath, ...connectionArgs(params)], { env: toolEnv(params), maxOutput: 1024 });
  } catch (error) {
    fs.rmSync(targetPath, { force: true });
    throw new FullBackupError(`pg_dump could not start: ${error.message}`, "tools-missing");
  }
  if (result.code !== 0) {
    fs.rmSync(targetPath, { force: true });
    throw new FullBackupError(`pg_dump failed: ${result.stderr.trim().split("\n").slice(-2).join(" ") || `exit ${result.code}`}`, "dump-failed");
  }
}

async function requireCapabilities(overrides) {
  const capabilities = await getCapabilities(overrides);
  if (!capabilities.available) {
    throw new FullBackupError(`Database backups are not available here (${capabilities.reason})`, capabilities.reason, { capabilities });
  }
  return capabilities;
}

// A plain pg_dump archive (.dump). Also used for the safety copy taken before a restore (prefix "pre-restore").
async function createDatabaseDump({ dir, prefix = "backup_db", now = new Date(), overrides = {}, log = () => {} } = {}) {
  const capabilities = await requireCapabilities(overrides);
  fs.mkdirSync(dir, { recursive: true });
  const params = connectionParams(overrides);
  const finalPath = path.join(dir, timestampName(prefix, now));
  const partialPath = `${finalPath}.partial`;
  const startedAt = Date.now();
  log(`Running pg_dump ${capabilities.pgDump} against PostgreSQL ${capabilities.server}`);
  await runDump(partialPath, params);
  fs.chmodSync(partialPath, 0o600); // backups hold the app settings and encrypted integration secrets
  fs.renameSync(partialPath, finalPath);
  const size = fs.statSync(finalPath).size;
  invalidateInspect(finalPath);
  return { path: finalPath, name: path.basename(finalPath), size, durationMs: Date.now() - startedAt, capabilities };
}

async function readAppConfigRows(overrides) {
  const params = connectionParams(overrides);
  const client = new Client({
    host: params.host,
    port: Number(params.port),
    user: params.user,
    password: params.password,
    database: params.database,
    connectionTimeoutMillis: 8000,
    ...(process.env.POSTGRES_SSL_ENABLED === "true" ? { ssl: { rejectUnauthorized: process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED !== "false" } } : {}),
  });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT * FROM app_config");
    return rows;
  } finally {
    await client.end().catch(() => {});
  }
}

// A Full backup (.zip): the dump, config.json and a manifest with versions and checksums.
async function createFullZipBackup({ dir, now = new Date(), overrides = {}, log = () => {} } = {}) {
  const capabilities = await requireCapabilities(overrides);
  fs.mkdirSync(dir, { recursive: true });
  const params = connectionParams(overrides);
  const finalPath = path.join(dir, timestampName("backup_full", now, ".zip"));
  const dumpPath = `${finalPath}.dump.partial`;
  const zipPath = `${finalPath}.partial`;
  const startedAt = Date.now();
  try {
    log(`Running pg_dump ${capabilities.pgDump} against PostgreSQL ${capabilities.server}`);
    await runDump(dumpPath, params);
    const info = await inspectDump(dumpPath, { overrides, force: true });
    if (!info.ok) throw new FullBackupError(`The new dump could not be read back: ${info.error}`, "dump-failed");
    const rows = await readAppConfigRows(overrides);
    log("Packing database.dump, config.json and manifest.json into a zip");
    await zipFormat.writeFullZip({
      zipPath,
      dumpPath,
      config: { format: "jellyglance-config", exportedAt: now.toISOString(), app_config: rows },
      manifest: {
        createdAt: now.toISOString(),
        appVersion,
        database: params.database,
        postgres: { server: info.serverVersion, pgDump: info.pgDumpVersion },
        tables: info.tables,
        migrations: { count: Array.isArray(info.migrations) ? info.migrations.length : null, latest: Array.isArray(info.migrations) ? info.migrations[info.migrations.length - 1] || null : null },
      },
    });
    fs.chmodSync(zipPath, 0o600);
    fs.renameSync(zipPath, finalPath);
  } finally {
    fs.rmSync(dumpPath, { force: true });
    fs.rmSync(zipPath, { force: true });
    invalidateInspect(dumpPath);
  }
  invalidateInspect(finalPath);
  return { path: finalPath, name: path.basename(finalPath), size: fs.statSync(finalPath).size, durationMs: Date.now() - startedAt, capabilities };
}

// ---- Inspect --------------------------------------------------------------------------------

function invalidateInspect(filePath) {
  for (const key of inspectCache.keys()) if (key.startsWith(`${filePath}:`)) inspectCache.delete(key);
}

function readMagic(filePath) {
  const fd = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(5);
    fs.readSync(fd, buffer, 0, 5, 0);
    return buffer.toString("latin1");
  } finally {
    fs.closeSync(fd);
  }
}

// Reads what an archive says about itself: PostgreSQL versions, tables and the app's migration level. Cached per file.
async function inspectDump(filePath, { overrides = {}, force = false } = {}) {
  const stats = fs.statSync(filePath);
  const key = `${filePath}:${stats.size}:${stats.mtimeMs}`;
  if (!force && inspectCache.has(key)) return inspectCache.get(key);

  let info;
  if (readMagic(filePath) !== "PGDMP") {
    info = { ok: false, code: "not-a-dump", error: "This file is not a PostgreSQL custom-format dump" };
  } else {
    const params = connectionParams(overrides);
    let listing;
    try {
      listing = await run("pg_restore", ["--list", filePath], { env: toolEnv(params), timeoutMs: 120000 });
    } catch (error) {
      listing = { code: 127, stdout: "", stderr: error.message };
    }
    if (listing.code !== 0) {
      // "unsupported version (1.99) in file header": a real newer archive has a small minor number; garbage has nonsense.
      const versionMatch = listing.stderr.match(/unsupported version \((\d+)\.(\d+)/i);
      const unsupported = versionMatch ? Number(versionMatch[1]) === 1 && Number(versionMatch[2]) < 100 : /unsupported archive/i.test(listing.stderr);
      info = { ok: false, code: unsupported ? "unsupported-archive" : "unreadable", error: listing.stderr.trim().split("\n").slice(-1)[0] || "pg_restore could not read the file" };
    } else {
      info = { ok: true, ...parseDumpHeader(listing.stdout), tables: countDumpTables(listing.stdout), migrations: null };
      try {
        const data = await run("pg_restore", ["--data-only", "--table=knex_migrations", "--file=-", filePath], { env: toolEnv(params), timeoutMs: 120000 });
        if (data.code === 0) info.migrations = parseMigrationNames(data.stdout);
      } catch {
        info.migrations = null;
      }
    }
  }
  if (inspectCache.size >= INSPECT_CACHE_LIMIT) inspectCache.clear();
  inspectCache.set(key, info);
  return info;
}

// What the list on the Backups page needs: cached inspection results for a file (dump or zip). Zips are read for their manifest only.
function cachedInspection(filePath) {
  try {
    const stats = fs.statSync(filePath);
    return inspectCache.get(`${filePath}:${stats.size}:${stats.mtimeMs}`) || null;
  } catch {
    return null;
  }
}

function describeZipInfo(result) {
  if (!result.ok) return result;
  const m = result.manifest;
  return {
    ok: true,
    kind: "zip",
    createdAt: m.createdAt || null,
    appVersion: m.appVersion || null,
    database: m.database || null,
    serverVersion: m.postgres?.server || null,
    pgDumpVersion: m.postgres?.pgDump || null,
    tables: Number.isFinite(m.tables) ? m.tables : null,
    migrationsCount: Number.isFinite(m.migrations?.count) ? m.migrations.count : null,
    migrations: null,
    manifest: m,
  };
}

async function inspectZipBackup(filePath, { force = false } = {}) {
  const stats = fs.statSync(filePath);
  const key = `${filePath}:${stats.size}:${stats.mtimeMs}`;
  if (!force && inspectCache.has(key)) return inspectCache.get(key);
  const info = describeZipInfo(await zipFormat.inspectZip(filePath));
  if (inspectCache.size >= INSPECT_CACHE_LIMIT) inspectCache.clear();
  inspectCache.set(key, info);
  return info;
}

// Dumps and zips alike, for the list.
function inspectForList(filePath) {
  return /\.zip$/i.test(filePath) ? inspectZipBackup(filePath) : inspectDump(filePath);
}

const isZip = (filePath) => /\.zip$/i.test(filePath);

// A fresh directory with a random name, created 0700, so nothing else on the machine can
// pre-create or symlink it (the shared OS temp dir is the fallback).
function tempDirFor(dir) {
  const base = dir || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, ".restore-"));
}

// Is this file restorable here? For a zip the structure, manifest and checksums are checked first, then the dump inside.
async function checkRestore(filePath, overrides = {}, { dir } = {}) {
  const capabilities = await getCapabilities(overrides);
  const env = { restoreMajor: capabilities.pgRestoreMajor, serverMajor: capabilities.serverMajor, localMigrations: localMigrationNames() };
  let info;
  let manifest = null;
  if (isZip(filePath)) {
    const tempDir = tempDirFor(dir);
    try {
      const extracted = await zipFormat.extractVerified(filePath, tempDir);
      manifest = extracted.manifest;
      info = await inspectDump(extracted.dumpPath, { overrides, force: true });
    } catch (error) {
      if (!(error instanceof zipFormat.BackupZipError)) throw error;
      info = { ok: false, code: error.code === "checksum" ? "checksum" : error.code === "newer-format" ? "newer-format" : "invalid-backup", error: error.message };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  } else {
    info = await inspectDump(filePath, { overrides });
  }
  const compat = assessCompatibility(info, env);
  if (!capabilities.available && capabilities.reason === "tool-too-old" && !compat.blockers.includes("tools-missing")) compat.blockers.push("tool-too-old");
  compat.ok = compat.blockers.length === 0;
  return { info: manifest ? { ...info, appVersion: manifest.appVersion || null, kind: "zip" } : info, capabilities, compat };
}

// ---- Restore --------------------------------------------------------------------------------

// pg_restore 17+ writes `SET transaction_timeout = 0;` into its script, which PostgreSQL 16 and
// older reject. So the archive is turned into SQL by pg_restore and fed to psql in one transaction,
// dropping that single line when the target server is older than 17. Any error rolls everything back.
const TRANSACTION_TIMEOUT_LINE = Buffer.from("SET transaction_timeout = 0;\n");

function stripTransactionTimeout(head) {
  const index = head.indexOf(TRANSACTION_TIMEOUT_LINE);
  if (index === -1) return head;
  return Buffer.concat([head.subarray(0, index), head.subarray(index + TRANSACTION_TIMEOUT_LINE.length)]);
}

function restoreInTransaction(filePath, params, { serverMajor }) {
  return new Promise((resolve) => {
    const env = toolEnv(params, { PGOPTIONS: "-c lock_timeout=60s" });
    const dump = spawn("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--file", "-", filePath], { env, stdio: ["ignore", "pipe", "pipe"] });
    const psql = spawn(
      "psql",
      ["--no-psqlrc", "--quiet", "--single-transaction", "--set", "ON_ERROR_STOP=1", "--host", params.host, "--port", params.port, "--username", params.user, "--dbname", params.database, "--file", "-"],
      { env, stdio: ["pipe", "ignore", "pipe"] }
    );
    let dumpErr = "";
    let psqlErr = "";
    let dumpCode;
    let psqlCode;
    let head = Buffer.alloc(0);
    let headDone = false;
    const dropLine = serverMajor && serverMajor < 17;

    const write = (chunk) => {
      if (psql.stdin.destroyed) return;
      if (!psql.stdin.write(chunk)) {
        dump.stdout.pause();
        psql.stdin.once("drain", () => dump.stdout.resume());
      }
    };
    const flushHead = () => {
      if (headDone) return;
      headDone = true;
      write(dropLine ? stripTransactionTimeout(head) : head);
      head = Buffer.alloc(0);
    };
    psql.stdin.on("error", () => {});
    dump.stdout.on("data", (chunk) => {
      if (headDone) return write(chunk);
      head = Buffer.concat([head, chunk]);
      if (head.length >= 16384) flushHead();
    });
    dump.stdout.on("end", () => {
      flushHead();
      psql.stdin.end();
    });
    dump.stderr.on("data", (chunk) => {
      if (dumpErr.length < 16384) dumpErr += chunk.toString("utf8");
    });
    psql.stderr.on("data", (chunk) => {
      if (psqlErr.length < 16384) psqlErr += chunk.toString("utf8");
    });
    const finish = () => {
      if (dumpCode === undefined || psqlCode === undefined) return;
      resolve({ ok: dumpCode === 0 && psqlCode === 0, stderr: psqlErr.trim() ? psqlErr : dumpErr });
    };
    dump.on("error", (error) => {
      dumpErr += error.message;
      dumpCode = 127;
      psql.stdin.end();
      finish();
    });
    psql.on("error", (error) => {
      psqlErr += error.message;
      psqlCode = 127;
      dump.stdout.destroy();
      dump.kill();
      finish();
    });
    dump.on("close", (code) => {
      // A null code means pg_restore was stopped because psql failed; the psql error is the one to report.
      dumpCode = code === null ? 143 : code;
      finish();
    });
    psql.on("close", (code) => {
      psqlCode = code;
      if (code !== 0) {
        // psql stopped reading: let go of pg_restore's output so it can exit and the promise settles.
        dump.stdout.destroy();
        dump.kill();
      }
      finish();
    });
  });
}

// Restores a Full backup. Order: compatibility check, a safety dump of the current database, then
// one pg_restore in a single transaction (a failure leaves the current data untouched).
async function restoreBackup(filePath, { dir, overrides = {}, runMigrations = true, log = () => {} } = {}) {
  const check = await checkRestore(filePath, overrides, { dir });
  if (!check.compat.ok) {
    throw new FullBackupError(`This backup cannot be restored here: ${check.compat.blockers.join(", ")}`, "incompatible", { compat: check.compat, statusCode: 409 });
  }
  log("Compatibility check passed");
  const safety = await createDatabaseDump({ dir, prefix: "pre-restore", overrides, log });
  log(`Safety copy of the current database saved as ${safety.name}`);

  // A zip is unpacked (and verified again) just before use, so what is restored is exactly what was checked.
  let tempDir = null;
  let dumpPath = filePath;
  if (isZip(filePath)) {
    tempDir = tempDirFor(dir);
    try {
      dumpPath = (await zipFormat.extractVerified(filePath, tempDir)).dumpPath;
      log("Unpacked database.dump from the zip and verified its checksum");
    } catch (error) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      throw new FullBackupError(error.message, "incompatible", { statusCode: 409, safetyCopy: safety.name });
    }
  }

  const params = connectionParams(overrides);
  const startedAt = Date.now();
  const capabilities = check.capabilities;
  let result;
  try {
    result = await restoreInTransaction(dumpPath, params, { serverMajor: capabilities.serverMajor });
  } finally {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
  if (!result.ok) {
    throw new FullBackupError(
      `The restore failed and nothing was changed: ${summariseSqlError(result.stderr)}`,
      "restore-failed",
      { safetyCopy: safety.name }
    );
  }
  log("Database restored");
  let migrated = null;
  if (runMigrations && check.compat.details.pendingMigrations > 0) {
    const { runLatestMigrations } = require("./run-migrations");
    const outcome = await runLatestMigrations({ maxAttempts: 1 });
    migrated = outcome.log.length;
    log(`Applied ${migrated} newer migration(s)`);
  }
  return { durationMs: Date.now() - startedAt, safetyCopy: safety.name, migrationsApplied: migrated, compat: check.compat, info: check.info };
}

module.exports = {
  connectionParams,
  restoreInTransaction,
  tempDirFor,
  isZip,
  FullBackupError,
  parseDumpHeader,
  countDumpTables,
  parseMigrationNames,
  parseToolVersion,
  assessCompatibility,
  localMigrationNames,
  getToolVersions,
  getCapabilities,
  createDatabaseDump,
  createFullZipBackup,
  inspectDump,
  inspectZipBackup,
  inspectForList,
  cachedInspection,
  checkRestore,
  restoreBackup,
  stripTransactionTimeout,
  summariseSqlError,
  timestampName,
};
