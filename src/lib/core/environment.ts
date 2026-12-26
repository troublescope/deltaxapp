import type { Manifest } from '../utils/extractors/payload.js';
import { isRecord } from './json.js';
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { getConfig } from '../config.js';

export interface DumpSession {
  id: string;
  createdAt: number;
  manifest: Manifest;
}
function validSession(value: unknown): value is DumpSession {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.createdAt !== 'number')
    return false;
  const m = value.manifest;
  return (
    isRecord(m) &&
    typeof m.url === 'string' &&
    typeof m.incremental === 'boolean' &&
    ['dataStart', 'payloadStart', 'totalZipSize', 'blockSize', 'downloadedBytes'].every((key) =>
      Number.isSafeInteger(m[key]),
    ) &&
    Array.isArray(m.partitions) &&
    m.partitions.every(
      (p: unknown) =>
        isRecord(p) &&
        typeof p.name === 'string' &&
        typeof p.hash === 'string' &&
        typeof p.incremental === 'boolean' &&
        Number.isSafeInteger(p.size) &&
        Number.isSafeInteger(p.compressedBytes) &&
        Array.isArray(p.operations) &&
        p.operations.every(
          (op: unknown) =>
            isRecord(op) &&
            Number.isSafeInteger(op.type) &&
            Number.isSafeInteger(op.dataOffset) &&
            Number.isSafeInteger(op.dataLength) &&
            Array.isArray(op.dstExtents) &&
            op.dstExtents.every(
              (extent: unknown) =>
                isRecord(extent) &&
                Number.isSafeInteger(extent.startBlock) &&
                Number.isSafeInteger(extent.numBlocks),
            ),
        ),
    )
  );
}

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
  collection(name: 'dump_sessions') {
    if (name !== 'dump_sessions') throw new Error('Unknown collection.');
    return {
      async get(id: string) {
        const row = await db.get(
          sql`SELECT value FROM dump_sessions WHERE id = ${id} AND expires_at > ${Date.now()}`,
        );
        if (typeof row?.value !== 'string') return null;
        const session: unknown = JSON.parse(row.value);
        return validSession(session) && session.id === id ? session : null;
      },
      async set(id: string, value: DumpSession) {
        const expires = Date.now() + 30 * 60 * 1000;
        await db.run(
          sql`INSERT INTO dump_sessions (id, value, expires_at) VALUES (${id}, ${JSON.stringify(value)}, ${expires}) ON CONFLICT(id) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
        );
        await db.run(sql`DELETE FROM dump_sessions WHERE expires_at <= ${Date.now()}`);
      },
    };
  },
};
