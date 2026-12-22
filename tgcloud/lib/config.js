import { kv } from 'sdk';

export async function getConfig() {
  return (await kv.get('settings:config')) || {};
}

// Invoked through tasks/configure using the authenticated CLI; never an endpoint.
export async function configure(input) {
  const allowed = ['ownerId', 'greetings'];
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new Error('Unknown configuration field.');
  if (input.ownerId !== undefined && (!Number.isSafeInteger(input.ownerId) || input.ownerId <= 0))
    throw new Error('ownerId must be a positive Telegram user ID.');
  if (input.greetings !== undefined && typeof input.greetings !== 'boolean')
    throw new Error('greetings must be true or false.');
  // CAS preserves simultaneous partial configuration updates.
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await kv.get('settings:config');
    const next = { ...(current || {}), ...input };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    if ((await kv.compareAndSwap('settings:config', current, next)).ok) {
      return { configured: Object.keys(next).sort(), ownerConfigured: Boolean(next.ownerId) };
    }
  }
  throw new Error('Configuration changed concurrently. Try again.');
}
