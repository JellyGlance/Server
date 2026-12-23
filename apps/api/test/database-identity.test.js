// The empty-database guard (classes/database-identity.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { assertDatabaseIdentity, emptyDatabaseProblem, readMarker, rememberDatabaseIdentity } = require("../classes/database-identity");

const env = { POSTGRES_IP: "db", POSTGRES_PORT: "5432", POSTGRES_USER: "u", POSTGRES_PASSWORD: "p", POSTGRES_DB: "jellyglance" };
const connection = { database: "jellyglance", host: "db", port: 5432 };
const marker = { database: "jellyglance", host: "db", port: 5432, major: 18, hadData: true, updatedAt: "2026-11-01T00:00:00Z" };

test("a database that still has data is fine, and so is a first start", () => {
  assert.equal(emptyDatabaseProblem({ marker, current: { exists: true, hasData: true, major: 19 }, connection, env }), null);
  assert.equal(emptyDatabaseProblem({ marker: null, current: { exists: true, hasData: false, major: 19 }, connection, env }), null);
});

test("an empty database after a Postgres major change stops the start and points at the old data", () => {
  const problem = emptyDatabaseProblem({ marker, current: { exists: true, hasData: false, major: 19 }, connection, env });
  assert.match(problem, /is empty/);
  assert.match(problem, /Postgres changed from 18 to 19/);
  assert.match(problem, /postgres-data\/18\/docker/);
  assert.match(problem, /JG_ACCEPT_EMPTY_DATABASE=1/);
});

test("a missing database on the same version asks to check the connection settings", () => {
  const problem = emptyDatabaseProblem({ marker, current: { exists: false, hasData: false, major: null }, connection, env });
  assert.match(problem, /is missing/);
  assert.match(problem, /POSTGRES_IP, POSTGRES_DB/);
});

test("JG_ACCEPT_EMPTY_DATABASE=1 starts anyway", () => {
  assert.equal(emptyDatabaseProblem({ marker, current: { exists: true, hasData: false, major: 19 }, connection, env: { ...env, JG_ACCEPT_EMPTY_DATABASE: "1" } }), null);
});

test("the check throws JG_EMPTY_DATABASE before migrations, and the marker is only written with data", async () => {
  await assert.rejects(
    assertDatabaseIdentity({ env, marker, inspect: async () => ({ exists: true, hasData: false, major: 19 }) }),
    (error) => error.code === "JG_EMPTY_DATABASE"
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-identity-"));
  const file = path.join(dir, "database-identity.json");
  try {
    assert.equal(await rememberDatabaseIdentity({ env, file, inspect: async () => ({ exists: true, hasData: false, major: 18 }) }), false);
    assert.equal(fs.existsSync(file), false);
    assert.equal(await rememberDatabaseIdentity({ env, file, inspect: async () => ({ exists: true, hasData: true, major: 18 }) }), true);
    const saved = readMarker(file);
    assert.equal(saved.major, 18);
    assert.equal(saved.hadData, true);
    assert.equal("password" in saved, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
