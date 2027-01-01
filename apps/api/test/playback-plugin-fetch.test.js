// The Playback Reporting plugin sync: which plugin rows it fetches (utils/playback-reporting-fetch.js)
// and how the import procedure skips plays JellyGlance already tracked live (migration 113).
//
// The database test needs a Postgres server it can create a throwaway database on, for example:
//   JG_TEST_DATABASE_URL=postgres://postgres:secret@127.0.0.1:5432/postgres npm test -w @jellyglance/api
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { buildPlaybackReportingQuery } = require("../utils/playback-reporting-fetch");

const MIGRATION = "113_ji_insert_playback_plugin_data_overlap_dedupe";

// A fake plugin and local database. `plugin` is the list of plugin rowids, `local` the rowids
// already in jf_playback_reporting_plugin_data.
function fakes({ plugin, local }) {
  const pluginSql = [];
  return {
    pluginSql,
    pluginQuery: async (sql) => {
      pluginSql.push(sql);
      const max = Number(sql.match(/rowid <= (\d+)/)[1]);
      const ids = plugin.filter((id) => id <= max);
      return [[ids.length ? String(Math.min(...ids)) : null, String(ids.length)]];
    },
    localQuery: async (sql, params) => {
      if (/MAX\(rowid\)/.test(sql)) return [{ MaxRowId: local.length ? String(Math.max(...local)) : null }];
      const [min, max] = params;
      return [{ Count: String(local.filter((id) => id >= min && id <= max).length) }];
    },
  };
}

test("an empty local table fetches every plugin row", async () => {
  const f = fakes({ plugin: [1, 2, 3], local: [] });
  assert.deepEqual(await buildPlaybackReportingQuery(f), {
    query: "SELECT rowid, * FROM PlaybackActivity order by rowid",
    backfill: false,
  });
  assert.deepEqual(f.pluginSql, [], "no need to ask the plugin anything first");
});

test("only rows past the highest stored rowid are fetched, whatever their date", async () => {
  const { query, backfill } = await buildPlaybackReportingQuery(fakes({ plugin: [1, 2, 3, 4, 5], local: [1, 2, 3] }));
  assert.equal(query, "SELECT rowid, * FROM PlaybackActivity WHERE rowid > 3 order by rowid");
  assert.equal(backfill, false);
  assert.doesNotMatch(query, /DateCreated/);
});

test("rows an older version skipped inside the date window are fetched again", async () => {
  const { query, backfill } = await buildPlaybackReportingQuery(fakes({ plugin: [1, 2, 3, 4, 5, 6], local: [1, 5] }));
  assert.equal(query, "SELECT rowid, * FROM PlaybackActivity order by rowid");
  assert.equal(backfill, true);
});

test("rows the plugin has since deleted do not count as missing", async () => {
  // The plugin pruned rowids 1-3; JellyGlance still has them and everything after.
  const { query, backfill } = await buildPlaybackReportingQuery(fakes({ plugin: [4, 5, 6, 7], local: [1, 2, 3, 4, 5] }));
  assert.equal(query, "SELECT rowid, * FROM PlaybackActivity WHERE rowid > 5 order by rowid");
  assert.equal(backfill, false);
});

test("a failed plugin count falls back to fetching new rows", async () => {
  const { query, backfill } = await buildPlaybackReportingQuery({
    pluginQuery: async () => [],
    localQuery: async () => [{ MaxRowId: "42" }],
  });
  assert.equal(query, "SELECT rowid, * FROM PlaybackActivity WHERE rowid > 42 order by rowid");
  assert.equal(backfill, false);
});

test("the import procedure matches rows by overlapping time, not only a 5-minute start window", async () => {
  const statements = [];
  const fakeKnex = { raw: async (sql) => statements.push(sql), schema: { raw: async (sql) => statements.push(sql) } };
  await require(path.join(__dirname, "..", "migrations", MIGRATION)).up(fakeKnex);
  const up = statements.join("\n");
  assert.match(up, /a\."Id" = pb\.rowid::text/);
  assert.match(up, /a\."ActivityDateInserted" - make_interval\(secs => /);
  assert.doesNotMatch(up, /WHERE\s+imported\s*=\s*true/i);
});

const DATABASE_URL = process.env.JG_TEST_DATABASE_URL;
const skip = DATABASE_URL ? false : "set JG_TEST_DATABASE_URL to run the Postgres plugin fetch tests";

test("plugin rows inside an imported date range against a real Postgres database", { skip }, async (t) => {
  const { Pool } = require("pg");
  const knex = require("knex");
  const admin = new Pool({ connectionString: DATABASE_URL, max: 1 });
  const dbName = `jg_plugin_fetch_test_${process.pid}_${Date.now()}`;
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

  // A Trakt import spanning 2020-2025, and two plays JellyGlance tracked live inside that range.
  // Live rows store when the play ended: Arrival ran 20:00-22:00, the episode 21:00-21:50 with a
  // 10-minute pause (so 40 minutes played).
  await pool.query(`
    INSERT INTO jf_playback_activity ("Id", "UserId", "UserName", "NowPlayingItemId", "NowPlayingItemName", "EpisodeId", "PlaybackDuration", "ActivityDateInserted", imported) VALUES
      ('trakt:u1:a', 'u1', 'Alex', 'm2', 'Heat', null, 9000, '2020-01-01T20:00:00Z', true),
      ('trakt:u1:b', 'u1', 'Alex', 'm2', 'Heat', null, 9000, '2025-01-01T20:00:00Z', true),
      ('live-1', 'u1', 'Alex', 'm1', 'Arrival', null, 7200, '2024-03-01T22:00:00Z', false),
      ('live-2', 'u1', 'Alex', 's1', 'Severance', 'ep1', 2400, '2024-03-02T21:50:00Z', false)`);

  // The plugin recorded the same two live plays (by start time) and one JellyGlance never saw.
  const pluginData = [
    [1, "2024-03-01T20:00:00Z", "u1", "m1", "Movie", "Arrival", "DirectPlay", "Web", "Firefox", 7200],
    [2, "2024-03-02T21:00:00Z", "u1", "ep1", "Episode", "Good News About Hell", "Transcode", "Android", "Pixel", 2400],
    [3, "2024-03-05T21:00:00Z", "u1", "m2", "Movie", "Heat", "DirectPlay", "Web", "Firefox", 9000],
  ];

  const plugin = {
    pluginQuery: async (sql) => {
      const max = Number(sql.match(/rowid <= (\d+)/)[1]);
      const ids = pluginData.map((row) => row[0]).filter((id) => id <= max);
      return [[ids.length ? Math.min(...ids) : null, ids.length]];
    },
    localQuery: (sql, params) => pool.query(sql, params).then((res) => res.rows),
  };
  const insertPluginRows = async (rows) => {
    for (const row of rows) {
      await pool.query(
        `INSERT INTO jf_playback_reporting_plugin_data (rowid, "DateCreated", "UserId", "ItemId", "ItemType", "ItemName", "PlaybackMethod", "ClientName", "DeviceName", "PlayDuration")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
        row,
      );
    }
  };
  const activity = async () =>
    (await pool.query(`SELECT "Id" FROM jf_playback_activity ORDER BY "Id"`)).rows.map((row) => row.Id);

  await t.test("the 112 procedure would count the live plays twice", async () => {
    await insertPluginRows(pluginData);
    const migration = require(`../migrations/${MIGRATION}`);
    const db = knex({ client: "pg", connection: url.toString() });
    try {
      await migration.down(db);
      await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
      const ids = await activity();
      await pool.query(`DELETE FROM jf_playback_activity WHERE "Id" ~ '^[0-9]+$'`);
      assert.ok(ids.includes("1") && ids.includes("2"), "both live plays were imported again");
      await migration.up(db);
    } finally {
      await db.destroy();
    }
    await pool.query("DELETE FROM jf_playback_reporting_plugin_data");
  });

  await t.test("the first sync fetches every plugin row", async () => {
    const { query } = await buildPlaybackReportingQuery(plugin);
    assert.equal(query, "SELECT rowid, * FROM PlaybackActivity order by rowid");
  });

  await t.test("plugin rows inside the imported range are imported, live plays are not doubled", async () => {
    await insertPluginRows(pluginData);
    await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
    assert.deepEqual(await activity(), ["3", "live-1", "live-2", "trakt:u1:a", "trakt:u1:b"]);
  });

  await t.test("the next sync fetches only new rows", async () => {
    const { query, backfill } = await buildPlaybackReportingQuery(plugin);
    assert.equal(query, "SELECT rowid, * FROM PlaybackActivity WHERE rowid > 3 order by rowid");
    assert.equal(backfill, false);
  });

  await t.test("a database an older version left with gaps fetches everything again", async () => {
    await pool.query("DELETE FROM jf_playback_reporting_plugin_data WHERE rowid = 2");
    const { query, backfill } = await buildPlaybackReportingQuery(plugin);
    assert.equal(query, "SELECT rowid, * FROM PlaybackActivity order by rowid");
    assert.equal(backfill, true);
    await insertPluginRows(pluginData);
    await pool.query("CALL ji_insert_playback_plugin_data_to_activity_table()");
    assert.deepEqual(await activity(), ["3", "live-1", "live-2", "trakt:u1:a", "trakt:u1:b"], "re-fetching adds nothing twice");
  });
});
