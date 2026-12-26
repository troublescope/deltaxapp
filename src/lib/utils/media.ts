/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

import { escapeHtml } from '../html.js';

/** Splits an array into chunks of a given maximum size (Telegram albums limit: 10). */
export interface MediaItem {
  type: 'photo' | 'video';
  url: string;
  thumbnailUrl?: string;
  width?: number;
  height?: number;
}
export function chunkMediaItems<T>(items: T[], size = 10) {
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError('Invalid album size');
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/** Telegram sendMediaGroup only displays caption when set on the first item. */
export function createTelegramAlbum(items: MediaItem[], caption: string, includeCaption = true) {
  return items.map((item, idx) => {
    const isFirst = includeCaption && idx === 0;
    if (item.type === 'video') {
      const videoMedia = {
        type: 'video' as const,
        media: item.url,
        caption: isFirst ? caption : undefined,
        parse_mode: isFirst && caption ? ('HTML' as const) : undefined,
      };
      return videoMedia;
    }

    const photoMedia = {
      type: 'photo' as const,
      media: item.url,
      caption: isFirst ? caption : undefined,
      parse_mode: isFirst && caption ? ('HTML' as const) : undefined,
    };
    return photoMedia;
  });
}

/**
 * Generates rich media HTML tags:
 * Single item -> `<figure><img ...></figure>` or `<figure><video ...></figure>`
 * Multi item  -> `<tg-slideshow>...</tg-slideshow>`
 */
export function buildGuestMediaContainer(items: MediaItem[]) {
  if (items.length === 0) return '';

  if (items.length === 1) {
    const item = items[0];
    const mediaTag =
      item.type === 'video'
        ? `<video src="${escapeHtml(item.url)}"></video>`
        : `<img src="${escapeHtml(item.url)}" />`;

    return `<figure>${mediaTag}</figure>`;
  }

  const mediaTags = items.map((item) =>
    item.type === 'video'
      ? `<video src="${escapeHtml(item.url)}"></video>`
      : `<img src="${escapeHtml(item.url)}" />`,
  );

  return `<tg-slideshow>\n${mediaTags.join('\n')}\n</tg-slideshow>`;
}

/** Truncates text to conform to Telegram's 1024-character caption limit. */
export function truncateCaption(caption: string, maxLen = 1024, overhead = 0) {
  if (!caption) return '';
  const available = Math.max(0, maxLen - overhead);
  if (caption.length <= available) return caption;
  if (available < 4) return '.'.repeat(available);
  return (
    caption
      .slice(0, available - 3)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd() + '...'
  );
}
