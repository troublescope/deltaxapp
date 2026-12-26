import { db } from 'sdk';
import { sql } from 'sdk/db';
import { getConfig } from '../config.js';

export async function environment() {
  const config = await getConfig();
  return {
    OWNER_ID: config.ownerId,
    DUMP_API_URL: config.dumpApiUrl,
    DUMP_API_SECRET: config.dumpApiSecret,
    config,
  };
}

// Large OTA manifests exceed KV's 64 KB value limit; store sessions in SQLite.
export const documents = {
  collection(name) {
    if (name !== 'dump_sessions') throw new Error('Unknown collection.');
    return {
      async get(id) {
        const row = await db.get(
          sql`SELECT value FROM dump_sessions WHERE id = ${id} AND expires_at > ${Date.now()}`,
        );
        return row ? JSON.parse(row.value) : null;
      },
      async set(id, value) {
        const expires = Date.now() + 30 * 60 * 1000;
        await db.run(
          sql`INSERT INTO dump_sessions (id, value, expires_at) VALUES (${id}, ${JSON.stringify(value)}, ${expires}) ON CONFLICT(id) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
        );
        await db.run(sql`DELETE FROM dump_sessions WHERE expires_at <= ${Date.now()}`);
      },
    };
  },
};
