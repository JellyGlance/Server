const test = require("node:test");
const assert = require("node:assert/strict");

const bundle = require("../classes/settings-bundle");
const { encryptSecret, decryptSecret } = require("../classes/integration-store");

function withSecret(secret, fn) {
  const saved = process.env.JWT_SECRET;
  const savedKey = process.env.INTEGRATION_SECRET_KEY;
  delete process.env.INTEGRATION_SECRET_KEY;
  process.env.JWT_SECRET = secret;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = saved;
    if (savedKey !== undefined) process.env.INTEGRATION_SECRET_KEY = savedKey;
  }
}

function sample() {
  return {
    config: {
      JF_HOST: "http://jellyfin:8096",
      JF_API_KEY: "jf-key",
      REQUIRE_LOGIN: true,
      api_keys: [{ name: "Homepage", key: "jg-key", scope: "widgets" }],
      settings: {
        Integrations: { arrApps: [{ name: "Sonarr", values: { url: "http://s", secret: encryptSecret("sonarr-key") } }] },
        BackupSchedules: [{ id: "night", name: "Nightly" }],
        AdminAuditLog: [{ action: "x" }],
        IntegrationData: { calendar: { releases: [1, 2, 3] } },
      },
    },
    tables: { webhooks: [{ id: 3, name: "Discord", url: "https://discord.example/hook/token" }] },
  };
}

test("a settings file made on one server opens on another with a different secret", () => {
  const file = withSecret("old-server", () => bundle.buildBundle(sample(), "correct horse", { appVersion: "1.4.4" }));
  const text = JSON.stringify(file);
  assert.equal(file.format, bundle.FORMAT);
  assert.doesNotMatch(text, /sonarr-key|jf-key|jg-key|discord\.example/, "nothing readable without the passphrase");
  assert.deepEqual(file.summary.settings, ["BackupSchedules", "Integrations"], "history and caches stay behind");
  assert.equal(file.summary.tables.webhooks, 1);
  assert.equal(file.summary.secrets, 3);

  withSecret("new-server", () => {
    const { payload } = bundle.openFile(text, "correct horse");
    const settings = bundle.importSecrets(payload.settings);
    const stored = settings.Integrations.arrApps[0].values.secret;
    assert.match(stored, /^jgenc:v1:/, "re-encrypted with the new server's key");
    assert.equal(decryptSecret(stored), "sonarr-key");
    assert.equal(payload.server.JF_API_KEY.$secret, "jf-key");
    assert.equal(payload.tables.webhooks[0].url, "https://discord.example/hook/token");
  });
});

test("a wrong passphrase, a short one, or another file are refused clearly", () => {
  const file = bundle.buildBundle(sample(), "correct horse");
  assert.throws(() => bundle.openFile(JSON.stringify(file), "wrong horse"), { code: "passphrase-wrong" });
  assert.throws(() => bundle.buildBundle(sample(), "short"), { code: "passphrase-short" });
  assert.throws(() => bundle.openFile('{"hello":1}', "correct horse"), { code: "not-settings" });
  assert.throws(() => bundle.openFile(JSON.stringify({ ...file, formatVersion: 99 }), "correct horse"), { code: "too-new" });
});

test("keys this server cannot read are marked, not exported as garbage", () => {
  const config = withSecret("old-server", () => sample().config);
  const file = withSecret("other", () => bundle.buildBundle({ config, tables: {} }, "correct horse"));
  assert.equal(file.summary.unreadable, 1);
  const { payload } = bundle.openFile(JSON.stringify(file), "correct horse");
  assert.equal(bundle.importSecrets(payload.settings).Integrations.arrApps[0].values.secret, "");
});
