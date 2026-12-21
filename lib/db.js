// Postgres access. On Vercel this uses Neon over HTTP (DATABASE_URL).
// Locally (no DATABASE_URL) it falls back to an in-process PGlite database.
let queryFn = null;
let ready = null;

async function connect() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (url) {
    const { neon } = await import('@neondatabase/serverless');
    const sql = neon(url);
    queryFn = (text, params = []) => sql.query(text, params);
  } else if (process.env.VERCEL) {
    throw new Error('DATABASE_URL is not set: connect a Neon database to this Vercel project.');
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const db = new PGlite();
    queryFn = async (text, params = []) => (await db.query(text, params)).rows;
  }
  for (const stmt of SCHEMA) await queryFn(stmt);
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS mm_rooms (
     code text PRIMARY KEY,
     teacher_key text NOT NULL,
     unit text NOT NULL,
     team_count int NOT NULL,
     status text NOT NULL DEFAULT 'lobby',
     show_race boolean NOT NULL DEFAULT true,
     hint_limit int NOT NULL DEFAULT 30,
     created_at timestamptz NOT NULL DEFAULT now(),
     started_at timestamptz,
     ended_at timestamptz
   )`,
  `CREATE TABLE IF NOT EXISTS mm_teams (
     room text NOT NULL REFERENCES mm_rooms(code) ON DELETE CASCADE,
     team int NOT NULL,
     hints_used int NOT NULL DEFAULT 0,
     wrong int NOT NULL DEFAULT 0,
     finished_at timestamptz,
     PRIMARY KEY (room, team)
   )`,
  `CREATE TABLE IF NOT EXISTS mm_students (
     id text PRIMARY KEY,
     room text NOT NULL REFERENCES mm_rooms(code) ON DELETE CASCADE,
     name text NOT NULL,
     team int,
     branch int,
     joined_at timestamptz NOT NULL DEFAULT now(),
     last_seen timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS mm_students_room ON mm_students(room)`,
  `CREATE TABLE IF NOT EXISTS mm_answers (
     room text NOT NULL REFERENCES mm_rooms(code) ON DELETE CASCADE,
     team int NOT NULL,
     qid int NOT NULL,
     value text NOT NULL,
     by_name text NOT NULL,
     at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (room, team, qid)
   )`,
  `CREATE TABLE IF NOT EXISTS mm_hints (
     room text NOT NULL REFERENCES mm_rooms(code) ON DELETE CASCADE,
     team int NOT NULL,
     qid int NOT NULL,
     by_name text NOT NULL,
     at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (room, team, qid)
   )`,
];

export async function q(text, params) {
  if (!ready) ready = connect().catch((e) => { ready = null; throw e; });
  await ready;
  return queryFn(text, params);
}
