const db = require("../db");
const appSettings = require("./app-settings");
const { normalizeArrApps, arrAppsChanged, matchExistingIntegration } = require("./arr-instances");
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require("crypto");

const defaultIntegrations = {
  arrApps: [],
  clients: [],
  thirdParty: [],
};

const defaultData = {
  calendar: {
    releases: [],
    sources: [],
    syncedAt: null,
  },
  downloads: {
    items: [],
    clients: [],
    syncedAt: null,
  },
  invites: {
    sources: [],
    items: [],
    syncedAt: null,
  },
  autobrr: {
    hits: [],
    syncedAt: null,
  },
};

const maxHealthHistoryEntries = 50;
const encryptedSecretPrefix = "jgenc:v1:";

function getEncryptionKey() {
  const secret = process.env.INTEGRATION_SECRET_KEY || process.env.JWT_SECRET;
  if (!secret) {
    return null;
  }

  return createHash("sha256").update(secret).digest();
}

function encryptSecret(secret) {
  if (!secret || typeof secret !== "string" || secret.startsWith(encryptedSecretPrefix)) {
    return secret;
  }

  const key = getEncryptionKey();
  if (!key) {
    return secret;
  }

  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${encryptedSecretPrefix}${Buffer.concat([iv, authTag, encrypted]).toString("base64")}`;
}

function decryptSecret(secret) {
  if (!secret || typeof secret !== "string" || !secret.startsWith(encryptedSecretPrefix)) {
    return secret;
  }

  const key = getEncryptionKey();
  if (!key) {
    return "";
  }

  try {
    const payload = Buffer.from(secret.slice(encryptedSecretPrefix.length), "base64");
    const iv = payload.subarray(0, 12);
    const authTag = payload.subarray(12, 28);
    const encrypted = payload.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch (error) {
    // Once per process: every read retries, and the cause (a changed JWT_SECRET or
    // INTEGRATION_SECRET_KEY) does not change until restart. The UI flags the affected apps.
    if (!decryptFailureLogged) {
      decryptFailureLogged = true;
      console.error(
        "Unable to decrypt integration secret:",
        error.message,
        "- saved API keys need re-entering if JWT_SECRET or INTEGRATION_SECRET_KEY changed. Further failures are not logged."
      );
    }
    return "";
  }
}

let decryptFailureLogged = false;

function isEncryptedSecret(secret) {
  return typeof secret === "string" && secret.startsWith(encryptedSecretPrefix);
}

// Decrypted copy for callers, with secretUnreadable on any app whose key is saved but cannot be
// decrypted. The flag is for display only; saveIntegrations drops it.
function decryptIntegrations(stored) {
  const decrypted = mapIntegrationSecrets(stored, decryptSecret);
  for (const listName of ["arrApps", "clients", "thirdParty"]) {
    decrypted[listName] = decrypted[listName].map((integration, index) => {
      const storedSecret = stored?.[listName]?.[index]?.values?.secret;
      const unreadable = isEncryptedSecret(storedSecret) && !integration.values.secret;
      const { secretUnreadable, ...rest } = integration;
      return unreadable ? { ...rest, secretUnreadable: true } : rest;
    });
  }
  return decrypted;
}

function mapIntegrationSecrets(integrations, mapper) {
  return {
    ...defaultIntegrations,
    ...(integrations || {}),
    arrApps: (integrations?.arrApps || []).map((integration) => ({
      ...integration,
      values: {
        ...(integration.values || {}),
        secret: mapper(integration.values?.secret),
      },
    })),
    clients: (integrations?.clients || []).map((integration) => ({
      ...integration,
      values: {
        ...(integration.values || {}),
        secret: mapper(integration.values?.secret),
      },
    })),
    thirdParty: (integrations?.thirdParty || []).map((integration) => ({
      ...integration,
      values: {
        ...(integration.values || {}),
        secret: mapper(integration.values?.secret),
      },
    })),
  };
}

async function getSettings() {
  const result = await db.query('SELECT settings FROM app_config where "ID"=1');
  // db.query() returns [] on failure; never treat that as empty settings, or a
  // later save could write defaults over the real ones.
  if (!Array.isArray(result?.rows)) throw new Error("Settings unavailable: database query failed");
  const settings = result.rows[0]?.settings || {};
  return settings;
}

// Replaces the given top-level keys. Only for values that don't come from what is stored now;
// otherwise use updateSettings so a change committed since the read is not undone.
async function saveSettings(settings) {
  await appSettings.mergeSettings(settings, db);
}

// Changes settings in place under the row lock (see app-settings.js).
function updateSettings(mutate) {
  return appSettings.updateSettings(mutate, db);
}

function withDefaultIntegrations(settings) {
  return {
    ...defaultIntegrations,
    ...(settings.Integrations || {}),
  };
}

async function getIntegrations() {
  const integrations = withDefaultIntegrations(await getSettings());
  // Ids are fixed on the stored form, so a key that cannot be decrypted is written back as it was
  // instead of as an empty string. encryptSecret leaves already-encrypted values untouched.
  let unique = normalizeArrApps(integrations);
  if (arrAppsChanged(integrations, unique)) {
    // Persist uniqued ids and stored kinds so a later read does not assign different ones.
    // Repeated under the lock so a save committed since the read above is not undone.
    unique = await updateSettings((settings) => {
      const current = withDefaultIntegrations(settings);
      const repaired = normalizeArrApps(current);
      if (arrAppsChanged(current, repaired)) settings.Integrations = mapIntegrationSecrets(repaired, encryptSecret);
      return repaired;
    });
  }
  return decryptIntegrations(unique);
}

async function saveIntegrations(integrations) {
  const savedIntegrations = await updateSettings((settings) => {
    settings.Integrations = mergeIncomingIntegrations(withDefaultIntegrations(settings), integrations);
    return settings.Integrations;
  });
  return decryptIntegrations(savedIntegrations);
}

function mergeIncomingIntegrations(currentIntegrations, integrations) {
  const nextIntegrations = {
    ...defaultIntegrations,
    ...(integrations || {}),
  };

  // Settings saves submit all integrations together. Preserve an existing
  // secret when a form that edits another integration sends it back blank.
  for (const listName of ["arrApps", "clients", "thirdParty"]) {
    const currentList = Array.isArray(currentIntegrations[listName]) ? currentIntegrations[listName] : [];
    const incomingList = Array.isArray(nextIntegrations[listName]) ? nextIntegrations[listName] : [];
    nextIntegrations[listName] = incomingList.map((incoming) => {
      // secretUnreadable is display state from getIntegrations, never stored.
      const { secretUnreadable, ...integration } = incoming || {};
      const current = matchExistingIntegration(currentList, integration, incomingList);
      const incomingSecret = integration.values?.secret;
      if (incomingSecret || !current?.values?.secret) return integration;

      return {
        ...integration,
        values: {
          ...(integration.values || {}),
          secret: current.values.secret,
        },
      };
    });
  }

  return mapIntegrationSecrets(
    normalizeArrApps(nextIntegrations),
    encryptSecret
  );
}

async function getIntegrationData() {
  const settings = await getSettings();
  return {
    calendar: {
      ...defaultData.calendar,
      ...(settings.IntegrationData?.calendar || {}),
    },
    downloads: {
      ...defaultData.downloads,
      ...(settings.IntegrationData?.downloads || {}),
    },
    invites: {
      ...defaultData.invites,
      ...(settings.IntegrationData?.invites || {}),
    },
    autobrr: {
      hits: [],
      syncedAt: null,
      ...(settings.IntegrationData?.autobrr || {}),
    },
    cleanuparr: {
      events: [],
      handled: {},
      lastEventAt: null,
      ...(settings.IntegrationData?.cleanuparr || {}),
    },
  };
}

async function saveIntegrationData(partialData) {
  return updateSettings((settings) => {
    settings.IntegrationData = {
      ...defaultData,
      ...(settings.IntegrationData || {}),
      ...(partialData || {}),
    };
    return settings.IntegrationData;
  });
}

async function getIntegrationHealthHistory() {
  const settings = await getSettings();
  return Array.isArray(settings.IntegrationHealthHistory) ? settings.IntegrationHealthHistory : [];
}

async function saveIntegrationHealthResults(results = []) {
  const historyEntries = results.map((result) => ({
    ...result,
    checkedAt: result.checkedAt || new Date().toISOString(),
  }));
  return updateSettings((settings) => {
    const currentHistory = Array.isArray(settings.IntegrationHealthHistory) ? settings.IntegrationHealthHistory : [];
    settings.IntegrationHealthHistory = [...historyEntries, ...currentHistory].slice(0, maxHealthHistoryEntries);
    return settings.IntegrationHealthHistory;
  });
}

module.exports = {
  getIntegrations,
  saveIntegrations,
  getIntegrationData,
  saveIntegrationData,
  getIntegrationHealthHistory,
  saveIntegrationHealthResults,
  encryptSecret,
  decryptSecret,
  getSettings,
  saveSettings,
  updateSettings,
};
