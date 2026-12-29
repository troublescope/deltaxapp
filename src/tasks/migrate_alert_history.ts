import { kv } from 'sdk';
import { mergeLegacyHistory } from '../lib/modules/alert.js';

// Repeat with nextCursor until null. Retain group records as migration backups.
export default async function (input: { cursor?: string } = {}) {
  const page = await kv.entries({ prefix: 'namedetector:', limit: 50, cursor: input.cursor });
  let migrated = 0;
  for (const [key, value] of page.entries) {
    const match = key.match(/^namedetector:-?\d+:([1-9]\d*)$/);
    if (match && (await mergeLegacyHistory(Number(match[1]), value))) migrated++;
  }
  return { migrated, nextCursor: page.cursor };
}
