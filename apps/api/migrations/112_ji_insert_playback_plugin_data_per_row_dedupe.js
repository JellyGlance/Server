// The Playback Reporting import used to skip everything once any jf_playback_activity row had
// imported=true. Jellystat, Tautulli, Trakt and Jellyfin imports set that flag too, so after any
// of them the plugin's rows were never imported. Now each plugin row is skipped only when it is
// already there: either its own row (Id = rowid, as this procedure has always written it) or the
// same play from another import (same user and item, starting within 5 minutes, the window the
// Tautulli import uses). Running it again inserts nothing new.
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
                      AND a."ActivityDateInserted" BETWEEN pb."DateCreated" - interval '5 minutes' AND pb."DateCreated" + interval '5 minutes'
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

// Back to the 093 definition, which brings back the all-or-nothing imported=true guard.
exports.down = require("./093_ji_insert_playback_plugin_data_to_activity_table_EpisodeID_Fix").up;
