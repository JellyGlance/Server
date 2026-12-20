import { test } from "node:test";
import assert from "node:assert/strict";

import { HOMARR_REQUEST_ID, WIDGET_PACK, homarrTemplate, homepageYaml, widgetExportFiles } from "../src/lib/widgetSnippets.js";

// Homarr 2.x imports homarr-custom-widget-v2 with a strict schema: only these top-level keys,
// a "default" source, named requests, and a template that reads data.<requestId>.
const TOP_LEVEL = ["$schema", "name", "description", "iconUrl", "sources", "requests", "options", "template"];

const homarrFiles = () => widgetExportFiles("http://192.168.0.200:3000/", "secret-key").filter((file) => file.kind === "JSON");

test("every Homarr file uses only the keys Homarr's importer accepts", () => {
  const files = homarrFiles();
  assert.equal(files.length, WIDGET_PACK.length);
  for (const file of files) {
    const widget = JSON.parse(file.body);
    assert.deepEqual(Object.keys(widget).sort(), [...TOP_LEVEL].sort(), file.filename);
    assert.equal(widget.$schema, "homarr-custom-widget-v2");
    assert.ok(widget.name.length <= 128 && widget.description.length <= 512, file.filename);
    assert.ok(widget.template.length <= 50_000, file.filename);
  }
});

test("the source carries the base URL and x-api-token header, never the key", () => {
  for (const file of homarrFiles()) {
    const widget = JSON.parse(file.body);
    assert.deepEqual(widget.sources.default, {
      name: "JellyGlance",
      baseUrl: "http://192.168.0.200:3000",
      auth: { type: "apiKeyHeader", name: "x-api-token" },
    });
    assert.ok(!file.body.includes("secret-key"), `${file.filename} must not embed the key`);
  }
});

test("each widget has one load request whose response the template reads", () => {
  for (const file of homarrFiles()) {
    const widget = JSON.parse(file.body);
    const request = widget.requests[HOMARR_REQUEST_ID];
    assert.equal(request.source, "default");
    assert.equal(request.kind, "query");
    assert.equal(request.method, "GET");
    assert.equal(request.trigger, "load");
    assert.match(request.path, /^\/(?!\/)/);
    assert.ok(!/\bdata\.(?!glance\?\.)/.test(widget.template), `${file.filename} reads data outside data.glance`);
    assert.ok(!/\bdata\.glance(?:\?\.[\w$]+)*\.[\w$]/.test(widget.template), `${file.filename} has a non-optional read`);
  }
});

test("the item widget takes its id from a widget option", () => {
  const item = JSON.parse(homarrFiles().find((file) => file.id === "item").body);
  assert.equal(item.requests.glance.path, "/api/item-glance/{option:itemId}");
  assert.equal(item.options.itemId.control, "text");
});

test("homarrTemplate makes every response read optional and leaves other names alone", () => {
  assert.equal(
    homarrTemplate("{data.users} {metadata.x} {data.a.b} {data.items.map((row) => row.title)}"),
    "{data.glance?.users} {metadata.x} {data.glance?.a?.b} {data.glance?.items?.map((row) => row.title)}"
  );
});

test("Homepage YAML uses the chosen key", () => {
  assert.match(homepageYaml("http://glance:3000", "abc-123"), /x-api-token: abc-123/);
  assert.match(homepageYaml("http://glance:3000"), /x-api-token: YOUR_JELLYGLANCE_API_KEY/);
});

test("action requests post with button params, refresh the widget, and match the template's ActionButtons", () => {
  for (const file of homarrFiles()) {
    const widget = JSON.parse(file.body);
    const actions = Object.entries(widget.requests).filter(([, request]) => request.kind === "action");
    const buttons = [...widget.template.matchAll(/<ActionButton requestId="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(buttons)].sort(), actions.map(([id]) => id).sort(), file.filename);
    for (const [, request] of actions) {
      assert.equal(request.method, "POST");
      assert.match(request.path, /^\/api\/widgets\//);
      assert.deepEqual(request.invalidates, [HOMARR_REQUEST_ID]);
    }
  }
  const nowPlaying = JSON.parse(homarrFiles().find((file) => file.id === "nowplaying").body);
  assert.deepEqual(nowPlaying.requests.stop.body, { sessionId: { $param: "sessionId" } });
});

test("no template hands Homarr a src that can be empty or null", () => {
  for (const file of homarrFiles()) {
    const { template } = JSON.parse(file.body);
    assert.ok(!/src=\{[^}]*\|\|\s*null\}/.test(template), `${file.filename} has src={... || null}`);
    for (const match of template.matchAll(/<(?:Image|Avatar) src=\{([^}]+)\}/g)) {
      assert.ok(/\|\| "https:\/\//.test(match[1]) || /^row\.avatar$/.test(match[1].trim()), `${file.filename}: src={${match[1]}} needs a fallback`);
    }
  }
});

test("posters link to JellyGlance only when the row has a link", () => {
  for (const id of ["recent", "activity", "nowplaying", "statistics", "requests"]) {
    const { template } = JSON.parse(homarrFiles().find((file) => file.id === id).body);
    assert.match(template, /\{row\.link \? <Anchor href=\{row\.link\} target="_blank"/, id);
  }
});
