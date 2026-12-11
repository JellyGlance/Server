const test = require("node:test");
const assert = require("node:assert/strict");

const verify = require("../classes/backup-verify");

function deps({ last = null, available = true, files = [] } = {}) {
  const writes = [];
  return {
    writes,
    now: () => new Date("2026-12-10T12:00:00Z"),
    backupDir: "/tmp/none",
    listFiles: () => files,
    getSettings: async () => ({ [verify.SETTINGS_KEY]: last }),
    mergeSettings: async (patch) => writes.push(patch),
    full: { getCapabilities: async () => ({ available, reason: available ? null : "tools-missing" }) },
    connect: async () => {
      throw new Error("not used");
    },
  };
}

test("the weekly restore test waits a week and stays off when automation is", async () => {
  const recent = deps({ last: { at: "2026-12-08T12:00:00Z", ok: true } });
  assert.equal(await verify.maybeVerify(recent), null, "tested two days ago");

  const due = deps({ last: { at: "2026-12-01T12:00:00Z", ok: true } });
  const result = await verify.maybeVerify(due);
  assert.equal(result.ok, null, "no backup to test is recorded, not failed");
  assert.match(result.error, /no Database or Full backup/);
  assert.equal(due.writes.length, 1);

  process.env.JG_DISABLE_SERVER_AUTOMATION = "1";
  try {
    assert.equal(await verify.maybeVerify(deps()), null);
  } finally {
    delete process.env.JG_DISABLE_SERVER_AUTOMATION;
  }
});

test("missing database tools are reported, not treated as a failed backup", async () => {
  const result = await verify.verifyLatest(deps({ available: false }));
  assert.equal(result.ok, null);
  assert.match(result.error, /tools-missing/);
});
