import { handleMessage } from '../lib/router.js';
export default async function ({ kind, message, updateId }) {
  await handleMessage(
    kind,
    message,
    { update: { update_id: updateId, [kind]: message } },
    { queued: true },
  );
}
