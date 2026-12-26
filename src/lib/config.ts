import { kv } from 'sdk';
import { publicUrl } from './core/http.js';

export interface Settings {
  ownerId?: number;
  greetings?: boolean;
  dumpApiUrl?: string;
  dumpApiSecret?: string;
}
function readSettings(value: unknown): Settings {
  if (value === null) return {};
  if (typeof value !== 'object') throw new Error('Invalid settings');
  const settings: Settings = {};
  if ('ownerId' in value && typeof value.ownerId === 'number') settings.ownerId = value.ownerId;
  if ('greetings' in value && typeof value.greetings === 'boolean')
    settings.greetings = value.greetings;
  if ('dumpApiUrl' in value && typeof value.dumpApiUrl === 'string')
    settings.dumpApiUrl = value.dumpApiUrl;
  if ('dumpApiSecret' in value && typeof value.dumpApiSecret === 'string')
    settings.dumpApiSecret = value.dumpApiSecret;
  return settings;
}
export async function getConfig() {
  return readSettings(await kv.get('settings:config'));
}

// Invoked through tasks/configure using the authenticated CLI; never an endpoint.
export async function configure(input: Record<string, unknown>) {
  const allowed = ['ownerId', 'greetings', 'dumpApiUrl', 'dumpApiSecret'];
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new Error('Unknown configuration field.');
  if (
    input.ownerId !== undefined &&
    (typeof input.ownerId !== 'number' ||
      !Number.isSafeInteger(input.ownerId) ||
      input.ownerId <= 0)
  )
    throw new Error('ownerId must be a positive Telegram user ID.');
  if (input.greetings !== undefined && typeof input.greetings !== 'boolean')
    throw new Error('greetings must be true or false.');
  if (input.dumpApiUrl !== undefined && input.dumpApiUrl !== null) {
    if (typeof input.dumpApiUrl !== 'string' || !input.dumpApiUrl.startsWith('https://'))
      throw new Error('dumpApiUrl must be a public HTTPS URL.');
    publicUrl(input.dumpApiUrl);
  }
  if (
    input.dumpApiSecret !== undefined &&
    input.dumpApiSecret !== null &&
    (typeof input.dumpApiSecret !== 'string' ||
      !input.dumpApiSecret ||
      input.dumpApiSecret !== input.dumpApiSecret.trim() ||
      input.dumpApiSecret.length > 4096 ||
      /[^\x20-\x7e]/.test(input.dumpApiSecret))
  )
    throw new Error(
      'dumpApiSecret must contain 1–4096 printable ASCII characters with no surrounding whitespace.',
    );
  // CAS preserves simultaneous partial configuration updates.
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await kv.get('settings:config');
    const next: Record<string, unknown> = {
      ...(typeof current === 'object' ? current : {}),
      ...input,
    };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    if (Boolean(next.dumpApiUrl) !== Boolean(next.dumpApiSecret))
      throw new Error('Set or clear dumpApiUrl and dumpApiSecret together.');
    if ((await kv.compareAndSwap('settings:config', current, next)).ok) {
      return { configured: Object.keys(next).sort(), ownerConfigured: Boolean(next.ownerId) };
    }
  }
  throw new Error('Configuration changed concurrently. Try again.');
}
