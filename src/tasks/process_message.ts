import { handleMessage } from '../lib/router.js';
import { deleteDownloadProgress } from '../lib/utils/download_queue.js';

export default async function ({
  kind,
  message,
  updateId,
  progressMessageId,
}: {
  kind: 'message';
  message: NonNullable<import('@grammyjs/types').Update['message']>;
  updateId?: number;
  progressMessageId?: number;
}) {
  try {
    await handleMessage(
      kind,
      message,
      { update: { update_id: updateId, [kind]: message } },
      { queued: true },
    );
  } finally {
    if (progressMessageId && message.chat) {
      await deleteDownloadProgress(message.chat.id, progressMessageId);
    }
  }
}
