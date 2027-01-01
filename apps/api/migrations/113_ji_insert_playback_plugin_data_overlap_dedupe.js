// The plugin sync now fetches plugin rows from the whole date range, including plays JellyGlance
// already tracked live (it used to fetch only rows outside the range of jf_playback_activity).
// A live row's ActivityDateInserted is when the play ended, not when it started, so the 5-minute
// window around the plugin row's start (from 112) misses anything longer than 5 minutes. Now a
// plugin row is skipped when another row for the same user and item covers an overlapping stretch
// of time: that row ran from ActivityDateInserted - PlaybackDuration to ActivityDateInserted, the
// plugin row from DateCreated to DateCreated + PlayDuration, with 5 minutes of slack either side.
// This still catches everything 112 did (a row starting within 5 minutes of the plugin row).
exports.up = async function (knex) {
  await knex.schema.raw(`
    CREATE OR REPLACE PROCEDURE public.ji_insert_playback_plugin_data_to_activity_table(
      )
    LANGUAGE 'plpgsql'
    AS $BODY$
            BEGIN
                insert into jf_playback_activity
                  SELECT
                  rowid,
                  false "IsPaused",
                  pb."UserId",
                  u."Name",
                  pb."ClientName",
                  pb."DeviceName",
                  null "DeviceId",
                  null "ApplicationVersion",
                  "ItemId" "NowPlayingItemId",
                  "ItemName" "NowPlayingItemName",
                  CASE WHEN e."EpisodeId"=pb."ItemId" THEN e."SeasonId" ELSE null END  "SeasonId",
                  CASE WHEN i."Id"=e."SeriesId" THEN i."Name" ELSE null END  "SeriesName",
                  CASE WHEN e."EpisodeId"=pb."ItemId" THEN e."EpisodeId" ELSE null END "EpisodeId",
                  "PlayDuration" "PlaybackDuration",
                  pb."DateCreated" "ActivityDateInserted",
                  "PlaybackMethod" "PlayMethod",
                  null "MediaStreams",
                  null "TranscodingInfo",
                  null "PlayState",
                  null "OriginalContainer",
                  null "RemoteEndPoint",
                  null "ServerId",
                  true "imported"
                    FROM public.jf_playback_reporting_plugin_data pb
                    LEFT JOIN public.jf_users u
                    on u."Id"=pb."UserId"

                    LEFT JOIN public.jf_library_episodes e
                    on e."EpisodeId"=pb."ItemId"

                    LEFT JOIN public.jf_library_items i
                    on i."Id"=pb."ItemId"
                    or i."Id"=e."SeriesId"

                    WHERE NOT EXISTS
                    (
                      SELECT 1
                      FROM jf_playback_activity a
                      WHERE a."Id" = pb.rowid::text
                    )
                    AND NOT EXISTS
                    (
                      SELECT 1
                      FROM jf_playback_activity a
                      WHERE a."UserId" = pb."UserId"
                      AND a."ActivityDateInserted" >= pb."DateCreated" - interval '5 minutes'
                      AND a."ActivityDateInserted" - make_interval(secs => GREATEST(COALESCE(a."PlaybackDuration", 0), 0)::double precision)
                        <= pb."DateCreated" + make_interval(secs => GREATEST(COALESCE(pb."PlayDuration", 0), 0)::double precision) + interval '5 minutes'
                      AND (a."NowPlayingItemId" = pb."ItemId" OR a."EpisodeId" = pb."ItemId")
                    )
                    AND
                    (i."Type" is not null OR (i."Type"='Series' and e."SeasonId" is not null and  e."Id" is not null ));
                      END;


    $BODY$;
    ALTER PROCEDURE public.ji_insert_playback_plugin_data_to_activity_table()
    OWNER TO "${process.env.POSTGRES_ROLE}";
  `);
};

// Back to the 112 definition (a 5-minute window around the start).
exports.down = require("./112_ji_insert_playback_plugin_data_per_row_dedupe").up;
