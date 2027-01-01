import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { attentionItemLabel, dismissAllAttention, groupAttentionItems } from "../src/lib/attention-items.js";

describe("groupAttentionItems", () => {
  test("merges repeated keys into one item with a count", () => {
    const items = Array.from({ length: 5 }, () => ({ key: "digest:webhook:Discord delivery failed", label: "Discord delivery failed", type: "webhook" }));
    items.push({ key: "backup:missing", label: "Backup is stale or missing", type: "backup" });
    const grouped = groupAttentionItems(items);
    assert.equal(grouped.length, 2);
    assert.equal(grouped[0].count, 5);
    assert.equal(grouped[1].count, 1);
  });

  test("keeps the first link it sees and skips empty entries", () => {
    const grouped = groupAttentionItems([null, { key: "a", label: "A" }, { key: "a", label: "A", to: "/x" }]);
    assert.deepEqual(grouped, [{ key: "a", label: "A", to: "/x", count: 2 }]);
  });
});

describe("attentionItemLabel", () => {
  test("adds the count only for repeats", () => {
    assert.equal(attentionItemLabel({ label: "A", count: 1 }), "A");
    assert.equal(attentionItemLabel({ label: "A", count: 3 }), "A ×3");
  });
});

describe("dismissAllAttention", () => {
  test("stamps every visible key and keeps earlier dismissals", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const next = dismissAllAttention({ old: "2026-01-01T00:00:00.000Z" }, [{ key: "a" }, { key: "b" }], now);
    assert.deepEqual(next, { old: "2026-01-01T00:00:00.000Z", a: now.toISOString(), b: now.toISOString() });
  });
});
