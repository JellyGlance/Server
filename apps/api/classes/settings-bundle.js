// Portable settings: one passphrase-protected file with a server's configuration, to move to a new
// server or recover after JWT_SECRET / INTEGRATION_SECRET_KEY changed.
//
// What goes in: app_config.settings without history, caches and per-install state; the Jellyfin
// address and key, the JellyGlance API keys and the login requirement; and the tables that hold
// configuration (webhooks, cleanup rules, collection builders, newsletter templates, campaigns and
// subscribers). The local admin login (APP_USER / APP_PASSWORD) stays with the server.
//
// Saved keys are decrypted into the file and encrypted again with the receiving server's key on
// import, so the file works whatever JWT_SECRET the new server has. The whole payload is encrypted
// with the passphrase (scrypt + AES-256-GCM): it holds API keys, webhook URLs and subscriber emails.
const crypto = require("crypto");
const { encryptSecret, decryptSecret } = require("./integration-store");
const { decryptLegacy, isLegacyCiphertext } = require("../utils/legacy-crypto");

const FORMAT = "jellyglance-settings";
const FORMAT_VERSION = 1;
const EXTENSION = ".jgsettings";
const MIN_PASSPHRASE = 8;

// History, caches and state that belong to one install, not to its configuration.
const EXCLUDED_KEYS = new Set([
  "AdminAuditLog",
  "BackupCopies",
  "BackupOffbox",
  "BackupOrigins",
  "BackupScheduleState",
  "BackupSchedulesState",
  "BackupVerification",
  "IntegrationData",
  "IntegrationHealthHistory",
  "JellyfinLastSeen",
  "KnownJellyfinDevices",
  "ThresholdAlertLog",
  "ThresholdAlertState",
  "WebhookDeliveryHistory",
  "firstRunExtrasPending",
  "firstRunExtrasCompleted",
  "firstRunExtrasCompletedAt",
]);

// Configuration tables, in an order that keeps any references valid on insert.
const TABLES = ["webhooks", "jg_cleanup_rules", "jg_cleanup_exclusions", "jg_collection_builders", "newsletter_templates", "newsletter_campaigns", "newsletter_subscriptions"];

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

class SettingsBundleError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// ---- Secrets ----------------------------------------------------------------------------------

const ENCRYPTED_PREFIX = "jgenc:v1:";

// Replaces every saved key with { $secret: plain text } (or { $unreadable: true } when this server
// cannot decrypt it). counts tracks both for the summary.
function exportSecrets(value, counts) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    if (value.startsWith(ENCRYPTED_PREFIX)) {
      const plain = decryptSecret(value);
      if (plain) {
        counts.secrets += 1;
        return { $secret: plain };
      }
      counts.unreadable += 1;
      return { $unreadable: true };
    }
    if (isLegacyCiphertext(value)) {
      const plain = decryptLegacy(value);
      if (plain) {
        counts.secrets += 1;
        return { $secret: plain };
      }
      counts.unreadable += 1;
      return { $unreadable: true };
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => exportSecrets(item, counts));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, exportSecrets(item, counts)]));
  return value;
}

function importSecrets(value) {
  if (Array.isArray(value)) return value.map(importSecrets);
  if (value && typeof value === "object") {
    if (typeof value.$secret === "string" && Object.keys(value).length === 1) return encryptSecret(value.$secret);
    if (value.$unreadable === true && Object.keys(value).length === 1) return "";
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, importSecrets(item)]));
  }
  return value;
}

// ---- Passphrase encryption --------------------------------------------------------------------

function checkPassphrase(passphrase) {
  if (typeof passphrase !== "string" || passphrase.length < MIN_PASSPHRASE) {
    throw new SettingsBundleError(`Use a passphrase of at least ${MIN_PASSPHRASE} characters.`, "passphrase-short");
  }
}

function seal(payload, passphrase) {
  checkPassphrase(passphrase);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    kdf: { name: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64") },
    cipher: { name: "aes-256-gcm", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") },
    data: data.toString("base64"),
  };
}

function open(sealed, passphrase) {
  if (!sealed?.kdf?.salt || !sealed?.cipher?.iv || !sealed?.data) throw new SettingsBundleError("This settings file is damaged.", "damaged");
  if (typeof passphrase !== "string" || !passphrase) throw new SettingsBundleError("Enter the passphrase the file was saved with.", "passphrase-missing");
  const params = { N: Number(sealed.kdf.N) || SCRYPT.N, r: Number(sealed.kdf.r) || SCRYPT.r, p: Number(sealed.kdf.p) || SCRYPT.p, maxmem: SCRYPT.maxmem };
  try {
    const key = crypto.scryptSync(passphrase, Buffer.from(sealed.kdf.salt, "base64"), 32, params);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.cipher.iv, "base64"));
    decipher.setAuthTag(Buffer.from(sealed.cipher.tag, "base64"));
    const text = Buffer.concat([decipher.update(Buffer.from(sealed.data, "base64")), decipher.final()]).toString("utf8");
    return JSON.parse(text);
  } catch {
    throw new SettingsBundleError("The passphrase is wrong, or the file is damaged.", "passphrase-wrong");
  }
}

// ---- Build and read ---------------------------------------------------------------------------

// rows: { config: app_config row, tables: { name: rows[] } }. Pure, so it can be tested without a database.
function buildBundle({ config = {}, tables = {} }, passphrase, { appVersion = "", now = new Date() } = {}) {
  const counts = { secrets: 0, unreadable: 0 };
  const settings = Object.fromEntries(Object.entries(config.settings || {}).filter(([key]) => !EXCLUDED_KEYS.has(key)));
  const payload = {
    settings: exportSecrets(settings, counts),
    server: {
      JF_HOST: config.JF_HOST || null,
      JF_API_KEY: config.JF_API_KEY ? { $secret: String(config.JF_API_KEY) } : null,
      REQUIRE_LOGIN: config.REQUIRE_LOGIN ?? null,
      api_keys: exportSecrets(Array.isArray(config.api_keys) ? config.api_keys.map((item) => ({ ...item, key: item?.key ? { $secret: String(item.key) } : item?.key })) : [], counts),
    },
    tables: exportSecrets(tables, counts),
  };
  if (config.JF_API_KEY) counts.secrets += 1;
  counts.secrets += (payload.server.api_keys || []).filter((item) => item?.key?.$secret).length;
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion,
    createdAt: now.toISOString(),
    // Readable without the passphrase, so a file can be recognised before it is opened.
    summary: summarise(payload, counts),
    sealed: seal(payload, passphrase),
  };
}

function summarise(payload, counts) {
  return {
    settings: Object.keys(payload.settings || {}).sort(),
    tables: Object.fromEntries(Object.entries(payload.tables || {}).map(([name, rows]) => [name, Array.isArray(rows) ? rows.length : 0])),
    jellyfin: Boolean(payload.server?.JF_HOST),
    apiKeys: (payload.server?.api_keys || []).length,
    secrets: counts.secrets,
    unreadable: counts.unreadable,
  };
}

function parseFile(input) {
  let bundle = input;
  if (Buffer.isBuffer(input) || typeof input === "string") {
    try {
      bundle = JSON.parse(String(input));
    } catch {
      throw new SettingsBundleError("This is not a JellyGlance settings file.", "not-settings");
    }
  }
  if (bundle?.format !== FORMAT) throw new SettingsBundleError("This is not a JellyGlance settings file.", "not-settings");
  if (Number(bundle.formatVersion) > FORMAT_VERSION) {
    throw new SettingsBundleError(`This settings file was made by a newer JellyGlance (${bundle.appVersion || "unknown"}). Update this server first.`, "too-new");
  }
  return bundle;
}

// Opens a file with its passphrase: { bundle, payload } or a SettingsBundleError.
function openFile(input, passphrase) {
  const bundle = parseFile(input);
  return { bundle, payload: open(bundle.sealed, passphrase) };
}

// ---- Database ---------------------------------------------------------------------------------

async function readFromDatabase(client) {
  const { rows } = await client.query('SELECT "JF_HOST", "JF_API_KEY", "REQUIRE_LOGIN", settings, api_keys FROM app_config WHERE "ID" = 1');
  const config = rows[0] || {};
  const tables = {};
  for (const table of TABLES) {
    const present = await client.query("SELECT to_regclass($1) IS NOT NULL AS ok", [`public.${table}`]);
    if (!present.rows[0]?.ok) continue;
    // Through JSON first: dates become ISO strings (they would otherwise be walked as empty objects).
    tables[table] = JSON.parse(JSON.stringify((await client.query(`SELECT * FROM "${table}"`)).rows));
  }
  return { config: JSON.parse(JSON.stringify(config)), tables };
}

async function exportFromDatabase(client, passphrase, options = {}) {
  return buildBundle(await readFromDatabase(client), passphrase, options);
}

// Applies an opened payload inside one transaction. Settings keys in the file replace the same keys
// here (history and state keys are never touched); each configuration table in the file replaces
// that table. Columns this version does not have are skipped, so a file from a slightly older or
// newer version still applies. includeJellyfin: false keeps this server's Jellyfin address and key.
async function applyToDatabase(pool, payload, { includeJellyfin = true } = {}) {
  const client = await pool.connect();
  const applied = { settings: 0, tables: {}, skippedColumns: {} };
  try {
    await client.query("BEGIN");
    // Before first-run setup connects Jellyfin there is no app_config row yet.
    await client.query('INSERT INTO app_config ("ID", "JF_HOST", "JF_API_KEY", "APP_USER", "APP_PASSWORD") SELECT 1, NULL, NULL, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM app_config WHERE "ID" = 1)');
    const settings = importSecrets(Object.fromEntries(Object.entries(payload.settings || {}).filter(([key]) => !EXCLUDED_KEYS.has(key))));
    await client.query(`UPDATE app_config SET settings = (COALESCE(settings, '{}'::json)::jsonb || $1::jsonb)::json WHERE "ID" = 1`, [settings]);
    applied.settings = Object.keys(settings).length;

    const server = payload.server || {};
    // JellyGlance API keys and the Jellyfin key are stored as plain text in their columns, so they are
    // unwrapped rather than encrypted with this server's key.
    if (Array.isArray(server.api_keys)) {
      const apiKeys = server.api_keys.map((item) => ({ ...item, key: item?.key?.$secret ?? item?.key }));
      await client.query('UPDATE app_config SET api_keys = $1::json WHERE "ID" = 1', [JSON.stringify(apiKeys)]);
    }
    if (server.REQUIRE_LOGIN != null) await client.query('UPDATE app_config SET "REQUIRE_LOGIN" = $1 WHERE "ID" = 1', [server.REQUIRE_LOGIN]);
    if (includeJellyfin && server.JF_HOST) {
      const key = server.JF_API_KEY?.$secret ?? null;
      await client.query('UPDATE app_config SET "JF_HOST" = $1, "JF_API_KEY" = $2 WHERE "ID" = 1', [server.JF_HOST, key]);
    }

    for (const table of TABLES) {
      const rows = (payload.tables || {})[table];
      if (!Array.isArray(rows)) continue;
      const present = await client.query("SELECT to_regclass($1) IS NOT NULL AS ok", [`public.${table}`]);
      if (!present.rows[0]?.ok) continue;
      const columns = (await client.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [table])).rows;
      const types = new Map(columns.map((column) => [column.column_name, column.data_type]));
      await client.query(`DELETE FROM "${table}"`);
      const skipped = new Set();
      for (const row of importSecrets(rows)) {
        const keys = Object.keys(row).filter((key) => {
          if (types.has(key)) return true;
          skipped.add(key);
          return false;
        });
        if (!keys.length) continue;
        const values = keys.map((key) => (["json", "jsonb"].includes(types.get(key)) && row[key] != null ? JSON.stringify(row[key]) : row[key]));
        await client.query(`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(", ")}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(", ")})`, values);
      }
      // Keep id sequences ahead of the imported ids.
      const serial = await client.query("SELECT pg_get_serial_sequence($1, 'id') AS seq", [`public.${table}`]).catch(() => ({ rows: [] }));
      if (serial.rows[0]?.seq) await client.query(`SELECT setval($1, GREATEST((SELECT COALESCE(MAX(id), 0) FROM "${table}"), 1))`, [serial.rows[0].seq]);
      applied.tables[table] = rows.length;
      if (skipped.size) applied.skippedColumns[table] = [...skipped];
    }
    await client.query("COMMIT");
    return applied;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  FORMAT,
  EXTENSION,
  MIN_PASSPHRASE,
  EXCLUDED_KEYS,
  TABLES,
  SettingsBundleError,
  buildBundle,
  parseFile,
  openFile,
  exportSecrets,
  importSecrets,
  exportFromDatabase,
  applyToDatabase,
};
