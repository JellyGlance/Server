const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeAppConfig } = require("./fake-app-config");

// Writers that change one settings key from what is stored. Started together, each must see the
// other's change: written from an earlier read, the last one would drop the first.
const fake = createFakeAppConfig();
require.cache[require.resolve("../db")] = { exports: fake.db };

const wrapped = require("../classes/wrapped-delivery");
const WebhookManager = require("../classes/webhook-manager");

const admin = { admin: true };

test("two recap deliveries saved at once are both kept", async () => {
  fake.row.settings = {};
  await Promise.all([
    wrapped.saveSubscription({ userId: "u1", userName: "One", email: "one@example.com" }, admin),
    wrapped.saveSubscription({ userId: "u2", userName: "Two", email: "two@example.com" }, admin),
  ]);
  const saved = fake.row.settings.WrappedDelivery.subscriptions.map((sub) => sub.userId).sort();
  assert.deepEqual(saved, ["u1", "u2"]);
});

test("editing a recap delivery keeps a send result recorded since the edit read it", async () => {
  fake.row.settings = {};
  const sub = await wrapped.saveSubscription({ userId: "u1", userName: "One", email: "one@example.com" }, admin);
  // A send finishes between the edit's read and its write.
  const stored = fake.row.settings.WrappedDelivery.subscriptions[0];
  const edit = wrapped.saveSubscription({ id: sub.id, email: "new@example.com" }, admin);
  stored.lastSentPeriod = "2026-12-21";
  stored.lastResult = { ok: true };
  await edit;
  const [after] = fake.row.settings.WrappedDelivery.subscriptions;
  assert.equal(after.email, "new@example.com");
  assert.equal(after.lastSentPeriod, "2026-12-21");
  assert.deepEqual(after.lastResult, { ok: true });
});

test("quiet-hours playback queued at the same time is all kept", async () => {
  fake.row.settings = { WebhookQuietHours: { enabled: true } };
  const manager = new WebhookManager();
  await Promise.all([
    manager.queueQuietPlayback("playback_started", { UserName: "a", ItemName: "One" }),
    manager.queueQuietPlayback("playback_started", { UserName: "b", ItemName: "Two" }),
    manager.queueQuietPlayback("playback_ended", { UserName: "c", ItemName: "Three" }),
  ]);
  assert.deepEqual(fake.row.settings.WebhookQuietBuffer.map((row) => row.title).sort(), ["One", "Three", "Two"]);
});
