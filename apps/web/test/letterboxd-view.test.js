import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { diaryDate, friendNames, profileUrl, stars } from "../src/lib/letterboxd-view.js";

describe("letterboxd view helpers", () => {
  test("ratings read as Letterboxd stars", () => {
    assert.equal(stars(3.5), "★★★½");
    assert.equal(stars(5), "★★★★★");
    assert.equal(stars(0.5), "½");
    assert.equal(stars(null), "");
    assert.equal(stars(7), "★★★★★");
  });

  test("diary dates stay on their day", () => {
    assert.equal(diaryDate("2026-11-25", "en-GB"), "25 Nov 2026");
    assert.equal(diaryDate(null, "en-GB"), "");
  });

  test("friend names stay short on a card", () => {
    const friends = ["anna", "ben", "cara", "dev"].map((username) => ({ username }));
    assert.equal(friendNames(friends.slice(0, 2)), "anna, ben");
    assert.equal(friendNames(friends), "anna, ben +2");
    assert.equal(friendNames([]), "");
  });

  test("profile links", () => {
    assert.equal(profileUrl("dave_h"), "https://letterboxd.com/dave_h/");
  });
});
