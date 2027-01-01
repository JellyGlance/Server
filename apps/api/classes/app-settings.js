// Writes to app_config.settings. Never write back a whole settings document read earlier:
// anything another request committed in between is lost (for example, restoring old encrypted
// keys right after the saved-key unlock re-encrypted them). Use one of these instead.

function parseSettings(value) {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) || {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" ? value : {};
}

// getConfig() caches settings for a few seconds; drop that copy so the change is seen at once.
function clearConfigCache() {
  const Config = require("./config");
  new Config().clearCache();
}

// Replaces the given top-level keys and leaves every other key as stored. Use it when the new
// values don't depend on what is stored now.
async function mergeSettings(patch, database = require("../db")) {
  await database.query(
    `UPDATE app_config SET settings = (COALESCE(settings, '{}'::json)::jsonb || $1::jsonb)::json WHERE "ID" = 1`,
    [JSON.stringify(patch)]
  );
  clearConfigCache();
}

// Reads settings under the app_config row lock, lets `mutate` change them in place, and writes
// them back in the same transaction, so nothing can commit in between. Use it when the new value
// depends on the stored one. Keep `mutate` quick (no network calls): the row stays locked while it
// runs. It gets { exists, client }: whether the row exists, and the transaction's client for
// other app_config columns that must change together with settings. Nothing is written when
// `mutate` leaves settings unchanged. Returns whatever `mutate` returns.
async function updateSettings(mutate, database = require("../db")) {
  const client = await database.pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query('SELECT settings FROM app_config WHERE "ID" = 1 FOR UPDATE');
    const exists = rows.length > 0;
    const settings = parseSettings(rows[0]?.settings);
    const before = JSON.stringify(settings);
    const result = await mutate(settings, { exists, client });
    if (exists && JSON.stringify(settings) !== before) {
      await client.query('UPDATE app_config SET settings = $1 WHERE "ID" = 1', [settings]);
    }
    await client.query("COMMIT");
    clearConfigCache();
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// An updateSettings built from injected getSettings/mergeSettings deps, for code that tests swap
// those in on. It writes back only the top-level keys mutate changed, but it is not locked:
// production code gets the real updateSettings.
function updateVia(getSettings, mergeSettings) {
  return async (mutate) => {
    const settings = structuredClone((await getSettings()) || {});
    const before = structuredClone(settings);
    const result = await mutate(settings, { exists: true });
    const patch = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(settings)])) {
      if (JSON.stringify(before[key]) !== JSON.stringify(settings[key])) patch[key] = settings[key] === undefined ? null : settings[key];
    }
    if (Object.keys(patch).length) await mergeSettings(patch);
    return result;
  };
}

module.exports = { mergeSettings, updateSettings, updateVia, parseSettings };
