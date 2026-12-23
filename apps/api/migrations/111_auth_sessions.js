// One row per JellyGlance sign-in (web or companion app), so people can see where they're signed
// in and sign a session out. The token carries the row id as its "sid" claim.
exports.up = async function (knex) {
  if (!(await knex.schema.hasTable("jg_auth_sessions"))) {
    await knex.schema.createTable("jg_auth_sessions", (table) => {
      table.uuid("id").primary();
      table.text("user_key").notNullable();
      table.text("user_name").notNullable().defaultTo("");
      table.text("auth_mode").notNullable().defaultTo("local");
      table.text("client").notNullable().defaultTo("web");
      table.text("user_agent").notNullable().defaultTo("");
      // X-Client header, e.g. "companion/1.0.10".
      table.text("client_version").notNullable().defaultTo("");
      table.text("ip").notNullable().defaultTo("");
      table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
      table.timestamp("last_seen_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
      table.timestamp("expires_at", { useTz: true });
      table.timestamp("revoked_at", { useTz: true });
      table.index(["user_key"]);
    });
  }

  // Small settings for sign-ins, kept out of app_config so a settings save can't overwrite them.
  // legacy_revoked_at: tokens from before sessions were tracked (no sid) and issued before this are refused.
  if (!(await knex.schema.hasTable("jg_auth_session_settings"))) {
    await knex.schema.createTable("jg_auth_session_settings", (table) => {
      table.text("key").primary();
      table.text("value");
    });
  }
};

exports.down = async function (knex) {
  await knex.schema.dropTableIfExists("jg_auth_session_settings");
  await knex.schema.dropTableIfExists("jg_auth_sessions");
};
