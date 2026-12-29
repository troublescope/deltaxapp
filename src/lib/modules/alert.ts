import type { User } from '@grammyjs/types';
import { api, kv } from 'sdk';
import { BaseModule } from '../core/index.js';
import { isRecord } from '../core/json.js';
import { telegram } from '../core/telegram.js';
import { code, html } from '../html.js';
import type { BotContext, Incoming } from '../router.js';
import { logger } from '../utils/logger.js';
import { getUserMention } from '../utils/telegram.js';

const fields = ['first_name', 'last_name', 'username'] as const;
type Profile = Record<(typeof fields)[number], string>;
type Change = { before: Profile; after: Profile; at: number };
type Member = { current: Profile; history: Change[]; observedAt?: number };
const historyLimit = 10;
const settingKey = (chatId: number) => `settings:namedetector:${chatId}`;
const legacyMemberKey = (chatId: number, id: number) => `namedetector:${chatId}:${id}`;

const memberKey = (id: number) => 'alert:member:' + id;

function isGroup(chat: Incoming['chat']): chat is NonNullable<Incoming['chat']> {
  return chat?.type === 'group' || chat?.type === 'supergroup';
}

function isProfile(value: unknown): value is Profile {
  return isRecord(value) && fields.every((field) => typeof value[field] === 'string');
}

function isMember(value: unknown): value is Member {
  return (
    isRecord(value) &&
    isProfile(value.current) &&
    Array.isArray(value.history) &&
    value.history.every(
      (change: unknown) =>
        isRecord(change) &&
        isProfile(change.before) &&
        isProfile(change.after) &&
        typeof change.at === 'number',
    )
  );
}

export function changedFields(before: Partial<Profile> | null, after: Partial<Profile>) {
  if (!before) return [];
  return fields.filter((field) => (before[field] ?? '') !== (after[field] ?? ''));
}

function describe({ before, after }: Change) {
  const labels = { first_name: 'First name', last_name: 'Last name', username: 'Username' };
  return changedFields(before, after)
    .map((field) => {
      const display = (value: string) =>
        value ? code((field === 'username' ? '@' : '') + value) : 'none';
      return html`${labels[field]}: ${display(before[field])} → ${display(after[field])}`;
    })
    .join('\n');
}

function heading(id: number, profile: Profile) {
  return getUserMention({ id, ...profile });
}

// Imports old group records without replacing a newer global observation.
export async function mergeLegacyHistory(id: number, legacy: unknown) {
  if (!isMember(legacy)) return false;
  const key = memberKey(id);
  let stored = await kv.get(key, { consistent: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    if (stored !== null && !isMember(stored)) throw new Error('Invalid member record');
    const unique = new Map<string, Change>();
    for (const change of [...(stored?.history ?? []), ...legacy.history]) {
      const fingerprint = JSON.stringify([
        change.at,
        ...fields.map((field) => change.before[field]),
        ...fields.map((field) => change.after[field]),
      ]);
      unique.set(fingerprint, change);
    }
    const history = [...unique.values()].sort((a, b) => b.at - a.at).slice(0, historyLimit);
    const legacyAt = legacy.history.reduce((at, change) => Math.max(at, change.at), 0);
    const storedAt = stored?.observedAt ?? stored?.history[0]?.at ?? 0;
    const current = stored && storedAt >= legacyAt ? stored.current : legacy.current;
    const next = { current, history, observedAt: Math.max(storedAt, legacyAt) };
    if (stored && JSON.stringify(stored) === JSON.stringify(next)) return true;
    const result = await kv.compareAndSwap(key, stored, next);
    if (result.ok) return true;
    stored = result.value;
  }
  throw new Error('Concurrent history migration');
}

async function observe(
  chatId: number,
  id: number,
  current: Profile,
  threadId?: number,
  notify = true,
) {
  const key = memberKey(id);
  let stored = await kv.get(key, { consistent: true });
  if (stored === null) {
    const legacy = await kv.get(legacyMemberKey(chatId, id), { consistent: true });
    if (await mergeLegacyHistory(id, legacy)) stored = await kv.get(key, { consistent: true });
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    if (stored !== null && !isMember(stored)) throw new Error('Invalid member record');
    if (stored && !changedFields(stored.current, current).length) return;
    const change = stored ? { before: stored.current, after: current, at: Date.now() } : null;
    const history = change ? [change, ...stored!.history].slice(0, historyLimit) : [];
    // Persist history independently of alert settings and Telegram delivery.
    const result = await kv.compareAndSwap(key, stored, {
      current,
      history,
      observedAt: Date.now(),
    });
    if (!result.ok) {
      stored = result.value;
      continue;
    }
    if (!change || !notify) return;
    // Preserve existing group preferences; a string means name alerts are enabled.
    if (typeof (await kv.get(settingKey(chatId), { consistent: true })) !== 'string') return;
    await telegram.sendMessage(chatId, heading(id, current) + '\n' + describe(change), {
      parse_mode: 'HTML',
      ...(threadId ? { message_thread_id: threadId } : {}),
    });
    return;
  }
  throw new Error('Concurrent name updates');
}

export async function observeMembers(
  chat: Incoming['chat'],
  users: Partial<User>[],
  threadId?: number,
) {
  if (!chat || !['group', 'supergroup', 'private'].includes(chat.type)) return;
  const members = new Map<number, Profile>();
  for (const { id, is_bot, first_name, last_name, username } of users) {
    if (!id || is_bot || !first_name) continue;
    members.set(id, { first_name, last_name: last_name ?? '', username: username ?? '' });
  }
  if (!members.size) return;
  for (const [id, profile] of members) {
    await observe(chat.id, id, profile, threadId, isGroup(chat)).catch((err) => {
      logger.warn({ err }, 'Could not process member name');
    });
  }
}

export function observeMessage(message: Incoming) {
  const users = message.from && !message.sender_chat ? [message.from] : [];
  return observeMembers(
    message.chat,
    [...users, ...(message.new_chat_members ?? [])],
    message.message_thread_id,
  );
}

async function configure(ctx: BotContext) {
  if (!isGroup(ctx.chat)) {
    await ctx.respond('Use this command in a group.');
    return;
  }
  const user = ctx.msg?.from;
  if (!user?.id || user.is_bot || ctx.msg?.sender_chat) return;
  const { status } = await api.getChatMember({ chat_id: ctx.chat.id, user_id: user.id });
  if (status !== 'administrator' && status !== 'creator') {
    await ctx.respond('Only group admins can change this setting.');
    return;
  }
  const mode = ctx.input.toLowerCase().replace(/^names\s+/, '');
  if (mode !== 'on' && mode !== 'off') {
    await ctx.respond(html`Use ${code(ctx.prefix + 'alert names on|off')}.`);
    return;
  }
  // This setting controls notifications only; observation always records history.
  const key = settingKey(ctx.chat.id);
  const current = await kv.get(key, { consistent: true });
  const enabled = mode === 'on';
  if (enabled !== (typeof current === 'string')) {
    const next = enabled ? 'enabled' : false;
    const result = await kv.compareAndSwap(key, current, next);
    if (!result.ok && enabled !== (typeof result.value === 'string')) {
      await ctx.respond('Another admin changed the setting. Please try again.');
      return;
    }
  }
  await ctx.respond('Name alerts are ' + mode + '. History is always recorded.');
}

function historyTarget({ input, replyMsg }: BotContext) {
  if (input) return /^[1-9]\d*$/.test(input) ? Number(input) : undefined;
  if (!replyMsg?.sender_chat && !replyMsg?.from?.is_bot && replyMsg?.from?.id)
    return replyMsg.from.id;
}

async function history(ctx: BotContext) {
  if (!ctx.chat || !['group', 'supergroup', 'private'].includes(ctx.chat.type)) return;
  if (ctx.msg?.sender_chat) return;
  const id =
    historyTarget(ctx) ??
    (!ctx.input && !ctx.replyMsg && ctx.chat.type === 'private' ? ctx.from?.id : undefined);
  if (!id || !Number.isSafeInteger(id)) {
    await ctx.respond(html`Reply to a member or use ${code(ctx.prefix + 'history <user_id>')}.`);
    return;
  }
  // Keep reply-based lookups attached to the selected member's message.
  const replyId = !ctx.input ? ctx.replyMsg?.message_id : undefined;
  const respond = (text: string) =>
    ctx.respond(
      text,
      replyId
        ? {
            reply_parameters: { message_id: replyId, allow_sending_without_reply: true },
          }
        : {},
    );
  // Reply metadata can contain an old profile. Fetch the current user instead.
  try {
    const member = await api.getChatMember({ chat_id: ctx.chat.id, user_id: id });
    if (member.user) await observeMembers(ctx.chat, [member.user], ctx.msg?.message_thread_id);
  } catch (err) {
    // Keep saved history available when Telegram cannot return the member.
    logger.warn({ err }, 'Could not refresh member profile for history');
  }
  const member = await kv.get(memberKey(id), { consistent: true });
  if (!isMember(member) || !member.history.length) {
    await respond(
      '<b>Name history</b>' +
        (isMember(member) ? ' · ' + heading(id, member.current) : '') +
        '\n\n' +
        'No name changes recorded for this member.\n' +
        'The first observed profile is the baseline. Only later observed changes can be recorded.',
    );
    return;
  }
  let text = '<b>Name history</b> · ' + heading(id, member.current);
  for (const change of member.history) {
    const date = new Date(change.at).toISOString().slice(0, 10);
    const entry = `\n\n${date}\n${describe(change)}`;
    if (text.length + entry.length > 4096) break;
    text += entry;
  }
  await respond(text);
}

export class AlertModule extends BaseModule {
  id = 'alert';
  name = 'Alert';
  description = 'Group alerts with optional name notifications and always-on global name history.';

  setup() {
    this.command('alert', configure, {
      description: 'Turn name notifications on or off as a group admin; history stays on',
      usage: 'names on|off',
    });
    this.command('namedetector', configure, {
      description: 'Turn alerts on or off as a group admin',
      usage: 'on|off',
    });
    this.command('history', history, {
      description: 'Show up to 10 global changes by reply or user ID',
      usage: '[user_id]',
    });
  }
}
