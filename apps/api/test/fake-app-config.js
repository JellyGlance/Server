// In-memory app_config row in place of Postgres, for tests of settings writers. It understands
// the statements app-settings.js sends and models the row lock: SELECT ... FOR UPDATE and every
// UPDATE wait until the transaction holding the lock commits or rolls back, as Postgres does.
function createFakeAppConfig(settings = {}) {
  const row = { settings: structuredClone(settings) };
  const statements = [];
  let lock = null;

  // Waits for the row lock, unless `owner` already holds it.
  async function acquire(owner) {
    while (lock && lock.owner !== owner) await lock.released;
    if (!lock) {
      let release;
      lock = { owner, released: new Promise((resolve) => (release = resolve)) };
      lock.release = () => {
        lock = null;
        release();
      };
    }
  }

  function apply(sql, params) {
    const value = typeof params[0] === "string" ? JSON.parse(params[0]) : structuredClone(params[0]);
    if (/\|\|/.test(sql)) row.settings = { ...row.settings, ...value };
    else row.settings = value;
  }

  async function run(owner, sql, params = []) {
    const text = sql.trim();
    statements.push(text.split(/\s+/)[0]);
    if (/^SELECT/i.test(text)) {
      if (/FOR UPDATE/i.test(text)) await acquire(owner);
      return { rows: [{ settings: structuredClone(row.settings) }] };
    }
    if (/^UPDATE app_config/i.test(text) && /settings/.test(text)) {
      const autocommit = !lock || lock.owner !== owner;
      await acquire(owner);
      apply(text, params);
      if (autocommit) lock.release();
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  const db = {
    query: (sql, params) => run(Symbol("autocommit"), sql, params),
    pool: {
      async connect() {
        const owner = Symbol("client");
        return {
          async query(sql, params) {
            if (/^(COMMIT|ROLLBACK)/i.test(sql.trim())) {
              statements.push(sql.trim());
              if (lock?.owner === owner) lock.release();
              return { rows: [] };
            }
            return run(owner, sql, params);
          },
          release() {
            if (lock?.owner === owner) lock.release();
          },
        };
      },
    },
  };

  return { db, row, statements };
}

module.exports = { createFakeAppConfig };
