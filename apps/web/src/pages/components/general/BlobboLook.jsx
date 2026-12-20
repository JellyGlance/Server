import React, { useEffect, useRef, useState } from "react";
import { IDLE_FPS, applyPrepared, prepareIdle } from "../../../lib/blobbo-idle";
import { IDLE_LIMIT_MS, minFrameGapMs, nextFrame, shouldAnimate } from "../../../lib/idle-loop";

const cache = new Map();
const loadSvg = (src) => {
  if (!cache.has(src)) cache.set(src, fetch(src).then((r) => (r.ok ? r.text() : Promise.reject(r.status))));
  return cache.get(src);
};

const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"];

// Renders a look's sticky SVG inline and plays the mild idle on its groups, so the
// costume is part of the body and never slips. Falls back to the still image.
// The loop runs at the idle's own 25 fps, only touches the DOM when the frame changes, and sleeps while the
// tab is hidden, the mascot is off screen, or nobody has used the page for 30 s.
export default function BlobboLook({ svg, still, size = 72, animate = true }) {
  const host = useRef(null);
  const [markup, setMarkup] = useState(null);

  useEffect(() => {
    let live = true;
    setMarkup(null);
    loadSvg(svg).then((txt) => live && setMarkup(txt.replace('viewBox="-10 -40 220 245"', 'viewBox="-24 -56 248 264"'))).catch(() => {});
    return () => { live = false; };
  }, [svg]);

  useEffect(() => {
    const el = host.current?.querySelector("svg");
    if (!el) return undefined;
    el.setAttribute("width", size);
    el.setAttribute("height", size);
    const nodes = prepareIdle(el, size);
    applyPrepared(nodes, 0);
    if (!animate) return undefined;

    let raf = 0;
    let start;
    let lastFrame = null;
    let visible = true;
    let lastInput = performance.now();
    let lastApplied = 0;

    const rest = () => {
      lastFrame = null;
      start = undefined;
      applyPrepared(nodes, 0);
    };
    const tick = (now) => {
      raf = 0;
      if (!shouldAnimate({ hidden: document.hidden, visible, sinceInputMs: now - lastInput, limitMs: IDLE_LIMIT_MS })) {
        rest();
        return;
      }
      if (start === undefined) start = now;
      const frame = nextFrame(now - start, IDLE_FPS, lastFrame);
      if (frame !== null && now - lastApplied >= minFrameGapMs(now - lastInput)) {
        lastFrame = frame;
        lastApplied = now;
        applyPrepared(nodes, frame);
      }
      raf = requestAnimationFrame(tick);
    };
    const wake = () => {
      lastInput = performance.now();
      if (!raf && shouldAnimate({ hidden: document.hidden, visible, sinceInputMs: 0 })) raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => (document.hidden ? (raf && cancelAnimationFrame(raf), (raf = 0), rest()) : wake());

    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      if (visible) wake();
    }) : null;
    observer?.observe(host.current);
    INPUT_EVENTS.forEach((name) => window.addEventListener(name, wake, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", onVisibility);
    wake();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect();
      INPUT_EVENTS.forEach((name) => window.removeEventListener(name, wake, { capture: true }));
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [markup, animate, size]);

  if (!markup) return <img src={still} alt="" width={size} height={size} draggable="false" />;
  return <span className="blobbo-look-svg" ref={host} aria-hidden="true" dangerouslySetInnerHTML={{ __html: markup }} />;
}
