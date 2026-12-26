/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

import type { BotContext } from '../router.js';
import type { User, Message } from '@grammyjs/types';
import { escapeHtml } from '../html.js';

export function getUserMention(user?: Partial<User>) {
  if (!user) return 'there';
  if (user.first_name && user.id) {
    return `<a href="tg://user?id=${user.id}">${escapeHtml(user.first_name)}</a>`;
  }
  if (user.username) {
    return `@${escapeHtml(user.username)}`;
  }
  if (user.first_name) {
    return escapeHtml(user.first_name);
  }
  if (user.id) {
    return `<a href="tg://user?id=${user.id}">User</a>`;
  }
  return 'there';
}

export function getCallerUser(ctx: BotContext) {
  return ctx?.msg?.guest_bot_caller_user || ctx?.from;
}

export function getChatId(ctx: BotContext) {
  return ctx?.chat?.id || ctx?.msg?.chat?.id || ctx?.msg?.guest_bot_caller_chat?.id;
}

export function isGuestMode(ctx: BotContext) {
  return Boolean(
    ctx?.msg?.guest_bot_caller_user || ctx?.msg?.guest_query_id || ctx?.update?.guest_message,
  );
}

export function extractMessageUrls(msg?: Message) {
  if (!msg) return { text: '', entityUrls: [] };

  const text = msg.text || msg.caption || '';
  const entityUrls = [];

  const allEntities = [...(msg.entities || []), ...(msg.caption_entities || [])];
  for (const ent of allEntities) {
    if (ent.type === 'text_link' && ent.url) {
      entityUrls.push(ent.url);
    } else if (
      ent.type === 'url' &&
      typeof ent.offset === 'number' &&
      typeof ent.length === 'number'
    ) {
      const urlText = text.substring(ent.offset, ent.offset + ent.length);
      if (urlText) entityUrls.push(urlText);
    }
  }

  return { text, entityUrls };
}

export function statusLine(status: string, message: string) {
  return `<code>${status}</code> ${escapeHtml(message)}`;
}

export const HTML_TAGS = [
  '<blockquote',
  '<b>',
  '<code>',
  '<pre',
  '<i>',
  '<spoiler',
  '<u>',
  '<s>',
  '<a ',
];

export function hasHtmlTags(text: string) {
  if (!text) return false;
  const lower = text.toLowerCase();
  return HTML_TAGS.some((tag) => lower.includes(tag));
}
