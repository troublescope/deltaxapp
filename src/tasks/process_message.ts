import { handleMessage } from '../lib/router.js';
export default async function ({
  kind,
  message,
  updateId,
}: {
  kind: 'message';
  message: NonNullable<import('@grammyjs/types').Update['message']>;
  updateId?: number;
}) {
  await handleMessage(
    kind,
    message,
    { update: { update_id: updateId, [kind]: message } },
    { queued: true },
  );
}
