const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeAppConfig } = require("./fake-app-config");

const fake = createFakeAppConfig();
require.cache[require.resolve("../db")] = { exports: fake.db };

const { mergeSettings, updateSettings } = require("../classes/app-settings");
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

// Starts a locked settings change that waits inside the transaction until finish() is called.
function startPausedUpdate(mutate) {
  let finish;
  let entered;
  const inside = new Promise((resolve) => (entered = resolve));
  const gate = new Promise((resolve) => (finish = resolve));
  const done = updateSettings(async (settings) => {
    entered();
    await gate;
    mutate(settings);
  }, fake.db);
  return { inside, finish, done };
}

test("mergeSettings replaces only the keys it is given", async () => {
  fake.row.settings = { EXTERNAL_URL: "http://old", label: "kept" };
  await mergeSettings({ EXTERNAL_URL: "http://new" }, fake.db);
  assert.deepEqual(fake.row.settings, { EXTERNAL_URL: "http://new", label: "kept" });
});

test("updateSettings writes nothing when settings are unchanged, and nothing when it throws", async () => {
  fake.row.settings = { label: "kept" };
  fake.statements.length = 0;
  assert.equal(await updateSettings(() => "result", fake.db), "result");
  assert.equal(fake.statements.includes("UPDATE"), false);
  assert.equal(fake.statements.at(-1), "COMMIT");

  await assert.rejects(
    updateSettings((settings) => {
      settings.label = "changed";
      throw new Error("refused");
    }, fake.db),
    /refused/
  );
  assert.equal(fake.row.settings.label, "kept");
  assert.equal(fake.statements.at(-1), "ROLLBACK");
});

test("a write waiting on the row lock applies to the settings committed before it, not the ones it would have read", async () => {
  fake.row.settings = { ExcludedUsers: ["a"], label: "kept" };
  const unlock = startPausedUpdate((settings) => {
    settings.label = "changed while the other write waited";
  });
  await unlock.inside;

  // Both block on the lock held above; a whole-document write of what they read now would undo it.
  const toggle = updateSettings((settings) => {
    settings.ExcludedUsers = [...settings.ExcludedUsers, "b"];
  }, fake.db);
  const merge = mergeSettings({ EXTERNAL_URL: "http://new" }, fake.db);

  unlock.finish();
  await Promise.all([unlock.done, toggle, merge]);
  assert.deepEqual(fake.row.settings, {
    ExcludedUsers: ["a", "b"],
    label: "changed while the other write waited",
    EXTERNAL_URL: "http://new",
  });
});

test("saving integrations during the saved-key unlock keeps the re-encrypted key", async () => {
  const oldCipher = await withSecret("old-secret", () => store.encryptSecret("sonarr-key"));
  fake.row.settings = {
    Integrations: {
      arrApps: [{ name: "Sonarr", instanceId: "Sonarr-0", connected: true, values: { url: "http://s", secret: oldCipher } }],
      clients: [],
      thirdParty: [],
    },
  };

  await withSecret("new-secret", async () => {
    // The settings page was loaded before the unlock: the key is unreadable and sent back blank.
    const page = await store.getIntegrations();
    assert.equal(page.arrApps[0].secretUnreadable, true);

    // The unlock (as secret-rekey.js does it) re-encrypts the key under the row lock.
    const newCipher = store.encryptSecret("sonarr-key");
    const unlock = startPausedUpdate((settings) => {
      settings.Integrations.arrApps[0].values.secret = newCipher;
    });
    await unlock.inside;

    // Saved while the unlock is still running. Reading the old key here and writing it back
    // after the unlock commits would undo the unlock.
    const save = store.saveIntegrations({ ...page, arrApps: [{ ...page.arrApps[0], values: { ...page.arrApps[0].values, url: "http://sonarr" } }] });
    unlock.finish();
    await Promise.all([unlock.done, save]);

    const stored = fake.row.settings.Integrations.arrApps[0];
    assert.equal(stored.values.url, "http://sonarr");
    assert.equal(stored.values.secret, newCipher);
    assert.equal((await store.getIntegrations()).arrApps[0].values.secret, "sonarr-key");
  });
});
