import { api, cache, tasks } from 'sdk';
import { AUTO_MODULES, DUMP_ENABLED } from './modules/index.js';
import { PrefixService } from './core/index.js';
import { telegram, markup } from './core/telegram.js';
import { environment, documents } from './core/environment.js';
import { escapeHtml } from './html.js';
import { statusLine } from './utils/telegram.js';
import { findSupportedUrl } from './utils/extractors/index.js';
import { startText } from './modules/start.js';

export function registry() {
  return AUTO_MODULES.map((Module) => {
    const module = new Module();
    module.setup();
    return module;
  });
}

async function botInfo() {
  const hit = await cache.get('bot:info');
  if (hit) return hit;
  const me = await api.getMe();
  await cache.set('bot:info', me, { ttl: 3600 });
  return me;
}

export function parseCommand(text, prefix, username) {
  let target = text.trim();
  const leading = target.match(/^@([a-z0-9_]+)(?:\s+|$)/i);
  if (leading) {
    if (leading[1].toLowerCase() !== username?.toLowerCase()) return { ignored: true };
    target = target.slice(leading[0].length).trim();
  }
  if (!target.startsWith(prefix)) return { text: target, mentioned: Boolean(leading) };
  const match = target
    .slice(prefix.length)
    .match(/^([a-z][a-z0-9_]*)(?:@([a-z0-9_]+))?(?:\s+([\s\S]*)|$)/i);
  if (!match) return { text: target, mentioned: Boolean(leading) };
  if (match[2] && match[2].toLowerCase() !== username?.toLowerCase()) return { ignored: true };
  return {
    command: match[1].toLowerCase(),
    input: (match[3] || '').trim(),
    mentioned: Boolean(leading || match[2]),
  };
}

async function context(kind, payload, platformContext = {}) {
  const modules = registry();
  const [me, env, prefix] = await Promise.all([
    botInfo(),
    environment(),
    PrefixService.getBotPrefix(),
  ]);
  const callback = kind === 'callback_query' ? payload : undefined;
  const inline = kind === 'inline_query' ? payload : undefined;
  const guest = kind === 'guest_message';
  const message =
    callback?.message ||
    (inline ? { text: inline.query, from: inline.from } : callback ? undefined : payload);
  const from = callback?.from || inline?.from || message?.guest_bot_caller_user || message?.from;
  const chat = guest || inline ? undefined : message?.chat;
  const pending = [];
  let answered = false;
  const ctx = {
    update: platformContext.update || { [kind]: payload },
    msg: message,
    message,
    chat,
    chatId: chat?.id,
    from,
    me,
    env,
    prefix,
    callbackQuery: callback,
    isGuest: Boolean(guest || inline || callback?.inline_message_id),
    isInline: Boolean(inline),
    isOwner: Boolean(env.OWNER_ID && from?.id === env.OWNER_ID && !message?.sender_chat),
    api: telegram,
    db: documents,
    input: '',
    args: [],
    replyMsg: message?.reply_to_message,
    modules: modules.map((module) => {
      const commands = module.commands.filter(
        (command) => !command.ownerOnly || (env.OWNER_ID && from?.id === env.OWNER_ID),
      );
      return {
        id: module.id,
        name: module.name,
        description: module.description,
        version: module.version,
        commands: commands.map((command) => command.command),
        commandDetails: commands.map(({ command, description, usage }) => ({
          command,
          description,
          usage,
        })),
      };
    }),
    waitUntil(promise) {
      pending.push(promise);
    },
    async flush() {
      await Promise.all(pending);
    },
    async replyWithChatAction(action) {
      if (chat?.id) await telegram.sendChatAction(chat.id, action);
    },
    async answerGuestQuery(result) {
      if (answered) return;
      if (result.reply_markup) result = { ...result, reply_markup: markup(result.reply_markup) };
      let response;
      if (inline) {
        response = await api.answerInlineQuery({
          inline_query_id: inline.id,
          results: Array.isArray(result)
            ? result.map((item) => ({
                ...item,
                ...(item.reply_markup ? { reply_markup: markup(item.reply_markup) } : {}),
              }))
            : [result],
          cache_time: 0,
          is_personal: true,
        });
      } else {
        response = await api.answerGuestQuery({ guest_query_id: message?.guest_query_id, result });
      }
      answered = true;
      return response;
    },
    async respond(text, extra = {}) {
      if (guest || inline) {
        return ctx.answerGuestQuery({
          type: 'article',
          id: `delta_${Date.now()}`,
          title: 'Delta',
          input_message_content: {
            message_text: text,
            parse_mode: 'HTML',
            ...('parse_mode' in extra ? { parse_mode: extra.parse_mode } : {}),
          },
          ...(extra.reply_markup ? { reply_markup: markup(extra.reply_markup) } : {}),
        });
      }
      return telegram.sendMessage(chat.id, text, {
        parse_mode: 'HTML',
        ...(message?.message_id
          ? {
              reply_parameters: {
                message_id: message.message_id,
                allow_sending_without_reply: true,
              },
            }
          : {}),
        ...(message?.message_thread_id ? { message_thread_id: message.message_thread_id } : {}),
        ...extra,
      });
    },
    async answerCallbackQuery(extra = {}) {
      await api.answerCallbackQuery({ callback_query_id: callback.id, ...extra });
    },
    async editMessageText(text, extra = {}) {
      const options = { parse_mode: 'HTML', ...extra };
      if (callback.inline_message_id)
        return telegram.editMessageTextInline(callback.inline_message_id, text, options);
      return telegram.editMessageText(chat.id, message.message_id, text, options);
    },
    async deleteMessage() {
      return telegram.deleteMessage(chat.id, message.message_id);
    },
  };
  return { ctx, modules };
}

export async function handleMessage(kind, message, platformContext = {}, { queued = false } = {}) {
  if (message.from?.is_bot && !message.guest_bot_caller_user) return;
  const { ctx, modules } = await context(kind, message, platformContext);
  try {
    if (message.new_chat_members?.length && ctx.env.config.greetings !== false) {
      if (message.new_chat_members.some((user) => user.id === ctx.me.id)) {
        await ctx.respond(
          `Hi, I’m Delta. Send <code>${escapeHtml(ctx.prefix)}help</code> for commands.`,
        );
      } else {
        const names = message.new_chat_members
          .filter((user) => !user.is_bot)
          .map((user) => escapeHtml(user.first_name || 'there'));
        if (names.length) await ctx.respond(`Welcome, ${names.join(', ')}.`);
      }
      return;
    }
    const text = message.text || message.caption || '';
    const parsed = parseCommand(text, ctx.prefix, ctx.me.username);
    if (parsed.ignored) return;
    if (parsed.command) {
      const command = modules
        .flatMap((module) => module.commands)
        .find((command) => command.command === parsed.command);
      if (!command) {
        if (ctx.chat?.type === 'private' || parsed.mentioned || ctx.isGuest)
          await ctx.respond(
            `Unknown command. Use <code>${escapeHtml(ctx.prefix)}help</code> for the list.`,
          );
        return;
      }
      if (command.ownerOnly && !ctx.isOwner) {
        await ctx.respond(statusLine('warn', 'Only the bot owner can change this setting'));
        return;
      }
      ctx.input = parsed.input;
      ctx.args = parsed.input.split(/\s+/).filter(Boolean);
      if (ctx.isGuest) ctx.guest = { kind: 'command', name: parsed.command, args: parsed.input };
      if (['dump', 'ota', 'payload'].includes(parsed.command) && !ctx.isGuest && !queued) {
        await tasks.enqueue('process_message', {
          kind,
          message,
          updateId: platformContext.update?.update_id,
        });
        return;
      }
      await command.handler(ctx);
      return;
    }
    // Respect the selected prefix, including in URL-containing command-like text.
    if (ctx.prefix !== '/' && new RegExp(`^(?:/|!|\\.)[a-z]`, 'i').test(parsed.text)) return;
    if (ctx.isGuest) {
      const detected = findSupportedUrl(parsed.text);
      ctx.guest = detected ? { kind: 'url', ...detected } : { kind: 'none' };
      for (const module of modules)
        for (const listener of module.listeners) {
          if (listener.filter === 'guest_message:text') await listener.handler(ctx);
        }
      if (!detected && (!DUMP_ENABLED || !/https?:\/\/\S+\.zip(?:\?\S*)?/i.test(text))) {
        const unprefixed = modules
          .flatMap((module) => module.commands)
          .find((command) => parsed.text.toLowerCase().split(/\s/)[0] === command.command);
        if (unprefixed)
          await ctx.respond(
            `Use <code>${escapeHtml(ctx.prefix + unprefixed.command)}</code>. See <code>${escapeHtml(ctx.prefix)}help</code> for examples.`,
          );
        else await ctx.respond(startText(ctx.prefix));
      }
      return;
    }
    if (ctx.chat?.type === 'private' || parsed.mentioned) {
      const detected = findSupportedUrl(parsed.text);
      if (detected) {
        const command = modules.find((module) => module.id === 'downloader').commands[0];
        ctx.input = detected.url;
        ctx.args = [detected.url];
        await command.handler(ctx);
      } else if (
        /^(hi|hello|hey|halo|hai|\/start)[!.\s]*$/i.test(parsed.text) ||
        (parsed.mentioned && !parsed.text)
      ) {
        await modules.find((module) => module.id === 'start').commands[0].handler(ctx);
      }
    }
  } catch (error) {
    console.error('Message handling failed', { kind, message: error.description || error.message });
    await ctx
      .respond(`${statusLine('fail', 'That request failed')}\nPlease try again`)
      .catch(() => {});
  } finally {
    await ctx.flush();
  }
}

export async function handleCallback(query, platformContext = {}) {
  const { ctx, modules } = await context('callback_query', query, platformContext);
  const data = query.data || '';
  try {
    if (!DUMP_ENABLED && data.startsWith('dump:')) {
      await ctx.answerCallbackQuery({ text: 'OTA extraction is disabled' });
      return;
    }
    await ctx.answerCallbackQuery().catch(() => {});
    if (/^dump:get:/.test(data)) {
      const match = data.match(/^dump:get:([a-z0-9]+):([a-z0-9_]+)$/i);
      if (match)
        await tasks.enqueue('extract_partition', {
          sessionId: match[1],
          partition: match[2],
          chatId: ctx.chat?.id ?? ctx.from.id,
          ...(ctx.chat ? { replyId: ctx.msg.message_id } : {}),
        });
      return;
    }
    for (const module of modules)
      for (const callback of module.callbacks) {
        if (
          typeof callback.trigger === 'string'
            ? callback.trigger === data
            : callback.trigger.test(data)
        ) {
          await callback.handler(ctx);
          return;
        }
      }
  } catch (error) {
    if (!String(error.description || error.message).includes('message is not modified')) {
      console.error('Callback failed', { message: error.description || error.message });
      await ctx
        .answerCallbackQuery({ text: 'That request failed. Please try again.', show_alert: true })
        .catch(() => {});
    }
  } finally {
    await ctx.flush();
  }
}

export async function extractPartition(input) {
  if (!DUMP_ENABLED) return;
  const { ctx, modules } = await context('message', {
    chat: { id: input.chatId, type: 'private' },
    from: { id: input.chatId },
  });
  const session = await documents.collection('dump_sessions').get(input.sessionId);
  if (!session) {
    await ctx.respond(`${statusLine('fail', 'This menu expired')}\nRun the dump command again`);
    return;
  }
  const partition = session.manifest.partitions.find(
    (partition) => partition.name === input.partition,
  );
  if (!partition) return;
  try {
    await modules
      .find((module) => module.id === 'dump')
      .sendExtractedPartition(ctx, session.manifest, partition, input.chatId, input.replyId);
  } catch (error) {
    console.error('Partition extraction failed', { message: error.message });
    await ctx.respond(
      `${statusLine('fail', `Could not extract ${input.partition}`)}\n<code>${escapeHtml(error.message)}</code>`,
    );
  }
}
