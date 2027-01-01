// Which Playback Reporting plugin rows the plugin sync fetches into jf_playback_reporting_plugin_data.
//
// The sync used to fetch only rows dated before the oldest or after the newest jf_playback_activity
// row, so it would not bring in plays JellyGlance had already tracked live. After a Jellystat,
// Tautulli, Trakt or Jellyfin import fills a wide date range, that window hid almost every plugin
// row. Now it fetches by rowid and leaves the "already recorded?" check to
// ji_insert_playback_plugin_data_to_activity_table, which skips plays that are already there.
//
// Normally only rows past the highest rowid stored here are new. Older versions skipped rows inside
// the window, so if the plugin has more rows up to that rowid than are stored here, those are
// fetched again too (the insert ignores rowids that are already stored).

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// pluginQuery(sql) runs SQL against the plugin's SQLite database and returns its result rows as
// arrays. localQuery(sql, params) runs SQL against JellyGlance's Postgres database and returns rows.
async function buildPlaybackReportingQuery({ pluginQuery, localQuery }) {
  const localMax = (await localQuery('SELECT MAX(rowid) "MaxRowId" FROM jf_playback_reporting_plugin_data'))[0]?.MaxRowId;
  if (localMax === null || localMax === undefined) {
    return { query: "SELECT rowid, * FROM PlaybackActivity order by rowid", backfill: false };
  }
  const maxRowId = Number(localMax);
  if (!Number.isSafeInteger(maxRowId)) throw new Error(`Unexpected rowid in jf_playback_reporting_plugin_data: ${localMax}`);

  const [pluginMin, pluginCount] = (await pluginQuery(`SELECT MIN(rowid), COUNT(*) FROM PlaybackActivity WHERE rowid <= ${maxRowId}`))[0] || [];
  let backfill = false;
  if (toCount(pluginCount) > 0) {
    // The plugin can delete old rows, so only compare the rowids it still has.
    const localCount = (
      await localQuery('SELECT COUNT(*) "Count" FROM jf_playback_reporting_plugin_data WHERE rowid BETWEEN $1 AND $2', [
        toCount(pluginMin),
        maxRowId,
      ])
    )[0]?.Count;
    backfill = toCount(pluginCount) > toCount(localCount);
  }

  const where = backfill ? "" : ` WHERE rowid > ${maxRowId}`;
  return { query: `SELECT rowid, * FROM PlaybackActivity${where} order by rowid`, backfill };
}

module.exports = { buildPlaybackReportingQuery };
