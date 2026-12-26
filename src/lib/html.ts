/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

import { escapeHtml } from './utils/escape_html.js';

export { escapeHtml };

/** Strips HTML tags iteratively to prevent nested tag injection. */
export function stripHtml(input: string) {
  if (!input) return '';
  let sanitized = input;
  let previous;
  do {
    previous = sanitized;
    sanitized = sanitized.replace(/<[^<>]*>/g, '');
  } while (sanitized !== previous);
  return sanitized;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&#064;': '@',
};

/**
 * Safely decodes standard HTML entities in a single linear pass to prevent double-escaping flaws.
 */
export function unescapeHtml(text: string) {
  if (!text) return '';
  return text.replace(/&(?:amp|lt|gt|quot|#39|#x27|#064);/gi, (match) => {
    return HTML_ENTITY_MAP[match.toLowerCase()] ?? match;
  });
}

export class SafeHtml {
  content;
  constructor(content: string) {
    this.content = content;
  }
  toString() {
    return this.content;
  }
}

export function rawHtml(content: string) {
  return new SafeHtml(content);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]) {
  let result = strings[0];
  for (let i = 0; i < values.length; i++) {
    const val = values[i];
    const safeStr = val instanceof SafeHtml ? val.toString() : escapeHtml(val);
    result += safeStr + strings[i + 1];
  }
  return result;
}

export function code(text: unknown) {
  return rawHtml(`<code>${escapeHtml(text)}</code>`);
}

export function pre(text: unknown, language?: string) {
  if (language) {
    return rawHtml(
      `<pre><code class="language-${escapeHtml(language)}">${escapeHtml(text)}</code></pre>`,
    );
  }
  return rawHtml(`<pre>${escapeHtml(text)}</pre>`);
}

export function bold(text: unknown) {
  return rawHtml(`<b>${escapeHtml(text)}</b>`);
}

export function italic(text: unknown) {
  return rawHtml(`<i>${escapeHtml(text)}</i>`);
}

export function underline(text: unknown) {
  return rawHtml(`<u>${escapeHtml(text)}</u>`);
}

export function strike(text: unknown) {
  return rawHtml(`<s>${escapeHtml(text)}</s>`);
}

export function spoiler(text: unknown) {
  return rawHtml(`<span class="tg-spoiler">${escapeHtml(text)}</span>`);
}

export function blockquote(text: unknown, expandable = false) {
  if (expandable) {
    return rawHtml(`<blockquote expandable>${escapeHtml(text)}</blockquote>`);
  }
  return rawHtml(`<blockquote>${escapeHtml(text)}</blockquote>`);
}

export function link(text: unknown, url: string) {
  return rawHtml(`<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`);
}
