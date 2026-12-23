// Proxy image fetching (classes/image-fetch.js): shared in-flight requests, one retry, clear statuses.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

let calls = 0;
let script = [];
const axiosPath = require.resolve(path.join(__dirname, "..", "classes", "axios"));
require.cache[axiosPath] = {
  id: axiosPath,
  filename: axiosPath,
  loaded: true,
  exports: {
    axios: {
      get: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        const next = script.shift() || "ok";
        if (next === "ok") return { data: Buffer.from("img"), headers: { "content-type": "image/webp" } };
        if (next === "html") return { data: Buffer.from("<html>"), headers: { "content-type": "text/html" } };
        const error = new Error(`status ${next}`);
        if (next !== "network") error.response = { status: next };
        throw error;
      },
    },
  },
};
const { fetchImage, sendImage, inFlightCount } = require("../classes/image-fetch");

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    headersSent: false,
    body: null,
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(body) {
      this.body = body;
      this.headersSent = true;
      return this;
    },
  };
}

test.beforeEach(() => {
  calls = 0;
  script = [];
});

test("identical requests in flight share one fetch", async () => {
  const results = await Promise.all([fetchImage("u1", {}), fetchImage("u1", {}), fetchImage("u1", {})]);
  assert.equal(calls, 1);
  assert.equal(results[2].contentType, "image/webp");
  assert.equal(inFlightCount(), 0);
});

test("a temporary media server failure is retried once", async () => {
  script = [500, "ok"];
  const res = fakeRes();
  await sendImage(res, "u2", {});
  assert.equal(calls, 2);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Type"], "image/jpeg");
});

test("failures that persist answer 502, a missing image 404, and 404 is not retried", async () => {
  script = ["network", "network"];
  const failed = fakeRes();
  await sendImage(failed, "u3", {});
  assert.equal(failed.statusCode, 502);

  calls = 0;
  script = [404];
  const missing = fakeRes();
  await sendImage(missing, "u4", {});
  assert.equal(missing.statusCode, 404);
  assert.equal(calls, 1);

  script = ["html"];
  const notImage = fakeRes();
  await sendImage(notImage, "u5", {}, { useServerType: true });
  assert.equal(notImage.statusCode, 502);
});
