import pg from 'pg';

export function database(url) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // pg removes failed idle clients from the pool. Handle their error event so
  // a transient disconnect cannot crash the API; active queries still reject.
  pool.on('error', () => {});
  const db = { pool, query: (sql, args = []) => pool.query(sql, args) };
  db.transaction = fn => transaction(db, fn);
  return db;
}

export async function transaction(db, fn) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
