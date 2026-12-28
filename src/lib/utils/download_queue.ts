import { tasks } from 'sdk';
import { count } from '../core/json.js';
import { telegram } from '../core/telegram.js';
import type { BotContext } from '../router.js';
import { logger } from './logger.js';

export async function deleteDownloadProgress(chatId: number, messageId?: number) {
  if (!messageId || messageId < 0 || !Number.isSafeInteger(messageId)) return;
  await telegram.deleteMessage(chatId, messageId).catch((err) => {
    logger.warn({ err }, 'failed to delete download progress message');
  });
}

export async function queueDownloads(
  ctx: BotContext,
  links: { url: string }[],
  mode: 'media' | 'file' = 'media',
) {
  if (!ctx.chat) return;
  const enqueue = (url: string, progressMessageId?: number) =>
    tasks.enqueue('process_message', {
      kind: 'message',
      progressMessageId,
      message: {
        chat: ctx.chat,
        message_id: ctx.msg?.message_id,
        message_thread_id: ctx.msg?.message_thread_id,
        from: ctx.from?.id ? { id: ctx.from.id } : undefined,
        text: `${ctx.prefix}dl ${mode === 'file' ? 'file ' : ''}${url}`,
      },
    });

  if (links.length === 1) {
    // The worker can start immediately, so capture the reply ID before enqueueing.
    const progress = await ctx.respond('Downloading your post…').catch(() => null);
    const progressMessageId = count(progress, 'message_id');
    try {
      await enqueue(links[0].url, progressMessageId);
    } catch {
      await deleteDownloadProgress(ctx.chat.id, progressMessageId);
      await ctx.respond('Could not queue the download. Please try again.');
    }
    return;
  }

  const results = await Promise.allSettled(links.map((link) => enqueue(link.url)));
  const accepted = results.filter((result) => result.status === 'fulfilled').length;
  await ctx.respond(
    `Queued ${accepted} of ${links.length} posts.${accepted < links.length ? ' Please retry missing posts separately.' : ''}`,
  );
}
