#!/usr/bin/env node
// Walks every page of a running JellyGlance and reports what a person would notice is broken:
// console errors, failed API calls, a page drawn narrower than the window, the wrong sidebar item
// highlighted, and dropdowns whose text or option list is unreadable. Saves a screenshot per page.
//
//   JG_URL=http://127.0.0.1:3000 JG_USER=admin JG_PASSWORD=... node scripts/page-check.mjs
//
//   JG_URL        app address (default http://127.0.0.1:3000)
//   JG_USER / JG_PASSWORD   a local JellyGlance account, or JG_TOKEN with a session token
//   CHROME_PATH   Chrome or Chromium to drive (default: Playwright's own, else /usr/bin/google-chrome)
//   OUT_DIR       where screenshots and report.json go (default ./page-check-out)
//   --strict      also fail on API errors (by default they are listed as warnings, since an app
//                 that is down in the test environment is not a page bug)
//   --only=/a,/b  check just these paths
//   VIEWPORTS     desktop,phone (default both): phone is 390x844 and also checks for sideways
//                 scrolling and controls pushed off the screen
//   PAGE_DELAY_MS pause between pages (default 1500), so the API rate limit is not what gets tested
//
// Needs playwright-core (not a project dependency): npm i --no-save playwright-core
// Pages are read from apps/web/src/routes.jsx and the settings sections from settings.jsx, so new
// pages are checked without editing this file.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const strict = args.includes("--strict");
const only = (args.find((arg) => arg.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);
const base = (process.env.JG_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const outDir = path.resolve(process.env.OUT_DIR || "page-check-out");

let chromium;
try {
  ({ chromium } = await import("playwright-core"));
} catch {
  console.error("playwright-core is not installed. Run: npm i --no-save playwright-core");
  process.exit(2);
}

// ---- Pages ----------------------------------------------------------------------------------

// Paths that are not pages a person browses, or need an id.
const SKIP = new Set(["/testing/*", "/swagger", "/statsstream", "/sessions", "/stats", "/kiosk", "/home/kiosk", "/settings/*"]);

function discoverPaths() {
  const routes = fs.readFileSync(path.join(root, "apps/web/src/routes.jsx"), "utf8");
  const pages = [...routes.matchAll(/path(?:=|:\s*)"(\/[^"]*)"/g)].map((match) => match[1]).filter((p) => !p.includes(":") && !SKIP.has(p));
  const settings = fs.readFileSync(path.join(root, "apps/web/src/pages/settings.jsx"), "utf8");
  const block = /const settingsTabPaths = \{([\s\S]*?)\};/.exec(settings)?.[1] || "";
  const sections = [...block.matchAll(/:\s*"([a-z-]+)"/g)].map((match) => `/settings/${match[1]}`);
  return [...new Set([...pages, ...sections])];
}

// ---- Checks run inside the page --------------------------------------------------------------

/* eslint-disable no-undef -- runs in the browser */
function inspectPage() {
  const problems = [];
  const luminance = (rgb) => {
    const m = /rgba?\(([^)]+)\)/.exec(rgb || "");
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    if (a === 0) return null;
    const lin = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  // The colour actually behind an element: the first ancestor with a non-transparent background.
  const backgroundOf = (element) => {
    for (let node = element; node; node = node.parentElement) {
      const lum = luminance(getComputedStyle(node).backgroundColor);
      if (lum != null) return lum;
    }
    return luminance(getComputedStyle(document.body).backgroundColor) ?? 1;
  };
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const describe = (element) => {
    const label = element.getAttribute("aria-label") || element.labels?.[0]?.textContent || element.name || element.id || element.className || element.tagName;
    return String(label).trim().replace(/\s+/g, " ").slice(0, 60);
  };

  // Page narrower than the window (for example a scaled page capped at 82%).
  const main = document.querySelector(".app-shell-main");
  const content = main?.firstElementChild;
  if (main && content && visible(content)) {
    const gap = main.getBoundingClientRect().right - content.getBoundingClientRect().right;
    if (gap > 48) problems.push({ kind: "width", detail: `content stops ${Math.round(gap)}px short of the right edge` });
  }

  // Sidebar highlight: exactly one item, and it matches the page.
  const active = [...document.querySelectorAll(".navitem.active")].filter(visible);
  const pathname = location.pathname.toLowerCase();
  if (active.length > 1) problems.push({ kind: "nav", detail: `${active.length} sidebar items highlighted` });
  for (const item of active) {
    const href = (item.getAttribute("href") || "").split("?")[0].toLowerCase();
    if (href && href !== "/" && pathname !== href && !pathname.startsWith(`${href}/`)) {
      problems.push({ kind: "nav", detail: `sidebar highlights ${href} on ${pathname}` });
    }
  }

  // Dropdowns: the closed control must be readable, and the open option list must be too. Chrome draws
  // the list from the select's colour-scheme, so a dark select without color-scheme: dark (or explicit
  // option colours) opens a white list, often with the select's light text on it.
  for (const select of [...document.querySelectorAll("select")].filter(visible)) {
    const style = getComputedStyle(select);
    const text = luminance(style.color);
    const background = backgroundOf(select);
    if (text != null && contrast(text, background) < 3) {
      problems.push({ kind: "dropdown", detail: `"${describe(select)}": text contrast ${contrast(text, background).toFixed(1)}:1` });
    }
    const option = select.options[select.selectedIndex] || select.options[0];
    if (option) {
      const optionStyle = getComputedStyle(option);
      const optionText = luminance(optionStyle.color);
      const ownBackground = luminance(optionStyle.backgroundColor);
      const scheme = style.colorScheme || "normal";
      // Without its own background the list is drawn light unless the control asks for a dark scheme.
      const listBackground = ownBackground ?? (scheme.includes("dark") ? 0.02 : 1);
      if (optionText != null && contrast(optionText, listBackground) < 3) {
        problems.push({
          kind: "dropdown",
          detail: `"${describe(select)}": option list unreadable (${contrast(optionText, listBackground).toFixed(1)}:1, text ${optionStyle.color} on ${optionStyle.backgroundColor}, color-scheme ${scheme})`,
        });
      }
    }
  }
  // Open custom menus (react-bootstrap .dropdown-menu) are checked when they are on screen.
  for (const menu of [...document.querySelectorAll(".dropdown-menu.show")].filter(visible)) {
    for (const entry of [...menu.querySelectorAll(".dropdown-item")].slice(0, 3)) {
      const text = luminance(getComputedStyle(entry).color);
      const background = backgroundOf(entry);
      if (text != null && contrast(text, background) < 3) problems.push({ kind: "dropdown", detail: `menu item "${describe(entry)}" contrast ${contrast(text, background).toFixed(1)}:1` });
    }
  }
  // Phone width: nothing should make the page scroll sideways or push a control off the screen.
  if (window.innerWidth < 600) {
    const overflow = document.scrollingElement.scrollWidth - window.innerWidth;
    if (overflow > 1) problems.push({ kind: "phone", detail: `page scrolls sideways by ${overflow}px` });
    // Content cut off at the right edge (overflow clipped, so the page itself does not scroll).
    const mainBox = document.querySelector(".app-shell-main");
    const widest = mainBox ? [...mainBox.querySelectorAll(":scope > * > *, :scope > * > * > *")].filter(visible).filter((element) => !element.closest("[class*='scroll'], .page-tabs, nav, [role='tablist']")) : [];
    const cut = widest.find((element) => element.getBoundingClientRect().right > window.innerWidth + 1);
    if (cut) problems.push({ kind: "phone", detail: `"${describe(cut)}" is cut off at the right edge (${Math.round(cut.getBoundingClientRect().right - window.innerWidth)}px)` });
    const offscreen = [...document.querySelectorAll("button, a[href], input, select")]
      .filter(visible)
      .filter((element) => !element.closest("[class*='scroll'], .page-tabs, nav, [role='tablist'], .table-responsive"))
      .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1);
    for (const element of offscreen.slice(0, 3)) problems.push({ kind: "phone", detail: `"${describe(element)}" is off the right edge` });
  }
  return problems;
}
/* eslint-enable no-undef */

// ---- Run ------------------------------------------------------------------------------------

async function sessionToken() {
  if (process.env.JG_TOKEN) return process.env.JG_TOKEN;
  if (!process.env.JG_USER || !process.env.JG_PASSWORD) {
    console.error("Set JG_USER and JG_PASSWORD (a local account), or JG_TOKEN.");
    process.exit(2);
  }
  const response = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: process.env.JG_USER, password: process.env.JG_PASSWORD }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.token) {
    console.error(`Sign-in failed (${response.status}).`);
    process.exit(2);
  }
  return body.token;
}

function slugOf(pagePath) {
  return pagePath.replace(/^\//, "").replace(/[^a-z0-9]+/gi, "-") || "home";
}

const token = await sessionToken();
const paths = only.length ? only : discoverPaths();
fs.mkdirSync(outDir, { recursive: true });

const launchOptions = { headless: true };
if (process.env.CHROME_PATH) launchOptions.executablePath = process.env.CHROME_PATH;
let browser;
try {
  browser = await chromium.launch(launchOptions);
} catch {
  browser = await chromium.launch({ ...launchOptions, executablePath: "/usr/bin/google-chrome" });
}
const VIEWPORTS = { desktop: { width: 1600, height: 900 }, phone: { width: 390, height: 844, isMobile: true, hasTouch: true } };
const viewports = (process.env.VIEWPORTS || "desktop,phone").split(",").map((name) => name.trim()).filter((name) => VIEWPORTS[name]);
const contexts = [];
for (const name of viewports) {
  const { width, height, ...device } = VIEWPORTS[name];
  contexts.push({ name, context: await browser.newContext({ viewport: { width, height }, ...device }) });
}
for (const { context } of contexts) await context.addInitScript((value) => {
  localStorage.setItem("token", value);
  localStorage.setItem("i18nextLng", "en-GB");
  // Keep the first-run popups out of the screenshots.
  localStorage.setItem("jellyglance.blobbo.hidden", "true");
  localStorage.setItem("jellyglance_pwa_install_dismissed", "true");
}, token);

const report = [];
for (const { name: viewport, context } of contexts) for (const pagePath of paths) {
  const page = await context.newPage();
  const errors = [];
  const api = [];
  page.on("console", (message) => {
    // "Failed to load resource" has no URL; the response listener below reports those with theirs.
    if (message.type() === "error" && !/^Failed to load resource/.test(message.text())) errors.push(message.text().slice(0, 200));
  });
  page.on("pageerror", (error) => errors.push(`uncaught: ${String(error.message || error).slice(0, 200)}`));
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== new URL(base).origin || response.status() < 400) return;
    // A missing image (an account without a Jellyfin avatar, an item without a poster) falls back in the
    // page, so it is only a warning; a missing script or stylesheet breaks the page.
    const asset = /\.(js|css|woff2?)$/.test(url.pathname);
    if (asset) errors.push(`${response.status()} ${url.pathname}`);
    else api.push(`${response.status()} ${response.request().method()} ${url.pathname}`);
  });
  await page.goto(`${base}${pagePath}`, { waitUntil: "networkidle", timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.keyboard.press("Escape").catch(() => {});
  const problems = await page.evaluate(inspectPage).catch((error) => [{ kind: "check", detail: error.message }]);
  for (const text of errors) problems.push({ kind: "console", detail: text });
  for (const text of [...new Set(api)]) problems.push({ kind: "api", detail: text, warning: !strict });
  const finalPath = new URL(page.url()).pathname;
  await page.screenshot({ path: path.join(outDir, `${slugOf(pagePath)}-${viewport}.png`), fullPage: false }).catch(() => {});
  await page.close();
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.PAGE_DELAY_MS || 1500)));

  const failures = problems.filter((problem) => !problem.warning);
  report.push({ path: pagePath, viewport, finalPath, problems });
  const mark = failures.length ? "FAIL" : problems.length ? "warn" : "ok  ";
  console.log(`${mark} [${viewport}] ${pagePath}${finalPath !== pagePath ? ` -> ${finalPath}` : ""}`);
  for (const problem of problems) console.log(`       ${problem.warning ? "(warning) " : ""}${problem.kind}: ${problem.detail}`);
}
await browser.close();

fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
const failed = report.filter((entry) => entry.problems.some((problem) => !problem.warning));
console.log(`\n${report.length} page views (${viewports.join(", ")}), ${failed.length} with problems. Screenshots and report.json in ${outDir}`);
process.exit(failed.length ? 1 : 0);
