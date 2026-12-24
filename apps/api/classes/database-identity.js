// Refuses to start on an empty database when this JellyGlance had data before.
//
// The usual cause is a Postgres image change (say 18 to 19): the official images keep each major
// version's data in its own folder (/var/lib/postgresql/<major>/docker), so the new version starts
// an empty cluster next to the old one. Without this check JellyGlance would run its migrations on
// the empty database and look like a fresh install, while the real data sits untouched on disk.
//
// After a start with data, CONFIG_DIR/database-identity.json records the database, its Postgres
// major version and that it had data. On the next start, if the database is missing or empty but
// that file says it had data, JellyGlance stops with an explanation instead of migrating.
// JG_ACCEPT_EMPTY_DATABASE=1 starts anyway (for a deliberate fresh start); delete the file to forget.
const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("pg");
const { getConfigDir } = require("../utils/storage-paths");

const FILE_NAME = "database-identity.json";

function markerPath(configDir = getConfigDir()) {
  return path.join(configDir, FILE_NAME);
}

function readMarker(file = markerPath()) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeMarker(identity, file = markerPath()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(identity, null, 2)}\n`);
    return true;
  } catch (error) {
    console.warn(`[DATABASE] Couldn't write ${file}: ${error.message}`);
    return false;
  }
}

function connectionFromEnv(env = process.env) {
  return {
    host: env.POSTGRES_IP,
    port: Number(env.POSTGRES_PORT || 5432),
    user: env.POSTGRES_USER,
    password: env.POSTGRES_PASSWORD,
    database: env.POSTGRES_DB || "jellyglance",
    ...(env.POSTGRES_SSL_ENABLED === "true" ? { ssl: { rejectUnauthorized: env.POSTGRES_SSL_REJECT_UNAUTHORIZED !== "false" } } : {}),
  };
}

// What the database looks like right now: whether it exists, whether it holds a configured
// JellyGlance, and its Postgres major version.
async function inspectDatabase(connection = connectionFromEnv(), { ClientClass = Client } = {}) {
  const client = new ClientClass({ ...connection, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
  } catch (error) {
    if (error?.code === "3D000") return { exists: false, hasData: false, major: null }; // database does not exist
    throw error;
  }
  try {
    const { rows: version } = await client.query("SHOW server_version_num");
    const major = Math.floor(Number(version[0]?.server_version_num || 0) / 10000) || null;
    const { rows: table } = await client.query("SELECT to_regclass('public.app_config') AS name");
    let hasData = false;
    if (table[0]?.name) {
      const { rows } = await client.query('SELECT count(*)::int AS count FROM app_config WHERE "APP_USER" IS NOT NULL OR "JF_HOST" IS NOT NULL');
      hasData = rows[0]?.count > 0;
    }
    return { exists: true, hasData, major };
  } finally {
    await client.end().catch(() => {});
  }
}

function describe(identity) {
  return `"${identity.database}" on ${identity.host}:${identity.port}${identity.major ? ` (Postgres ${identity.major})` : ""}`;
}

// The decision, kept pure so it can be tested: null to carry on, or the reason to stop.
function emptyDatabaseProblem({ marker, current, connection, env = process.env }) {
  if (!marker?.hadData || current.hasData) return null;
  if (env.JG_ACCEPT_EMPTY_DATABASE === "1") return null;
  const now = { database: connection.database, host: connection.host, port: connection.port, major: current.major };
  const majorChanged = marker.major && current.major && marker.major !== current.major;
  return [
    `The database ${describe(now)} is ${current.exists ? "empty" : "missing"}, but this JellyGlance had data in ${describe(marker)} (last seen ${marker.updatedAt || "before"}).`,
    majorChanged
      ? `Postgres changed from ${marker.major} to ${current.major}. Each Postgres major version keeps its data in its own folder, so your data is most likely still in postgres-data/${marker.major}/docker. Put the postgres image back to ${marker.major}, or move the data across with pg_dump and a restore.`
      : "Check that POSTGRES_IP, POSTGRES_DB and the database volume still point at the same data.",
    "Nothing has been changed. To start with an empty database on purpose, set JG_ACCEPT_EMPTY_DATABASE=1 or delete " + markerPath() + ".",
  ].join("\n");
}

// Called before migrations. Throws (with the explanation) when JellyGlance should not start.
async function assertDatabaseIdentity({ env = process.env, inspect = inspectDatabase, marker = readMarker() } = {}) {
  if (!marker?.hadData) return null;
  const connection = connectionFromEnv(env);
  const current = await inspect(connection);
  const problem = emptyDatabaseProblem({ marker, current, connection, env });
  if (problem) {
    const error = new Error(problem);
    error.code = "JG_EMPTY_DATABASE";
    throw error;
  }
  return current;
}

// Called once the server is up: remember this database if it holds a configured JellyGlance.
async function rememberDatabaseIdentity({ env = process.env, inspect = inspectDatabase, file = markerPath() } = {}) {
  const connection = connectionFromEnv(env);
  const current = await inspect(connection);
  if (!current.hasData) return false;
  return writeMarker({ database: connection.database, host: connection.host, port: connection.port, major: current.major, hadData: true, updatedAt: new Date().toISOString() }, file);
}

module.exports = { assertDatabaseIdentity, emptyDatabaseProblem, inspectDatabase, markerPath, readMarker, rememberDatabaseIdentity, writeMarker };
