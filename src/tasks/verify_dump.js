import { api } from 'sdk';
import { environment } from '../lib/core/environment.js';
import { fetch } from '../lib/core/http.js';

// Read-only API compatibility check. No partitions or Telegram messages are sent.
export default async function () {
  const env = await environment();
  if (!env.DUMP_API_URL || !env.DUMP_API_SECRET) return { configured: false, passed: false };
  const headers = { 'x-dump-secret': env.DUMP_API_SECRET };
  const response = await fetch(env.DUMP_API_URL, { headers, redirect: 'error' });
  const health = await response.json();
  const me = await api.getMe();
  const invalid = await fetch(env.DUMP_API_URL, {
    method: 'POST',
    redirect: 'error',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const checks = {
    authenticated: response.ok && health.ok === true,
    version: health.version === 2,
    sameBot: health.botId === me.id,
    capabilities: ['sha256', 'dst_extents', 'zstd'].every((name) =>
      health.capabilities?.includes(name),
    ),
    invalidRequestRejected: invalid.status === 400,
  };
  return {
    configured: true,
    bot: me.username,
    checks,
    passed: Object.values(checks).every(Boolean),
  };
}
