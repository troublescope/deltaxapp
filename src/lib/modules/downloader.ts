import type { BotContext } from '../router.js';
import type { MediaItem } from '../utils/media.js';
import { InlineKeyboard } from '../core/telegram.js';
import { BaseModule } from '../core/index.js';
import { escapeHtml, stripHtml, unescapeHtml } from '../html.js';

import {
  formatCount,
  getChatId,
  buildGuestMediaContainer,
  chunkMediaItems,
  createTelegramAlbum,
  truncateCaption,
  findSupportedUrl,
  extractMedia,
  extractDownloadTarget,
  isGuestMode,
  statusLine,
  logger,
} from '../utils/index.js';

interface Download {
  items: MediaItem[];
  caption?: string;
  author?: { username?: string; name?: string };
  isLiveStream?: boolean;
  stats?: Partial<Record<'views' | 'likes' | 'comments' | 'shares', number>>;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
function readDownload(value: unknown): Download | null {
  if (!record(value) || !Array.isArray(value.items)) return null;
  const items: MediaItem[] = [];
  for (const item of value.items) {
    if (
      !record(item) ||
      (item.type !== 'photo' && item.type !== 'video') ||
      typeof item.url !== 'string' ||
      !/^https?:\/\//i.test(item.url)
    )
      continue;
    items.push({
      type: item.type,
      url: item.url,
      thumbnailUrl: typeof item.thumbnailUrl === 'string' ? item.thumbnailUrl : undefined,
    });
  }
  const stats: Download['stats'] = {};
  if (record(value.stats))
    for (const key of ['views', 'likes', 'comments', 'shares'] as const) {
      const n = value.stats[key];
      if (typeof n === 'number') stats[key] = n;
    }
  const author = record(value.author) ? value.author : {};
  return {
    items,
    stats,
    isLiveStream: value.isLiveStream === true,
    caption: typeof value.caption === 'string' ? value.caption : undefined,
    author: {
      username: typeof author.username === 'string' ? author.username : undefined,
      name: typeof author.name === 'string' ? author.name : undefined,
    },
  };
}
/**
 * DownloaderModule handles media extraction and downloads for Instagram, TikTok, and X.
 * Registers /dl, /download, and handles guest URL messages.
 */
export class DownloaderModule extends BaseModule {
  id = 'downloader';
  name = 'Downloader';
  description = 'Downloads media from Instagram, TikTok and X';
  version = '1.0.0';

  setup() {
    this.command(
      ['dl', 'download'],
      async (ctx) => {
        const target = extractDownloadTarget(
          ctx.input,
          ctx.replyMsg,
          ctx.prefix,
          ctx.msg?.entities,
        );
        if (!target) {
          const command = `${escapeHtml(ctx.prefix)}dl`;
          const usageMsg =
            `<b>Download media</b>\n` +
            `<code>${command} &lt;url&gt;</code>\n\n` +
            `<blockquote expandable>` +
            `<b>Platforms</b>\n` +
            `Instagram · reels, posts, carousels\n` +
            `TikTok · videos, photo slides\n` +
            `X · videos, GIFs, photos\n\n` +
            `Send the link on its own, or reply to a message that contains it\n\n` +
            `Example: <code>${command} https://www.instagram.com/p/POST_ID/</code>` +
            `</blockquote>`;
          await ctx.respond(usageMsg);
          return;
        }

        await this.handleDownload(ctx, target.url, target.platform);
      },
      {
        description: 'Download media from Instagram, TikTok or X',
        usage: '<url>',
      },
    );

    this.on('message:text', async (ctx) => {
      if (ctx.chat?.type === 'private') {
        const text = ctx.message?.text || '';
        if (text.startsWith('/')) return;

        const detected = findSupportedUrl(text);
        if (detected) {
          await this.handleDownload(ctx, detected.url, detected.platform);
        }
      }
    });

    this.on('guest_message:text', async (ctx) => {
      if (ctx.guest?.kind === 'url') {
        await this.handleDownload(ctx, ctx.guest.url, ctx.guest.platform);
      }
    });
  }

  /**
   * Unified media processor and uploader:
   * Supports native multi-item Telegram albums (sendMediaGroup) for carousels & slides
   * across direct chat and group chats.
   */
  async handleDownload(ctx: BotContext, url: string, platform: string) {
    const platformLabel =
      platform === 'instagram' ? 'Instagram' : platform === 'tiktok' ? 'TikTok' : 'X (Twitter)';

    const chatId = getChatId(ctx);

    const replyMessageId = ctx.msg?.message_id;
    const isGuestQuery = Boolean(ctx.isGuest || ctx.guest || isGuestMode(ctx));

    if (chatId && !isGuestQuery) {
      await ctx.api.sendChatAction(chatId, 'upload_video').catch(() => {});
    }

    let result: Download | null = null;
    try {
      result = readDownload(await extractMedia(url));
    } catch (err) {
      logger.error({ err, platform }, 'failed to extract media');
    }

    if (!result || result.items.length === 0) {
      const reason = 'The post may be private, deleted or restricted by the platform';
      const errorMsg =
        statusLine('fail', `Could not download media from ${platformLabel}`) + `\n\n${reason}`;

      if (isGuestQuery) {
        await ctx
          .answerGuestQuery({
            type: 'article',
            id: `guest_err_${Date.now()}`,
            title: `No ${platformLabel} media`,
            description: reason,
            input_message_content: {
              message_text: errorMsg,
              parse_mode: 'HTML',
            },
          })
          .catch(() => {});
      } else if (chatId) {
        await ctx.api
          .sendMessage(chatId, errorMsg, {
            parse_mode: 'HTML',
            reply_parameters: replyMessageId ? { message_id: replyMessageId } : undefined,
          })
          .catch(() => {});
      }
      return;
    }

    const metrics = [];
    const stats = result.stats || {};
    if (stats.views !== undefined && stats.views !== null && stats.views !== 0) {
      metrics.push(`views ${formatCount(stats.views)}`);
    }
    if (stats.likes !== undefined && stats.likes !== null && stats.likes !== 0) {
      metrics.push(`likes ${formatCount(stats.likes)}`);
    }
    if (stats.comments !== undefined && stats.comments !== null && stats.comments !== 0) {
      metrics.push(`comments ${formatCount(stats.comments)}`);
    }
    if (stats.shares !== undefined && stats.shares !== null && stats.shares !== 0) {
      metrics.push(`shares ${formatCount(stats.shares)}`);
    }
    const metricsLine = metrics.length ? `<code>${escapeHtml(metrics.join(' · '))}</code>` : '';

    const cleanCaption = result.caption ? unescapeHtml(stripHtml(result.caption)).trim() : '';

    const authorName = result.author?.username
      ? result.author.username.startsWith('@')
        ? result.author.username
        : `@${result.author.username}`
      : result.author?.name;
    const authorLine = authorName ? `By ${escapeHtml(authorName)}` : '';
    const brandLine = '<a href="https://t.me/deltadiscuss">© DeltaxApps</a>';

    const buildStandardCaption = (bodyText: string) => {
      const parts = [];
      if (metricsLine) parts.push(metricsLine);
      if (bodyText) {
        parts.push(`<blockquote expandable>${escapeHtml(bodyText)}</blockquote>`);
      }
      if (authorLine) parts.push(authorLine);
      parts.push(brandLine);

      return parts.join('\n\n');
    };

    const buttonText = result.isLiveStream ? 'Open TikTok live page' : 'Open original post';

    if (ctx.isInline) {
      const caption = [cleanCaption, authorName ? `By ${authorName}` : '']
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 900);
      await ctx.answerGuestQuery(
        result.items.slice(0, 50).map((item, index) => {
          const common = {
            id: `media_${index}`,
            title: `${platformLabel} media ${index + 1}`,
            caption,
            reply_markup: new InlineKeyboard().url(buttonText, url),
          };
          if (item.type === 'photo')
            return {
              ...common,
              type: 'photo',
              photo_url: item.url,
              thumbnail_url: item.thumbnailUrl || item.url,
            };
          if (item.thumbnailUrl)
            return {
              ...common,
              type: 'video',
              video_url: item.url,
              mime_type: 'video/mp4',
              thumbnail_url: item.thumbnailUrl,
            };
          return {
            ...common,
            type: 'article',
            input_message_content: { message_text: `${caption}\n\n${item.url}`.trim() },
          };
        }),
      );
      return;
    }

    if (isGuestQuery) {
      const blocks = [];

      if (metricsLine) {
        blocks.push(`<p>${metricsLine}</p>`);
      }

      if (cleanCaption) {
        const formattedLines = escapeHtml(cleanCaption).replace(/\r?\n/g, '<br/>');
        blocks.push(`<blockquote expandable>${formattedLines}</blockquote>`);
      }

      if (authorLine) {
        blocks.push(`<p>${authorLine}</p>`);
      }

      blocks.push(`<p>${brandLine}</p>`);

      const mediaContainer = buildGuestMediaContainer(result.items);
      const buttonRow = `<tg-button-row align="center">\n  <tg-button type="url" style="primary" url="${escapeHtml(url)}">${buttonText}</tg-button>\n</tg-button-row>`;
      const richHtml = [mediaContainer, ...blocks, buttonRow].join('\n\n');

      await ctx.answerGuestQuery({
        type: 'article',
        id: `guest_${Date.now()}`,
        title: result.isLiveStream
          ? `TikTok live stream${result.author?.name ? `: ${result.author.name}` : ''}`
          : `${platformLabel} ${result.items.length > 1 ? `slideshow (${result.items.length} items)` : 'media'}`,
        thumbnail_url: result.items[0].thumbnailUrl || result.items[0].url,
        input_message_content: {
          rich_message: {
            html: richHtml,
          },
        },
      });
      return;
    }

    // Truncate cleanly for 1024-character caption limit in standard Telegram chats
    const overhead =
      (metricsLine ? metricsLine.length + 2 : 0) +
      (authorLine ? authorLine.length + 2 : 0) +
      brandLine.length +
      95;
    const standardBody = truncateCaption(cleanCaption, 1024, overhead);

    const caption = buildStandardCaption(standardBody);
    const keyboard = new InlineKeyboard().url(buttonText, url);

    try {
      if (!chatId) {
        throw new Error('No target chatId found');
      }

      if (result.items.length === 1) {
        const item = result.items[0];
        if (item.type === 'video') {
          await ctx.api.sendVideo(chatId, item.url, {
            caption,
            parse_mode: 'HTML',
            reply_markup: keyboard,
            reply_parameters: replyMessageId ? { message_id: replyMessageId } : undefined,
          });
        } else {
          await ctx.api.sendPhoto(chatId, item.url, {
            caption,
            parse_mode: 'HTML',
            reply_markup: keyboard,
            reply_parameters: replyMessageId ? { message_id: replyMessageId } : undefined,
          });
        }
      } else {
        // Telegram sendMediaGroup supports albums between 2 and 10 items
        const chunks = chunkMediaItems(result.items, 10);
        for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
          const chunk = chunks[chunkIdx];

          if (chunk.length === 1) {
            // Standalone leftover item
            const item = chunk[0];
            if (item.type === 'video') {
              await ctx.api.sendVideo(chatId, item.url);
            } else {
              await ctx.api.sendPhoto(chatId, item.url);
            }
          } else {
            const group = createTelegramAlbum(chunk, caption, chunkIdx === 0);

            await ctx.api.sendMediaGroup(chatId, group, {
              reply_parameters:
                chunkIdx === 0 && replyMessageId ? { message_id: replyMessageId } : undefined,
            });
          }
        }
      }
    } catch (sendErr) {
      logger.warn({ err: sendErr, platform }, 'direct media upload failed, attempting fallback');

      // Fallback for regular chat if Telegram server cannot download the media directly
      if (chatId) {
        const downloadLinksHtml = result.items
          .map(
            (it, idx) =>
              `• <a href="${escapeHtml(it.url)}">${it.type === 'video' ? 'Video' : 'Photo'} ${idx + 1}</a>`,
          )
          .join('\n');

        const fallbackMsg =
          statusLine('warn', `Could not send ${platformLabel} media as an attachment`) +
          `\n\n${buildStandardCaption(standardBody)}\n\n` +
          `<b>Download links</b>\n${downloadLinksHtml}`;

        await ctx.api
          .sendMessage(chatId, fallbackMsg, {
            parse_mode: 'HTML',
            reply_markup: keyboard,
            reply_parameters: replyMessageId ? { message_id: replyMessageId } : undefined,
          })
          .catch(() => {});
      }
    }
  }
}
