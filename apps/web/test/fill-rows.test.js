import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { rowEndsToFill } from "../src/lib/fill-rows.js";

describe("rowEndsToFill", () => {
  test("stretches a half-width widget that sits alone on its row", () => {
    const boxes = [
      { top: 0, right: 800, width: 800 },
      { top: 300, right: 400, width: 400 },
      { top: 500, right: 400, width: 400 },
      { top: 500, right: 800, width: 400 },
    ];
    assert.deepEqual(rowEndsToFill(boxes, 800), [1]);
  });

  test("picks the right-most widget of a short row and ignores hidden ones", () => {
    const boxes = [
      { top: 0, right: 260, width: 260 },
      { top: 2, right: 530, width: 260 },
      { top: 0, right: 0, width: 0 },
    ];
    assert.deepEqual(rowEndsToFill(boxes, 800), [1]);
  });

  test("leaves full rows alone", () => {
    assert.deepEqual(rowEndsToFill([{ top: 0, right: 796, width: 796 }], 800), []);
  });
});
