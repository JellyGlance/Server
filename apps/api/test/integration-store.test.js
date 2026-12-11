const test = require("node:test");
const assert = require("node:assert/strict");

// In-memory app_config row in place of Postgres.
const row = { settings: {} };
const writes = [];
require.cache[require.resolve("../db")] = {
  exports: {
    query: async (sql, params) => {
      if (/^\s*SELECT/i.test(sql)) return { rows: [{ settings: structuredClone(row.settings) }] };
      writes.push(params[0]);
      row.settings = { ...row.settings, ...structuredClone(params[0]) };
      return { rows: [] };
    },
  },
};

const store = require("../classes/integration-store");

function withSecret(secret, fn) {
  const saved = { JWT_SECRET: process.env.JWT_SECRET, INTEGRATION_SECRET_KEY: process.env.INTEGRATION_SECRET_KEY };
  delete process.env.INTEGRATION_SECRET_KEY;
  process.env.JWT_SECRET = secret;
  return Promise.resolve(fn()).finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("keys saved under another secret are flagged, kept, and never overwritten", async () => {
  // As a 1.4.3 install stores them: encrypted, with a duplicate instance id to repair.
  const cipher = await withSecret("old-secret", () => store.encryptSecret("sonarr-key"));
  row.settings = {
    Integrations: {
      arrApps: [
        { name: "Sonarr", instanceId: "Sonarr-0", connected: true, values: { url: "http://s", secret: cipher } },
        { name: "Radarr", instanceId: "Sonarr-0", connected: true, values: { url: "http://r", secret: "" } },
      ],
      clients: [],
      thirdParty: [],
    },
  };

  await withSecret("new-secret", async () => {
    const read = await store.getIntegrations();
    assert.equal(read.arrApps[0].secretUnreadable, true);
    assert.equal(read.arrApps[0].values.secret, "");
    assert.equal(read.arrApps[1].secretUnreadable, undefined, "no key saved is not unreadable");
    assert.notEqual(read.arrApps[0].instanceId, read.arrApps[1].instanceId);

    // The id repair wrote the stored ciphertext back untouched.
    assert.equal(row.settings.Integrations.arrApps[0].values.secret, cipher);

    // Saving the page back (key blank, flag present) keeps the key and does not store the flag.
    await store.saveIntegrations(read);
    assert.equal(row.settings.Integrations.arrApps[0].values.secret, cipher);
    assert.equal("secretUnreadable" in row.settings.Integrations.arrApps[0], false);
  });

  // Back on the original secret the same key reads normally.
  await withSecret("old-secret", async () => {
    const read = await store.getIntegrations();
    assert.equal(read.arrApps[0].values.secret, "sonarr-key");
    assert.equal(read.arrApps[0].secretUnreadable, undefined);
  });
});
