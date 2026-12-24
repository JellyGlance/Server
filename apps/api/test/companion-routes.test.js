// The companion app's contract (classes/companion-routes.js): every route it calls must still be
// defined, and be tagged "x-companion" in swagger.json (node scripts/tag-companion-routes.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { COMPANION_ROUTES, MOUNT_FILES, parseRoute, swaggerPath } = require("../classes/companion-routes");

const root = path.join(__dirname, "..");
const sources = {};
const read = (file) => (sources[file] ??= fs.readFileSync(path.join(root, file), "utf8"));
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mounts = Object.keys(MOUNT_FILES).sort((a, b) => b.length - a.length);

function isDefined(method, route) {
  const mount = mounts.find((prefix) => route === prefix || route.startsWith(`${prefix}/`));
  if (!mount) return false;
  const sub = route.slice(mount.length) || "/";
  const pattern = escape(sub).replace(/:[A-Za-z0-9_]+/g, ":[A-Za-z0-9_]+");
  const definition = new RegExp(`(router|app)\\.${method.toLowerCase()}\\(\\s*["'\`](${escape(mount)})?${pattern}/?["'\`]`, "i");
  // Most widget routes are registered in a loop over [slug, builder, summary] rows.
  const widgetRow = /^\/widgets\/[a-z-]+$/.test(sub) && new RegExp(`\\["${escape(sub.slice("/widgets/".length))}",`).test(read("routes/command-center.js"));
  return widgetRow || MOUNT_FILES[mount].some((file) => definition.test(read(file)));
}

test("every companion route is still defined", () => {
  const missing = COMPANION_ROUTES.filter((entry) => {
    const { method, path: route } = parseRoute(entry);
    return !isDefined(method, route);
  });
  assert.deepEqual(missing, [], "these routes the companion app calls are gone; keep them for a release or hand off to the app");
});

test("every companion route is tagged x-companion in swagger.json", () => {
  const swagger = JSON.parse(read("swagger.json"));
  const untagged = COMPANION_ROUTES.filter((entry) => {
    const { method, path: route } = parseRoute(entry);
    return swagger.paths[swaggerPath(route)]?.[method.toLowerCase()]?.["x-companion"] !== true;
  });
  assert.deepEqual(untagged, [], "run node scripts/tag-companion-routes.js");
});

test("the route list has no duplicates", () => {
  assert.equal(new Set(COMPANION_ROUTES).size, COMPANION_ROUTES.length);
});
