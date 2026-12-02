import test from "node:test";
import assert from "node:assert/strict";
import { normalizeEffectsMode, resolveReduced } from "../src/lib/effects-mode.js";
import { CALM_AFTER_MS, IDLE_LIMIT_MS, minFrameGapMs, nextFrame, shouldAnimate } from "../src/lib/idle-loop.js";

test("effects mode falls back to auto for unknown values", () => {
  assert.equal(normalizeEffectsMode("on"), "on");
  assert.equal(normalizeEffectsMode("off"), "off");
  assert.equal(normalizeEffectsMode("auto"), "auto");
  assert.equal(normalizeEffectsMode("loud"), "auto");
  assert.equal(normalizeEffectsMode(null), "auto");
});

test("on and off override the system preference, auto follows it", () => {
  assert.equal(resolveReduced("on", false), true);
  assert.equal(resolveReduced("off", true), false);
  assert.equal(resolveReduced("auto", true), true);
  assert.equal(resolveReduced("auto", false), false);
  assert.equal(resolveReduced(undefined, true), true);
});

test("the idle animation sleeps when hidden, off screen or idle for too long", () => {
  assert.equal(shouldAnimate({}), true);
  assert.equal(shouldAnimate({ hidden: true }), false);
  assert.equal(shouldAnimate({ visible: false }), false);
  assert.equal(shouldAnimate({ enabled: false }), false);
  assert.equal(shouldAnimate({ sinceInputMs: IDLE_LIMIT_MS - 1 }), true);
  assert.equal(shouldAnimate({ sinceInputMs: IDLE_LIMIT_MS }), false);
});

test("nextFrame only reports a frame when it changes", () => {
  assert.equal(nextFrame(0, 25, null), 0);
  assert.equal(nextFrame(10, 25, 0), null);
  assert.equal(nextFrame(40, 25, 0), 1);
  assert.equal(nextFrame(1000, 25, 24), 25);
  assert.equal(nextFrame(-5, 25, null), 0);
});

test("the idle slows down after a few quiet seconds", () => {
  assert.equal(minFrameGapMs(0), 0);
  assert.equal(minFrameGapMs(CALM_AFTER_MS - 1), 0);
  assert.ok(minFrameGapMs(CALM_AFTER_MS) > 80);
});
