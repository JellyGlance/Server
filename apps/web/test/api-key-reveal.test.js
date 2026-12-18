import { test } from "node:test";
import assert from "node:assert/strict";

import { expiryFromDateInput, findNewKey, isKeyExpired, toDateInputValue } from "../src/lib/api-key-reveal.js";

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

test("a date input value expires at the end of that local day", () => {
  const iso = expiryFromDateInput("2027-01-31");
  const date = new Date(iso);
  assert.equal(toDateInputValue(date), "2027-01-31");
  assert.equal(date.getHours(), 23);
  assert.equal(date.getMinutes(), 59);
});

test("blank or malformed date input means no expiry", () => {
  for (const value of ["", null, undefined, "31/01/2027", "2027-1-31"]) {
    assert.equal(expiryFromDateInput(value), null);
  }
});

test("toDateInputValue round-trips and ignores bad values", () => {
  assert.equal(toDateInputValue(""), "");
  assert.equal(toDateInputValue("nope"), "");
  assert.equal(toDateInputValue(new Date(2027, 0, 5, 9, 30)), "2027-01-05");
});

test("isKeyExpired only for a parseable time that has passed", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  assert.equal(isKeyExpired(null, now), false);
  assert.equal(isKeyExpired("garbage", now), false);
  assert.equal(isKeyExpired("2026-12-17T11:00:00Z", now), true);
  assert.equal(isKeyExpired("2026-12-18T11:00:00Z", now), false);
});
