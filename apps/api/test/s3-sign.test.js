const test = require("node:test");
const assert = require("node:assert/strict");
const { buildS3Request } = require("../classes/s3-sign");

const dest = { url: "https://minio.example", bucket: "backups", region: "eu-west-2", username: "AKIDEXAMPLE", secret: "secret-value", prefix: "/jg/" };
const at = new Date("2026-12-02T10:00:00.000Z");

test("builds a path-style URL with the prefix and a SigV4 header", () => {
  const request = buildS3Request("PUT", dest, "backup 1.json", "{}", at);
  assert.equal(request.url, "https://minio.example/backups/jg/backup%201.json");
  assert.equal(request.headers["x-amz-date"], "20261202T100000Z");
  assert.match(request.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261202\/eu-west-2\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
});

test("same request signs the same way, a different method signs differently", () => {
  const first = buildS3Request("PUT", dest, "a.json", "x", at);
  assert.equal(buildS3Request("PUT", dest, "a.json", "x", at).headers.Authorization, first.headers.Authorization);
  assert.notEqual(buildS3Request("DELETE", dest, "a.json", "", at).headers.Authorization, first.headers.Authorization);
});

test("uses the bucket host for AWS endpoints", () => {
  const request = buildS3Request("PUT", { ...dest, url: "https://s3.amazonaws.com" }, "a.json", "", at);
  assert.equal(request.url, "https://backups.s3.amazonaws.com/jg/a.json");
});

test("refuses an incomplete destination", () => {
  assert.throws(() => buildS3Request("PUT", { ...dest, secret: "" }, "a.json", "", at), /needs endpoint, bucket, access key, and secret/);
});
