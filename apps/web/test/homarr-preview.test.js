import { test } from "node:test";
import assert from "node:assert/strict";

import { evaluate, parseTemplate, renderTemplate } from "../src/lib/homarr-preview.js";
import { WIDGET_PACK, homarrFromPack } from "../src/lib/widgetSnippets.js";

const h = (type, props, children) => ({ type, props, children });

function collect(node, out = []) {
  if (Array.isArray(node)) node.forEach((child) => collect(child, out));
  else if (node && typeof node === "object" && node.type) {
    out.push(node);
    collect(node.children, out);
  }
  return out;
}

test("every exported Homarr template renders, with data and while loading", () => {
  for (const widget of WIDGET_PACK) {
    const template = homarrFromPack("http://glance", widget).template;
    const loading = renderTemplate(template, { data: {}, options: {} }, h);
    assert.equal(loading.type, "Stack", widget.id);
    const filled = renderTemplate(template, { data: { glance: { items: [{ title: "Dune", poster: "https://x/p.jpg", progress: 40 }], libraries: [] } }, options: {} }, h);
    assert.ok(collect(filled).length > 3, widget.id);
  }
});

test("lists map rows, ternaries pick branches, and optional chains stay quiet", () => {
  const template = `<Stack>{data.glance?.items?.map((row) => <Text c={row.ok ? "teal" : "red"}>{row.title} · {String(row.n) + " left"}</Text>)}{data.glance?.items?.length ? null : <Text>Empty</Text>}</Stack>`;
  const out = renderTemplate(template, { data: { glance: { items: [{ title: "A", ok: true, n: 2 }, { title: "B", ok: false, n: 0 }] } } }, h);
  assert.deepEqual(
    out.children[0].map((row) => [row.props.c, row.children.join("")]),
    [["teal", "A · 2 left"], ["red", "B · 0 left"]]
  );
  const empty = renderTemplate(template, { data: {} }, h);
  assert.equal(empty.children[0].children[0], "Empty");
});

test("only whitelisted calls run and prototype keys are unreachable", () => {
  const scope = { data: { s: "x" } };
  assert.equal(evaluate(parseTemplate("data.s.constructor"), scope, h), undefined);
  assert.equal(evaluate(parseTemplate("data.__proto__"), scope, h), undefined);
  assert.equal(evaluate(parseTemplate('data.s.replace("x", "y")'), scope, h), undefined);
  assert.equal(evaluate(parseTemplate("fetch"), scope, h), undefined);
});
