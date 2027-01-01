// Saved secrets (integration API keys, webhook URLs, SMTP and OIDC secrets, tokens) are stored in
// app_config.settings AES-256-GCM encrypted with a key derived from INTEGRATION_SECRET_KEY or
// JWT_SECRET. A backup restored on a server with a different secret brings them back unreadable.
// Backups deliberately never hold them in plain text, so instead the old server's secret can be
// given once: every value it opens is re-encrypted with this server's key. Nothing is stored.
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require("crypto");

const PREFIX = "jgenc:v1:";

function deriveKey(secret) {
  if (!secret || typeof secret !== "string") return null;
  return createHash("sha256").update(secret).digest();
}

function currentKey(env = process.env) {
  return deriveKey(env.INTEGRATION_SECRET_KEY || env.JWT_SECRET);
}

function isEncrypted(value) {
  return typeof value === "string" && value.startsWith(PREFIX);
}

function decryptWith(value, key) {
  if (!key || !isEncrypted(value)) return null;
  try {
    const payload = Buffer.from(value.slice(PREFIX.length), "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
    decipher.setAuthTag(payload.subarray(12, 28));
    return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function encryptWith(plain, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64")}`;
}

// Calls visit(value) for every string in a JSON value and rebuilds it with what visit returns.
function mapStrings(value, visit) {
  if (typeof value === "string") return visit(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, visit));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, visit)]));
  }
  return value;
}

function scanSecrets(settings, key) {
  let total = 0;
  let locked = 0;
  mapStrings(settings || {}, (value) => {
    if (isEncrypted(value)) {
      total += 1;
      if (decryptWith(value, key) === null) locked += 1;
    }
    return value;
  });
  return { total, locked };
}

// Re-encrypts, with `key`, every secret this server cannot read but one of `oldSecrets` can.
function rekeySettings(settings, oldSecrets, key) {
  const oldKeys = (oldSecrets || []).map(deriveKey).filter(Boolean);
  let unlocked = 0;
  let stillLocked = 0;
  const next = mapStrings(settings || {}, (value) => {
    if (!isEncrypted(value) || decryptWith(value, key) !== null) return value;
    for (const oldKey of oldKeys) {
      const plain = decryptWith(value, oldKey);
      if (plain !== null) {
        unlocked += 1;
        return encryptWith(plain, key);
      }
    }
    stillLocked += 1;
    return value;
  });
  return { settings: next, unlocked, stillLocked };
}

async function getLockedSecretStatus(db = require("../db")) {
  const { rows } = await db.query('SELECT settings FROM app_config WHERE "ID"=1');
  return scanSecrets(rows?.[0]?.settings || {}, currentKey());
}

// Runs in one transaction with the settings row locked, so a settings save made at the same moment is
// neither lost nor overwritten, and fails loudly if the row could not be updated.
async function unlockSecrets(oldSecret, db = require("../db")) {
  const key = currentKey();
  if (!key) throw Object.assign(new Error("This server has no JWT_SECRET or INTEGRATION_SECRET_KEY set."), { statusCode: 500 });
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query('SELECT settings FROM app_config WHERE "ID"=1 FOR UPDATE');
    if (!rows?.length) throw Object.assign(new Error("The app settings row is missing."), { statusCode: 500 });
    const result = rekeySettings(rows[0].settings || {}, [String(oldSecret || "")], key);
    if (result.unlocked > 0) {
      const update = await client.query('UPDATE app_config SET settings=$1 WHERE "ID"=1', [result.settings]);
      if (update.rowCount !== 1) throw Object.assign(new Error("The unlocked keys could not be saved."), { statusCode: 500 });
    }
    await client.query("COMMIT");
    return { unlocked: result.unlocked, stillLocked: result.stillLocked };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { PREFIX, deriveKey, currentKey, decryptWith, encryptWith, scanSecrets, rekeySettings, getLockedSecretStatus, unlockSecrets };
