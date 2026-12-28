import type { User } from '@grammyjs/types';
import { api, kv } from 'sdk';
import { BaseModule } from '../core/index.js';
import { isRecord } from '../core/json.js';
import { telegram } from '../core/telegram.js';
import { code, html } from '../html.js';
import type { BotContext, Incoming } from '../router.js';
import { logger } from '../utils/logger.js';
import { randomAlphaNumeric } from '../utils/misc.js';
import { getUserMention } from '../utils/telegram.js';

const fields = ['first_name', 'last_name', 'username'] as const;
type Profile = Record<(typeof fields)[number], string>;
type Change = { before: Profile; after: Profile; at: number };
type Member = { session: string; current: Profile; history: Change[]; pendingUntil?: number };
const historyLimit = 10;
const settingKey = (chatId: number) => `settings:namedetector:${chatId}`;
const memberKey = (chatId: number, id: number) => `namedetector:${chatId}:${id}`;

function isGroup(chat: Incoming['chat']): chat is NonNullable<Incoming['chat']> {
  return chat?.type === 'group' || chat?.type === 'supergroup';
}

function isProfile(value: unknown): value is Profile {
  return isRecord(value) && fields.every((field) => typeof value[field] === 'string');
}

function isMember(value: unknown): value is Member {
  return (
    isRecord(value) &&
    typeof value.session === 'string' &&
    isProfile(value.current) &&
    (value.pendingUntil === undefined || typeof value.pendingUntil === 'number') &&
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
      return html`${labels[field]} ${display(before[field])} → ${display(after[field])}`;
    })
    .join('\n');
}

function heading(id: number, profile: Profile) {
  return `${getUserMention({ id, ...profile })} · ${code(id)}`;
}

async function observe(
  chatId: number,
  id: number,
  current: Profile,
  session: string,
  threadId?: number,
) {
  const key = memberKey(chatId, id);
  let stored = await kv.get(key);
  for (let attempt = 0; attempt < 5; attempt++) {
    if (stored !== null && !isMember(stored)) throw new Error('Invalid member record');
    const now = Date.now();
    if (stored?.pendingUntil && stored.pendingUntil > now) return;
    if (stored?.session === session && !changedFields(stored.current, current).length) return;
    // Ordinary KV reads can lag. Confirm tracking is still enabled before any write.
    if ((await kv.get(settingKey(chatId), { consistent: true })) !== session) return;
    if (stored?.session !== session) {
      const result = await kv.compareAndSwap(key, stored, {
        session,
        current,
        history: stored?.history ?? [],
      });
      if (result.ok) return;
      stored = result.value;
      continue;
    }

    // Reserve delivery without advancing the profile. The lease expires if the isolate stops.
    const claim = { ...stored, pendingUntil: now + 60_000 };
    const result = await kv.compareAndSwap(key, stored, claim);
    if (!result.ok) {
      stored = result.value;
      continue;
    }
    const change = { before: stored.current, after: current, at: now };
    try {
      await telegram.sendMessage(chatId, `${heading(id, current)}\n${describe(change)}`, {
        parse_mode: 'HTML',
        ...(threadId ? { message_thread_id: threadId } : {}),
      });
    } catch (error) {
      await kv.compareAndSwap(key, claim, stored);
      throw error;
    }
    const history = [change, ...stored.history].slice(0, historyLimit);
    if (!(await kv.compareAndSwap(key, claim, { session, current, history })).ok)
      throw new Error('Name notification lease expired');
    return;
  }
  throw new Error('Concurrent name updates');
}

export async function observeMembers(
  chat: Incoming['chat'],
  users: Partial<User>[],
  threadId?: number,
) {
  if (!isGroup(chat)) return;
  const members = new Map<number, Profile>();
  for (const { id, is_bot, first_name, last_name, username } of users) {
    if (!id || is_bot || !first_name) continue;
    members.set(id, { first_name, last_name: last_name ?? '', username: username ?? '' });
  }
  if (!members.size) return;
  const session = await kv.get(settingKey(chat.id)).catch((err) => {
    logger.warn({ err }, 'Could not read name detector setting');
  });
  if (typeof session !== 'string') return;
  for (const [id, profile] of members) {
    await observe(chat.id, id, profile, session, threadId).catch((err) => {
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
  const mode = ctx.input.toLowerCase();
  if (mode !== 'on' && mode !== 'off') {
    await ctx.respond(html`Use ${code(ctx.prefix + 'namedetector on|off')}.`);
    return;
  }
  // A fresh session silently establishes new baselines after a period with tracking off.
  const key = settingKey(ctx.chat.id);
  const current = await kv.get(key, { consistent: true });
  const enabled = mode === 'on';
  if (enabled !== (typeof current === 'string')) {
    const next = enabled ? randomAlphaNumeric(16) : false;
    const result = await kv.compareAndSwap(key, current, next);
    if (!result.ok && enabled !== (typeof result.value === 'string')) {
      await ctx.respond('Another admin changed the setting. Please try again.');
      return;
    }
  }
  await ctx.respond(`Name detection is ${mode}.`);
}

function historyTarget({ input, replyMsg }: BotContext) {
  if (input) return /^[1-9]\d*$/.test(input) ? Number(input) : undefined;
  if (!replyMsg?.sender_chat && !replyMsg?.from?.is_bot) return replyMsg?.from?.id;
}

async function history(ctx: BotContext) {
  if (!isGroup(ctx.chat)) {
    await ctx.respond('Use this command in a group.');
    return;
  }
  if (ctx.msg?.sender_chat) return;
  const id = historyTarget(ctx);
  if (!id || !Number.isSafeInteger(id)) {
    await ctx.respond(html`Reply to a member or use ${code(ctx.prefix + 'history <user_id>')}.`);
    return;
  }
  const member = await kv.get(memberKey(ctx.chat.id, id), { consistent: true });
  if (!isMember(member) || !member.history.length) {
    await ctx.respond('No name changes recorded for this member in this group.');
    return;
  }
  let text = heading(id, member.current);
  for (const change of member.history) {
    const date = new Date(change.at).toISOString().slice(0, 10);
    const entry = `\n\n${date}\n${describe(change)}`;
    if (text.length + entry.length > 4096) break;
    text += entry;
  }
  await ctx.respond(text);
}

export class NameDetectorModule extends BaseModule {
  id = 'namedetector';
  name = 'Name detector';
  description = 'Group alerts for name and username changes. Off by default.';

  setup() {
    this.command('namedetector', configure, {
      description: 'Turn alerts on or off as a group admin',
      usage: 'on|off',
    });
    this.command('history', history, {
      description: 'Show up to 10 changes in this group by reply or user ID',
      usage: '[user_id]',
    });
  }
}
