import { api, cache } from 'sdk';
import { fetch } from '../core/http.js';
/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

import { InlineKeyboard } from '../core/telegram.js';
import { BaseModule } from '../core/index.js';
import { escapeHtml } from '../html.js';
import { getChatId, isGuestMode, logger, statusLine } from '../utils/index.js';

const BING_BASE_URL = 'https://www.bing.com';
const BING_API_URL = 'https://www.bing.com/HPImageArchive.aspx?format=js';

const BING_RESOLUTIONS: Record<string, string> = {
  1080: '1920x1080.jpg',
  1366: '1366x768.jpg',
  1920: '1920x1080.jpg',
  3840: 'UHD.jpg',
  UHD: 'UHD.jpg',
  uhd: 'UHD.jpg',
  '4k': 'UHD.jpg',
  '4K': 'UHD.jpg',
  '1920x1200': '1920x1200.jpg',
  '1920x1080': '1920x1080.jpg',
  '1366x768': '1366x768.jpg',
  '1280x768': '1280x768.jpg',
  '1024x768': '1024x768.jpg',
  '800x600': '800x600.jpg',
  '800x480': '800x480.jpg',
  '1080x1920': '1080x1920.jpg',
  '768x1280': '768x1280.jpg',
  '720x1280': '720x1280.jpg',
  '640x480': '640x480.jpg',
  '480x800': '480x800.jpg',
  '400x240': '400x240.jpg',
  '320x240': '320x240.jpg',
  '240x320': '240x320.jpg',
};

const BING_MARKETS = [
  'zh-CN',
  'en-US',
  'ja-JP',
  'en-AU',
  'en-GB',
  'de-DE',
  'en-NZ',
  'en-CA',
  'en-IN',
  'fr-FR',
  'fr-CA',
  'it-IT',
  'es-ES',
  'pt-BR',
  'en-ROW',
];

/**
 * Friendly market aliases mapping country codes/names to Bing markets.
 */
const MARKET_ALIASES: Record<string, string> = {
  us: 'en-US',
  usa: 'en-US',
  cn: 'zh-CN',
  zh: 'zh-CN',
  china: 'zh-CN',
  jp: 'ja-JP',
  ja: 'ja-JP',
  japan: 'ja-JP',
  uk: 'en-GB',
  gb: 'en-GB',
  de: 'de-DE',
  germany: 'de-DE',
  fr: 'fr-FR',
  france: 'fr-FR',
  ca: 'en-CA',
  canada: 'en-CA',
  au: 'en-AU',
  australia: 'en-AU',
  in: 'en-IN',
  india: 'en-IN',
  it: 'it-IT',
  italy: 'it-IT',
  es: 'es-ES',
  spain: 'es-ES',
  br: 'pt-BR',
  brazil: 'pt-BR',
  nz: 'en-NZ',
  newzealand: 'en-NZ',
  row: 'en-ROW',
  global: 'en-ROW',
  world: 'en-ROW',
};

function resolveMarketAlias(val: string) {
  const lower = val.toLowerCase();
  if (Object.hasOwn(MARKET_ALIASES, lower)) return MARKET_ALIASES[lower];
  return BING_MARKETS.find((m) => m.toLowerCase() === lower);
}

function getRandomIndex() {
  return Math.floor(Math.random() * 8);
}

function resolveResolutionSuffix(resolution = '1920') {
  const trimmed = resolution.trim();
  const found = Object.hasOwn(BING_RESOLUTIONS, trimmed) ? BING_RESOLUTIONS[trimmed] : undefined;
  if (found) return found;
  return '1920x1080.jpg';
}

interface WallpaperOptions {
  index?: number | 'random';
  mkt?: string;
  resolution?: string;
}
function parseImage(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const urlbase = 'urlbase' in value && typeof value.urlbase === 'string' ? value.urlbase : '';
  const url = 'url' in value && typeof value.url === 'string' ? value.url : '';
  if (!/^\/(?!\/)/.test(urlbase || url)) return null;
  return {
    urlbase,
    url,
    startdate: 'startdate' in value && typeof value.startdate === 'string' ? value.startdate : '',
    title: 'title' in value && typeof value.title === 'string' ? value.title : '',
    copyright: 'copyright' in value && typeof value.copyright === 'string' ? value.copyright : '',
    copyrightlink:
      'copyrightlink' in value &&
      typeof value.copyrightlink === 'string' &&
      /^https?:\/\//i.test(value.copyrightlink)
        ? value.copyrightlink
        : '',
  };
}
async function loadImage(market: string, index: number) {
  const key = `bing:v1:${market}:${index}`;
  const cached = parseImage(await cache.get(key).catch(() => null));
  if (cached) return cached;
  const apiUrl = `${BING_API_URL}&idx=${index}&n=1&mkt=${encodeURIComponent(market)}`;
  const res = await fetch(apiUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      Referer: BING_BASE_URL,
    },
  });

  if (!res.ok) {
    throw new Error(`Bing API returned HTTP ${res.status}`);
  }

  const data = await res.json();

  const image = parseImage(
    data && typeof data === 'object' && 'images' in data && Array.isArray(data.images)
      ? data.images[0]
      : null,
  );
  if (!image) {
    throw new Error('No wallpaper images found in Bing response');
  }

  await cache.set(key, image, { ttl: 300 }).catch(() => {});
  return image;
}
async function fetchBingWallpaper(options: WallpaperOptions) {
  const market = options.mkt ?? 'en-US';
  const targetIndex = options.index === 'random' ? getRandomIndex() : (options.index ?? 0);
  const suffix = resolveResolutionSuffix(options.resolution ?? 'UHD');
  const image = await loadImage(market, targetIndex);
  const base = image.urlbase ? `${BING_BASE_URL}${image.urlbase}` : null;
  const finalUrl = base ? `${base}_${suffix}` : image.url ? `${BING_BASE_URL}${image.url}` : '';
  const uhdUrl = base ? `${base}_UHD.jpg` : finalUrl;

  return {
    start_date: image.startdate || '',

    url: finalUrl,
    uhd_url: uhdUrl,
    copyright: image.copyright || '',
    copyright_link: image.copyrightlink || 'https://www.bing.com',
    title: image.title || 'Bing daily wallpaper',
    market,
    index: targetIndex,
  };
}

/**
 * Parses user arguments for resolution, market, and archive index.
 */
function parseWallpaperArgs(args: string[]) {
  const result: WallpaperOptions = {};

  for (const arg of args) {
    const raw = arg.trim();
    const lower = raw.toLowerCase();

    if (lower.startsWith('@')) {
      continue;
    }

    if (lower === 'random') {
      result.index = 'random';
      continue;
    }

    if (
      lower === 'uhd' ||
      lower === '4k' ||
      lower === '1920' ||
      lower === '1366' ||
      Object.hasOwn(BING_RESOLUTIONS, raw) ||
      Object.hasOwn(BING_RESOLUTIONS, lower)
    ) {
      result.resolution = lower;
      continue;
    }

    if (/^[0-7]$/.test(raw)) {
      result.index = parseInt(raw, 10);
      continue;
    }

    if (lower.startsWith('mkt:') || lower.startsWith('market:')) {
      const val = lower.replace(/^mkt:|^market:/, '');
      const resolved = resolveMarketAlias(val);
      if (resolved) {
        result.mkt = resolved;
        continue;
      }
    }

    const resolvedMkt = resolveMarketAlias(raw);
    if (resolvedMkt) {
      result.mkt = resolvedMkt;
      continue;
    }
  }

  return result;
}

function wallpaperView(
  data: Awaited<ReturnType<typeof fetchBingWallpaper>>,
  resolution = 'UHD',
  browse = false,
) {
  const formattedDate = data.start_date
    ? `${data.start_date.slice(0, 4)}-${data.start_date.slice(4, 6)}-${data.start_date.slice(6, 8)}`
    : '';

  const caption =
    `<b>${escapeHtml(data.title)}</b>\n\n` +
    `<blockquote expandable>` +
    (data.copyright ? `Credit: ${escapeHtml(data.copyright)}\n` : '') +
    (formattedDate ? `Date: <code>${escapeHtml(formattedDate)}</code>\n` : '') +
    `Region: <code>${escapeHtml(data.market)}</code>` +
    `</blockquote>`;

  const downloadUrl = data.uhd_url || data.url;
  const downloadLabel = 'Download wallpaper';
  const keyboard = new InlineKeyboard()
    .url(downloadLabel, downloadUrl)
    .row()
    .url('Bing story', data.copyright_link);

  if (browse) {
    const button = (label: string, index: number) =>
      keyboard.text(label, `wall:${data.market}:${resolution}:${index}`);
    keyboard.row();
    if (data.index < 7) button('‹ Older', data.index + 1);
    if (data.index > 0) button('Newer ›', data.index - 1);
  }
  return { caption, keyboard, downloadUrl, downloadLabel };
}
/**
 * WallpaperModule delivers daily Bing wallpapers with high-resolution 4K/UHD support.
 * Registers /bing and /wallpaper commands.
 */
export class WallpaperModule extends BaseModule {
  id = 'wallpaper';
  name = 'Wallpaper';
  description = 'Daily Bing wallpapers up to 4K';
  version = '1.0.0';

  setup() {
    this.callbackQuery(/^wall:[a-zA-Z-]+:[a-zA-Z0-9]+:[0-7]$/, async (ctx) => {
      const message = ctx.callbackQuery?.message;
      if (
        !message ||
        message.chat.type !== 'private' ||
        !message.message_id ||
        !ctx.callbackQuery?.data
      )
        return;
      const [, mkt, resolution, day] = ctx.callbackQuery.data.split(':');
      if (!BING_MARKETS.includes(mkt) || !Object.hasOwn(BING_RESOLUTIONS, resolution)) return;
      try {
        const data = await fetchBingWallpaper({ mkt, resolution, index: Number(day) });
        const { caption, keyboard } = wallpaperView(data, resolution, true);
        await api.editMessageMedia({
          chat_id: message.chat.id,
          message_id: message.message_id,
          media: { type: 'photo', media: data.url, caption, parse_mode: 'HTML' },
          reply_markup: keyboard.toJSON(),
        });
      } catch (error) {
        if (!String(error).includes('message is not modified'))
          await ctx.respond('Could not change the wallpaper. Please try again.');
      }
    });
    this.command(
      ['wallpaper', 'bing'],
      async (ctx) => {
        const chatId = getChatId(ctx);
        const replyMessageId = ctx.msg?.message_id;
        const guestMode = ctx.isGuest || isGuestMode(ctx);

        if (chatId && !guestMode) {
          await ctx.replyWithChatAction('upload_photo').catch(() => {});
        }

        const options = parseWallpaperArgs(ctx.args);

        let data;
        try {
          data = await fetchBingWallpaper({
            resolution: options.resolution || 'UHD',
            mkt: options.mkt,
            index: options.index,
          });
        } catch (err) {
          logger.error({ err }, 'failed to fetch bing wallpaper');
          await ctx.respond(
            `${statusLine('fail', 'Could not load the Bing wallpaper')}\n\nTry again later`,
          );
          return;
        }

        const { caption, keyboard, downloadUrl, downloadLabel } = wallpaperView(
          data,
          options.resolution,
          ctx.chat?.type === 'private' && !guestMode,
        );
        if (guestMode) {
          await ctx
            .answerGuestQuery({
              type: 'photo',
              id: `guest_wp_${Date.now()}`,
              photo_url: data.url,
              thumbnail_url: data.url,
              title: data.title,
              caption,
              parse_mode: 'HTML',
              reply_markup: keyboard,
            })
            .catch(async () => {
              const richHtml =
                `<figure><img src="${escapeHtml(data.url)}" /></figure>\n\n` +
                caption +
                `\n\n<tg-button-row align="center">\n  <tg-button type="url" style="primary" url="${escapeHtml(downloadUrl)}">${downloadLabel}</tg-button>\n</tg-button-row>`;

              await ctx
                .answerGuestQuery({
                  type: 'article',
                  id: `guest_wp_art_${Date.now()}`,
                  title: data.title,
                  thumbnail_url: data.url,
                  input_message_content: {
                    rich_message: {
                      html: richHtml,
                    },
                  },
                })
                .catch(() => {});
            });
          return;
        }

        if (!chatId) return;

        try {
          await ctx.api.sendPhoto(chatId, data.url, {
            caption,
            parse_mode: 'HTML',
            reply_markup: keyboard,
            reply_parameters: replyMessageId ? { message_id: replyMessageId } : undefined,
          });
        } catch (sendErr) {
          logger.warn({ err: sendErr }, 'failed to send photo directly, falling back to text');
          const fallbackText =
            `${statusLine('warn', 'Could not send the wallpaper as a photo')}\n\n` +
            `${caption}\n\n` +
            `<a href="${escapeHtml(downloadUrl)}">${downloadLabel}</a>\n` +
            `<a href="${escapeHtml(data.copyright_link)}">Bing story</a>`;

          await ctx.respond(fallbackText, { reply_markup: wallpaperView(data).keyboard });
        }
      },
      {
        description: 'Fetch the daily Bing wallpaper',
        usage: '[random|0-7] [us|jp|cn|uk|de|fr...] [4k|uhd|1080]',
      },
    );
  }
}
