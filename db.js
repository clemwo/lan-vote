// Tiny database layer: SQLite file by default, Postgres when DATABASE_URL is set.
// All queries use "?" placeholders and are written to run on both.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id {{ID}},
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id {{ID}},
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE TABLE IF NOT EXISTS games (
  id {{ID}},
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  added_by INTEGER NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  UNIQUE (room_id, name_lower)
);
CREATE TABLE IF NOT EXISTS polls (
  id {{ID}},
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  started_by INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  closed_at BIGINT
);
CREATE TABLE IF NOT EXISTS poll_options (
  poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  game_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (poll_id, game_id)
);
CREATE TABLE IF NOT EXISTS ballots (
  poll_id INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ranking TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (poll_id, user_id)
);
CREATE TABLE IF NOT EXISTS bans (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (room_id, user_id)
);
CREATE TABLE IF NOT EXISTS ratings (
  game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fun INTEGER,     -- 1..5 stars
  setup INTEGER,   -- 1 plug & play .. 5 painful to get running
  length INTEGER,  -- 1 under 10 min .. 5 over 2 hours per round
  skill INTEGER,   -- 1 pure luck .. 5 pure skill
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (game_id, user_id)
);
CREATE TABLE IF NOT EXISTS store_cache (
  cache_key TEXT PRIMARY KEY,
  data TEXT,
  fetched_at BIGINT NOT NULL
);
-- Old Steam-only cache, replaced by store_cache.
CREATE TABLE IF NOT EXISTS game_info (
  appid INTEGER PRIMARY KEY,
  data TEXT,
  fetched_at BIGINT NOT NULL
);
`;

// Columns added after the first release. Each runs once; "already exists" errors are ignored.
const MIGRATIONS = [
  'ALTER TABLE games ADD COLUMN steam_appid INTEGER',
  'ALTER TABLE games ADD COLUMN link TEXT',
  // Manual details; NULL means "use Steam data / unknown".
  'ALTER TABLE games ADD COLUMN players INTEGER',
  'ALTER TABLE games ADD COLUMN lan INTEGER',
  'ALTER TABLE games ADD COLUMN online INTEGER',
  // Guests sign in with a name only; their pass_hash is ''.
  'ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0',
  // 1 when a vote ended by itself because everyone online had voted.
  'ALTER TABLE polls ADD COLUMN auto_closed INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE games ADD COLUMN gog_id INTEGER',
  'ALTER TABLE games ADD COLUMN size_gb REAL', // disk space entered by hand
  'ALTER TABLE polls ADD COLUMN reveal_mode TEXT', // how the results were revealed: instant, quick or cinematic
  'ALTER TABLE ratings ADD COLUMN soren INTEGER', // is Sören too good at this game? 1 yes, 0 no
  'ALTER TABLE rooms ADD COLUMN reveal_mode TEXT', // the host's last choice, also used when the vote ends by itself
  'ALTER TABLE users ADD COLUMN steam TEXT', // Steam name, friend code or profile link, shown to the party
];

export async function openDb() {
  if (process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  return openSqlite(process.env.SQLITE_FILE || 'lan-vote.db');
}

async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA.replaceAll('{{ID}}', 'INTEGER PRIMARY KEY AUTOINCREMENT'));
  for (const m of MIGRATIONS) {
    try {
      db.exec(m);
    } catch (e) {
      if (!/duplicate column/i.test(e.message)) throw e;
    }
  }
  const cache = new Map();
  const stmt = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  const api = {
    kind: 'sqlite',
    async all(sql, params = []) {
      return stmt(sql).all(...params).map((r) => ({ ...r }));
    },
    async get(sql, params = []) {
      return (await api.all(sql, params))[0];
    },
    async run(sql, params = []) {
      stmt(sql).run(...params);
    },
    // Runs fn inside a transaction. SQLite is synchronous and single-process,
    // and fn only awaits our own synchronous calls, so nothing interleaves.
    async tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn(api);
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return api;
}

async function openPostgres(url) {
  const { default: pg } = await import('pg');
  // Use SSL for databases reached over the internet. Local and private-network
  // hosts (localhost, or Render's internal names like "dpg-xxxx-a") skip it.
  // PGSSL=on|off overrides.
  const host = new URL(url).hostname;
  const internal = host === 'localhost' || host === '127.0.0.1' || !host.includes('.');
  const useSsl = process.env.PGSSL ? process.env.PGSSL === 'on' : !internal;
  const pool = new pg.Pool({
    connectionString: url,
    ssl: useSsl ? { rejectUnauthorized: false } : false,
  });
  const toPg = (sql) => {
    let i = 0;
    return sql.replace(/\?/g, () => `$${++i}`);
  };
  await pool.query(SCHEMA.replaceAll('{{ID}}', 'SERIAL PRIMARY KEY'));
  for (const m of MIGRATIONS) await pool.query(m.replace('ADD COLUMN', 'ADD COLUMN IF NOT EXISTS'));
  const wrap = (client) => {
    const api = {
      kind: 'postgres',
      async all(sql, params = []) {
        const res = await client.query(toPg(sql), params);
        // pg returns BIGINT as string; convert numeric-looking timestamp columns.
        return res.rows.map((r) => {
          for (const k of Object.keys(r)) {
            if (typeof r[k] === 'string' && /_at$/.test(k)) r[k] = Number(r[k]);
          }
          return r;
        });
      },
      async get(sql, params = []) {
        return (await api.all(sql, params))[0];
      },
      async run(sql, params = []) {
        await client.query(toPg(sql), params);
      },
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn(wrap(c));
          await c.query('COMMIT');
          return out;
        } catch (e) {
          await c.query('ROLLBACK');
          throw e;
        } finally {
          c.release();
        }
      },
    };
    return api;
  };
  return wrap(pool);
}
