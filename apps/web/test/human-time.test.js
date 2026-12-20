import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { significantParts, splitSeconds } from "../src/lib/human-time.js";

const words = (seconds) => significantParts(splitSeconds(seconds)).map(([value, unit]) => `${value} ${unit}`).join(" ");

describe("significantParts", () => {
  test("keeps one unit once it reaches 10, two while it is small", () => {
    assert.equal(words(41 * 60 + 56), "41 minute");
    assert.equal(words(3600 + 29 * 60 + 56), "1 hour 29 minute");
    assert.equal(words(85 * 86400 + 2 * 3600 + 45 * 60), "85 day");
    assert.equal(words(86400 + 2 * 3600), "1 day 2 hour");
    assert.equal(words(5), "5 second");
    assert.equal(words(0), "");
  });

  test("the second unit must be the next one down", () => {
    // 1 day and 5 minutes: "1 day" rather than skipping to minutes.
    assert.equal(words(86400 + 300), "1 day");
  });
});
