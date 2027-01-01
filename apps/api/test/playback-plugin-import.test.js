// The Playback Reporting plugin import (ji_insert_playback_plugin_data_to_activity_table).
//
// The database test needs a Postgres server it can create a throwaway database on, for example:
//   JG_TEST_DATABASE_URL=postgres://postgres:secret@127.0.0.1:5432/postgres npm test -w @jellyglance/api
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const MIGRATION = "112_ji_insert_playback_plugin_data_per_row_dedupe";

async function procedureSql(direction) {
  const statements = [];
  const fakeKnex = { raw: async (sql) => statements.push(sql), schema: { raw: async (sql) => statements.push(sql) } };
  await require(path.join(__dirname, "..", "migrations", MIGRATION))[direction](fakeKnex);
  return statements.join("\n");
}

test("the plugin import no longer skips everything once any row is imported", async () => {
  const up = await procedureSql("up");
  assert.doesNotMatch(up, /WHERE\s+imported\s*=\s*true/i);
  assert.match(up, /a\."Id" = pb\.rowid::text/);
  const down = await procedureSql("down");
  assert.match(down, /WHERE\s+imported\s*=\s*true/i, "rolling back restores the 093 definition");
});

const DATABASE_URL = process.env.JG_TEST_DATABASE_URL;
const skip = DATABASE_URL ? false : "set JG_TEST_DATABASE_URL to run the Postgres plugin import tests";

test("plugin import against a real Postgres database", { skip }, async (t) => {
  const { Pool } = require("pg");
  const knex = require("knex");
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1 });
  const dbName = `jg_plugin_import_test_${process.pid}_${Date.now()}`;
  await admin.query(`CREATE DATABASE ${dbName}`);
  const url = new URL(DATABASE_URL);
  url.pathname = `/${dbName}`;
  process.env.POSTGRES_ROLE = process.env.POSTGRES_ROLE || decodeURIComponent(url.username);
  const pool = new Pool({ connectionString: url.toString(), max: 2 });

  t.after(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  const migrator = knex({
    client: "pg",
    connection: url.toString(),
    migrations: { directory: path.join(__dirname, "..", "migrations"), loadExtensions: [".js"] },
  });
  const originalLog = console.log;
  console.log = () => {};
  try {
    await migrator.migrate.latest();
  } finally {
    console.log = originalLog;
    await migrator.destroy();
  }

  await pool.query(`INSERT INTO jf_users ("Id", "Name") VALUES ('u1', 'Alex')`);
  await pool.query(`INSERT INTO jf_libraries ("Id", "Name", "CollectionType") VALUES ('lib', 'Media', 'mixed')`);
  await pool.query(`
    INSERT INTO jf_library_items ("Id", "Name", "Type", "ParentId") VALUES
      ('m1', 'Arrival', 'Movie', 'lib'), ('m2', 'Heat', 'Movie', 'lib'), ('s1', 'Severance', 'Series', 'lib')`);
  await pool.query(`
    INSERT INTO jf_library_episodes ("Id", "EpisodeId", "Name", "SeriesId", "SeasonId") VALUES
      ('ep1-row', 'ep1', 'Good News About Hell', 's1', 'season1')`);

  // Rows from other imports, all imported=true. The Jellystat row is the same play as plugin row 1
  // (Jellystat's own plugin import, re-exported), 2 minutes apart.
  await pool.query(`
    INSERT INTO jf_playback_activity ("Id", "UserId", "UserName", "NowPlayingItemId", "NowPlayingItemName", "PlaybackDuration", "ActivityDateInserted", imported) VALUES
      ('jellystat:9', 'u1', 'Alex', 'm1', 'Arrival', 6000, '2024-03-01T20:02:00Z', true),
      ('trakt:u1:x', 'u1', 'Alex', 'm2', 'Heat', 9000, '2023-01-01T20:00:00Z', true),
      ('tautulli:7', 'u1', 'Alex', 'm2', 'Heat', 9000, '2022-06-01T20:00:00Z', true)`);

  await pool.query(`
    INSERT INTO jf_playback_reporting_plugin_data (rowid, "DateCreated", "UserId", "ItemId", "ItemType", "ItemName", "PlaybackMethod", "ClientName", "DeviceName", "PlayDuration") VALUES
      (1, '2024-03-01T20:00:00Z', 'u1', 'm1', 'Movie', 'Arrival', 'DirectPlay', 'Web', 'Firefox', 6000),
      (2, '2024-03-05T21:00:00Z', 'u1', 'm2', 'Movie', 'Heat', 'DirectPlay', 'Web', 'Firefox', 9000),
      (3, '2024-03-06T22:00:00Z', 'u1', 'ep1', 'Episode', 'Good News About Hell', 'Transcode', 'Android', 'Pixel', 3000)`);

  const pluginRows = async () => (await pool.query(`SELECT "Id", "EpisodeId", "SeasonId", "SeriesName" FROM jf_playback_activity WHERE "Id" ~ '^[0-9]+$' ORDER BY "Id"`)).rows;
  const total = async () => (await pool.query(`SELECT COUNT(*)::int AS n FROM jf_playback_activity`)).rows[0].n;

  await t.test("the old procedure imports nothing after another import", async () => {
    const migration = require(`../migrations/${MIGRATION}`);
    const db = knex({ client: "pg", connection: url.toString() });
    try {
      await migration.down(db);
      await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
      assert.deepEqual(await pluginRows(), []);
      await migration.up(db);
    } finally {
      await db.destroy();
    }
  });

  await t.test("plugin rows that are not already present are imported", async () => {
    await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
    assert.deepEqual(await pluginRows(), [
      { Id: "2", EpisodeId: null, SeasonId: null, SeriesName: null },
      { Id: "3", EpisodeId: "ep1", SeasonId: "season1", SeriesName: "Severance" },
    ]);
    assert.equal(await total(), 5, "the play Jellystat already brought in is not added again");
  });

  await t.test("running it again inserts nothing", async () => {
    await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
    assert.equal(await total(), 5);
  });

  await t.test("new plugin rows are picked up on the next run", async () => {
    await pool.query(`
      INSERT INTO jf_playback_reporting_plugin_data (rowid, "DateCreated", "UserId", "ItemId", "ItemType", "ItemName", "PlaybackMethod", "ClientName", "DeviceName", "PlayDuration") VALUES
        (4, '2024-03-07T20:00:00Z', 'u1', 'm1', 'Movie', 'Arrival', 'DirectPlay', 'Web', 'Firefox', 6000)`);
    await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
    assert.deepEqual((await pluginRows()).map((row) => row.Id), ["2", "3", "4"]);
  });
});
