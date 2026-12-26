import { text } from '../lib/core/json.js';
import { api, cache, kv, db } from 'sdk';
import { sql } from 'sdk/db';
import { registry, parseCommand } from '../lib/router.js';
import { DUMP_ENABLED } from '../lib/modules/index.js';
import { renderHelpMainMenu } from '../lib/modules/help.js';
import { fetch } from '../lib/core/http.js';
import { URL, URLSearchParams, decodeBase64 } from '../lib/core/url.js';
import { gzipSync, gunzipSync } from '../lib/vendor/fflate.js';

// Read-only bot checks plus temporary storage probes; sends no chat messages.
export default async function () {
  const me = await api.getMe();
  const checks: Record<string, boolean | string> = {};
  const modules = registry();
  checks.modules =
    modules.length === (DUMP_ENABLED ? 7 : 6) &&
    modules.every((module) => module.commands.length > 0);
  checks.dumpRegistration = modules.some((module) => module.id === 'dump') === DUMP_ENABLED;
  checks.url = new URL('https://example.com/a?token=a%2Bb').searchParams.get('token') === 'a+b';
  checks.forms = new URLSearchParams({ url: 'a b' }).toString() === 'url=a+b';
  checks.base64 = decodeBase64('aGVsbG8=') === 'hello';
  checks.noAi = !modules.some((module) => module.id === 'ai');
  checks.router = parseCommand(`/ping@${me.username}`, '/', me.username).command === 'ping';
  const help = renderHelpMainMenu(
    modules.map((module) => ({ id: module.id, name: module.name })),
    1,
  );
  checks.help =
    help.text.includes('/dl') &&
    help.text.includes('/dump') === DUMP_ENABLED &&
    help.keyboard.toJSON().inline_keyboard.length > 0;
  const bytes = new Uint8Array([1, 2, 3, 3, 3]);
  checks.compression = Array.from(gunzipSync(gzipSync(bytes))).join(',') === '1,2,3,3,3';
  const probeKey = `verify:${Date.now()}`;
  await cache.set(probeKey, true, { ttl: 10 });
  checks.cache = (await cache.get(probeKey)) === true;
  await kv.set(probeKey, true, { ttl: 10 });
  checks.kv = (await kv.get(probeKey)) === true;
  const table = await db.get(
    sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dump_sessions'`,
  );
  checks.schema = Boolean(table);
  if (table) {
    const value = 'x'.repeat(70000);
    try {
      await db.run(
        sql`INSERT INTO dump_sessions (id, value, expires_at) VALUES (${probeKey}, ${value}, ${Date.now() + 10000})`,
      );
      const stored = await db.get(sql`SELECT value FROM dump_sessions WHERE id = ${probeKey}`);
      checks.databaseWrite = stored?.value === value;
    } finally {
      await db.run(sql`DELETE FROM dump_sessions WHERE id = ${probeKey}`);
    }
  }
  try {
    const response = await fetch(
      'https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=en-US',
    );
    const data = await response.json();
    checks.bing = response.ok && Boolean(text(data, 'images', 0, 'urlbase'));
    const binary = await fetch(
      'https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=en-US',
    );
    checks.bodyBytes = (await binary.arrayBuffer()).byteLength > 0;
  } catch (error) {
    checks.bing = false;
    checks.bingError = error instanceof Error ? error.message : String(error);
  }
  return {
    bot: me.username,
    checks,
    passed: Object.entries(checks).every(([key, value]) => key.endsWith('Error') || value === true),
    runtime: {
      URL: typeof URL,
      TextEncoder: typeof TextEncoder,
      TextDecoder: typeof TextDecoder,
      URLSearchParams: typeof URLSearchParams,
      atob: typeof atob,
    },
  };
}
