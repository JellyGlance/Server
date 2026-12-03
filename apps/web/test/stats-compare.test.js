import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { comparePeriods, signed } from "../src/lib/stats-compare.js";

describe("comparePeriods", () => {
  test("the previous period is the doubled window minus the current one", () => {
    const current = [{ Name: "DirectPlay", Count: 87 }, { Name: "Transcode (v:h264)", Count: 71 }];
    const doubled = [{ Name: "DirectPlay", Count: 147 }, { Name: "Transcode (v:h264)", Count: 151 }];
    // Previous: 60 direct + 80 transcode = 140 plays; now 158 → +13%.
    const result = comparePeriods(current, doubled);
    assert.equal(result.previousTotal, 140);
    assert.equal(result.totalChange, 13);
    assert.equal(result.directChange, 55 - 43);
    assert.equal(result.transcodeChange, 45 - 57);
  });

  test("no previous plays gives no percentage", () => {
    const result = comparePeriods([{ Name: "DirectPlay", Count: 5 }], [{ Name: "DirectPlay", Count: 5 }]);
    assert.equal(result.totalChange, null);
    assert.equal(result.directChange, null);
  });

  test("signed numbers", () => {
    assert.equal(signed(12), "+12");
    assert.equal(signed(-3), "-3");
    assert.equal(signed(0), "0");
    assert.equal(signed(null), "");
  });
});
