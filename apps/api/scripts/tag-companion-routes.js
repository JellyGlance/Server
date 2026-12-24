// Marks every companion app route (classes/companion-routes.js) with "x-companion": true in
// swagger.json, adding a minimal entry for routes the generated file doesn't have yet.
// Run after `npm run swagger`: node scripts/tag-companion-routes.js
const fs = require("node:fs");
const path = require("node:path");
const { COMPANION_ROUTES, parseRoute, swaggerPath } = require("../classes/companion-routes");

const file = path.join(__dirname, "..", "swagger.json");
const swagger = JSON.parse(fs.readFileSync(file, "utf8"));
const tagFor = (route) => (route.startsWith("/stats") ? "Stats" : route.startsWith("/auth") ? "Auth" : route.startsWith("/proxy") ? "Proxy" : "API");

let tagged = 0;
let added = 0;
for (const entry of COMPANION_ROUTES) {
  const { method, path: route } = parseRoute(entry);
  const key = swaggerPath(route);
  const verb = method.toLowerCase();
  swagger.paths[key] = swagger.paths[key] || {};
  if (!swagger.paths[key][verb]) {
    const parameters = [...key.matchAll(/\{([^}]+)\}/g)].map((match) => ({ name: match[1], in: "path", required: true, type: "string" }));
    swagger.paths[key][verb] = { tags: [tagFor(route)], description: "", parameters, responses: { 200: { description: "OK" } } };
    added += 1;
  }
  swagger.paths[key][verb]["x-companion"] = true;
  tagged += 1;
}
fs.writeFileSync(file, JSON.stringify(swagger, null, 2));
console.log(`Tagged ${tagged} companion routes (${added} added to swagger.json).`);
