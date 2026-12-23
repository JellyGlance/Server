// The set-up link Settings > Notifications shows as a QR code must match what the companion app parses.
import test from "node:test";
import assert from "node:assert/strict";
import { companionSetupLink, isServerAddress } from "../src/lib/companion-setup-link.js";

test("the link carries the encoded server address the app expects", () => {
  const link = companionSetupLink("https://jellyglance.example.com/glance/");
  assert.equal(link, "jellyglance://setup?server=https%3A%2F%2Fjellyglance.example.com%2Fglance&insecure=false");
  const url = new URL(link);
  assert.equal(url.protocol, "jellyglance:");
  assert.equal(url.host, "setup");
  assert.equal(url.searchParams.get("server"), "https://jellyglance.example.com/glance");
  assert.equal(companionSetupLink("http://192.168.0.10:3000", { insecure: true }).endsWith("&insecure=true"), true);
});

test("only http(s) addresses without credentials are offered", () => {
  assert.equal(isServerAddress("https://glance.example.com"), true);
  assert.equal(isServerAddress("http://10.0.0.2:3000"), true);
  assert.equal(isServerAddress("glance.example.com"), false);
  assert.equal(isServerAddress("https://user:pass@glance.example.com"), false);
  assert.equal(isServerAddress(""), false);
});
