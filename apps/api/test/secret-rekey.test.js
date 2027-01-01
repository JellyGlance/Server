const test = require("node:test");
const assert = require("node:assert/strict");
const { deriveKey, decryptWith, encryptWith, scanSecrets, rekeySettings, unlockSecrets } = require("../classes/secret-rekey");

const oldKey = deriveKey("old-server-secret");
const newKey = deriveKey("new-server-secret");

function restoredSettings() {
  return {
    Integrations: {
      arrApps: [{ type: "sonarr", apiKey: encryptWith("sonarr-key", oldKey) }],
      thirdParty: [{ type: "seerr", apiKey: encryptWith("seerr-key", oldKey) }],
    },
    Webhooks: [{ urlSecret: encryptWith("https://hook", newKey) }],
    label: "not a secret",
  };
}

test("scanSecrets counts secrets this server cannot read", () => {
  assert.deepEqual(scanSecrets(restoredSettings(), newKey), { total: 3, locked: 2 });
});

test("rekeySettings re-encrypts old secrets with the current key and leaves the rest alone", () => {
  const before = restoredSettings();
  const { settings, unlocked, stillLocked } = rekeySettings(before, ["old-server-secret"], newKey);
  assert.equal(unlocked, 2);
  assert.equal(stillLocked, 0);
  assert.equal(decryptWith(settings.Integrations.arrApps[0].apiKey, newKey), "sonarr-key");
  assert.equal(decryptWith(settings.Integrations.thirdParty[0].apiKey, newKey), "seerr-key");
  assert.equal(settings.Webhooks[0].urlSecret, before.Webhooks[0].urlSecret);
  assert.equal(settings.label, "not a secret");
  assert.equal(scanSecrets(settings, newKey).locked, 0);
});

test("a wrong old secret unlocks nothing", () => {
  const result = rekeySettings(restoredSettings(), ["wrong"], newKey);
  assert.equal(result.unlocked, 0);
  assert.equal(result.stillLocked, 2);
});

test("unlockSecrets saves only when something was unlocked", async () => {
  const previous = { JWT_SECRET: process.env.JWT_SECRET, INTEGRATION_SECRET_KEY: process.env.INTEGRATION_SECRET_KEY };
  process.env.JWT_SECRET = "new-server-secret";
  delete process.env.INTEGRATION_SECRET_KEY;
  try {
    const writes = [];
    const statements = [];
    let updateRowCount = 1;
    const fakeDb = {
      pool: {
        async connect() {
          return {
            async query(sql, params) {
              statements.push(sql.split(" ")[0]);
              if (sql.startsWith("UPDATE")) {
                writes.push(params[0]);
                return { rowCount: updateRowCount, rows: [] };
              }
              if (sql.startsWith("SELECT")) return { rows: [{ settings: restoredSettings() }] };
              return { rows: [] };
            },
            release() {},
          };
        },
      },
    };
    assert.deepEqual(await unlockSecrets("wrong", fakeDb), { unlocked: 0, stillLocked: 2 });
    assert.equal(writes.length, 0);
    assert.deepEqual(await unlockSecrets("old-server-secret", fakeDb), { unlocked: 2, stillLocked: 0 });
    assert.equal(writes.length, 1);
    assert.equal(decryptWith(writes[0].Integrations.arrApps[0].apiKey, newKey), "sonarr-key");
    assert.ok(statements.includes("BEGIN") && statements.includes("COMMIT"));
    updateRowCount = 0;
    await assert.rejects(unlockSecrets("old-server-secret", fakeDb), /could not be saved/);
    assert.equal(statements.at(-1), "ROLLBACK");
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
