import { test } from "node:test";
import assert from "node:assert/strict";

import { findNewKey } from "../src/lib/api-key-reveal.js";

test("finds the key that was added", () => {
  const before = [{ name: "Homarr", key: "a" }];
  const after = [{ name: "Homarr", key: "a" }, { name: "Homepage", key: "b" }];
  assert.deepEqual(findNewKey(before, after), { name: "Homepage", key: "b" });
});

test("finds the first key when there were none", () => {
  assert.deepEqual(findNewKey([], [{ name: "Homarr", key: "a" }]), { name: "Homarr", key: "a" });
});

test("returns null when nothing new came back", () => {
  const keys = [{ name: "Homarr", key: "a" }];
  assert.equal(findNewKey(keys, keys), null);
  assert.equal(findNewKey(keys, []), null);
});

test("ignores entries without a key and handles missing lists", () => {
  assert.equal(findNewKey(undefined, [{ name: "broken" }]), null);
  assert.equal(findNewKey(undefined, undefined), null);
});
