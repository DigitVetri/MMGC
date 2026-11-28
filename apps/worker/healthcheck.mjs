// Container healthcheck: healthy when the worker's heartbeat row is fresh (it beats every minute).
import process from 'node:process';
import pg from 'pg';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 4000 });
try {
  await client.connect();
  const r = await client.query("select extract(epoch from now() - beat_at) as age from worker_heartbeats where name = 'worker'");
  const age = Number(r.rows[0]?.age);
  process.exit(Number.isFinite(age) && age < 150 ? 0 : 1);
} catch {
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}
