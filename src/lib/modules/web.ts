import { fetch, publicUrl } from '../core/http.js';
import { InlineKeyboard } from '../core/telegram.js';
import { BaseModule, PrefixService } from '../core/index.js';
import { escapeHtml } from '../html.js';
import { extractTargetUrl, logger, statusLine } from '../utils/index.js';

/**
 * Resolves a high-quality direct screenshot image URL via Microlink with Thum.io fallback
 */
async function resolveScreenshotUrl(targetUrl: string) {
  try {
    const res = await fetch(
      `https://api.microlink.io?url=${encodeURIComponent(targetUrl)}&screenshot=true&meta=false`,
    );
    if (res.ok) {
      const data = await res.json();
      if (
        data &&
        typeof data === 'object' &&
        'status' in data &&
        data.status === 'success' &&
        'data' in data &&
        data.data &&
        typeof data.data === 'object' &&
        'screenshot' in data.data &&
        data.data.screenshot &&
        typeof data.data.screenshot === 'object' &&
        'url' in data.data.screenshot &&
        typeof data.data.screenshot.url === 'string' &&
        data.data.screenshot.url
      ) {
        return data.data.screenshot.url;
      }
    }
  } catch (err) {
    logger.warn({ err, targetUrl }, 'microlink api screenshot resolution failed');
  }

  // Resilient fallback: Thum.io directly renders any public URL without API key
  return `https://image.thum.io/get/width/1280/crop/800/${targetUrl}`;
}

/**
 * WebModule captures and sends full website screenshots using Microlink with Thum.io fallback.
 * Registers /ss and /web commands.
 */
export class WebModule extends BaseModule {
  id = 'web';
  name = 'Web';
  description = 'Screenshots of public web pages';
  version = '1.0.0';

  setup() {
    this.command(
      ['ss', 'web'],
      async (ctx) => {
        const parsed = extractTargetUrl(ctx.input, ctx.replyMsg, ctx.prefix, ctx.msg?.entities);
        if (!parsed) {
          const command = escapeHtml(`${ctx.prefix}ss`);
          const username = escapeHtml(ctx.me?.username || 'deltaxapp');
          const usageMsg =
            `<b>Web screenshot</b>\n` +
            `<code>${command} &lt;url&gt;</code>\n\n` +
            `<blockquote expandable>` +
            `In groups: <code>@${username} ${command} &lt;url&gt;</code>\n` +
            `From a reply: <code>${command}</code>\n\n` +
            `Example: <code>${command} example.com</code>` +
            `</blockquote>`;

          await ctx.respond(usageMsg);
          return;
        }

        const { url: targetUrl, domain } = parsed;
        publicUrl(targetUrl);
        const screenshotUrl = await resolveScreenshotUrl(targetUrl);

        const caption =
          `<b>Web screenshot</b>\n\n` +
          `<blockquote expandable>` +
          `Domain: <code>${escapeHtml(domain)}</code>\n` +
          `URL: <a href="${escapeHtml(targetUrl)}">${escapeHtml(targetUrl)}</a>` +
          `</blockquote>`;

        const keyboard = new InlineKeyboard().url('Open page', targetUrl);

        if (ctx.guest || ctx.isGuest) {
          await ctx
            .answerGuestQuery({
              type: 'photo',
              id: `guest_web_${Date.now()}`,
              photo_url: screenshotUrl,
              thumbnail_url: screenshotUrl,
              title: `Screenshot: ${domain}`,
              caption,
              parse_mode: 'HTML',
              reply_markup: keyboard,
            })
            .catch(async () => {
              const fallbackUrl = `https://image.thum.io/get/width/1280/crop/800/${targetUrl}`;
              await ctx
                .answerGuestQuery({
                  type: 'photo',
                  id: `guest_web_fallback_${Date.now()}`,
                  photo_url: fallbackUrl,
                  thumbnail_url: fallbackUrl,
                  title: `Screenshot: ${domain}`,
                  caption,
                  parse_mode: 'HTML',
                  reply_markup: keyboard,
                })
                .catch(() => {});
            });
          return;
        }

        const chatId = ctx.chat?.id || ctx.msg?.chat?.id;
        if (!chatId) return;

        await ctx.replyWithChatAction('upload_photo').catch(() => {});

        try {
          await ctx.api.sendPhoto(chatId, screenshotUrl, {
            caption,
            parse_mode: 'HTML',
            reply_markup: keyboard,
            reply_parameters: ctx.msg?.message_id ? { message_id: ctx.msg.message_id } : undefined,
          });
        } catch (err) {
          logger.warn({ err, screenshotUrl }, 'primary sendPhoto failed, trying fallback');
          try {
            const fallbackUrl = `https://image.thum.io/get/width/1280/crop/800/${targetUrl}`;
            await ctx.api.sendPhoto(chatId, fallbackUrl, {
              caption,
              parse_mode: 'HTML',
              reply_markup: keyboard,
              reply_parameters: ctx.msg?.message_id
                ? { message_id: ctx.msg.message_id }
                : undefined,
            });
          } catch (fallbackErr) {
            logger.error(
              { err: fallbackErr, targetUrl },
              'all screenshot delivery attempts failed',
            );
            const errorMsg =
              statusLine('fail', 'Could not deliver a screenshot for') +
              ` <code>${escapeHtml(targetUrl)}</code>\n\n` +
              `Check that the page is public and try again`;

            await ctx.respond(errorMsg);
          }
        }
      },
      {
        description: 'Take a screenshot of a web page',
        usage: '<url>',
      },
    );

    this.command(
      ['setprefix'],
      async (ctx) => {
        const command = escapeHtml(`${ctx.prefix}setprefix`);
        const newPrefix = ctx.args[0];
        if (!newPrefix) {
          await ctx.respond(
            `<b>Command prefix</b>\n` +
              `Current prefix: <code>${escapeHtml(ctx.prefix)}</code>\n\n` +
              `To change it: <code>${command} !</code>`,
          );
          return;
        }

        if (newPrefix.length > 5 || !/^[^a-zA-Z0-9\s@]+$/.test(newPrefix)) {
          await ctx.respond(statusLine('warn', 'Use 1 to 5 punctuation characters as the prefix'));
          return;
        }

        await PrefixService.setBotPrefix(ctx.env, newPrefix);

        const prefix = escapeHtml(newPrefix);
        const username = escapeHtml(ctx.me?.username || 'deltaxapp');
        const nextCommand = escapeHtml(`${newPrefix}ss`);
        await ctx.respond(
          statusLine('ok', 'Prefix updated to') +
            ` <code>${prefix}</code>\n\n` +
            `Direct and group chats: <code>${nextCommand} &lt;url&gt;</code>\n` +
            `With a mention: <code>@${username} ${nextCommand} &lt;url&gt;</code>`,
        );
      },
      {
        description: 'Set the command prefix (bot owner only)',
        usage: '<prefix>',
        ownerOnly: true,
      },
    );
  }
}
