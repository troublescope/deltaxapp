import { BaseModule } from '../core/index.js';
import { InlineKeyboard } from '../core/telegram.js';
import { escapeHtml } from '../html.js';

import type { ModuleInfo } from '../router.js';
type MenuItem = Pick<ModuleInfo, 'id' | 'name'>;
export const HELP_PAGE_SIZE = 6;
export function filterHelpModules(modules: MenuItem[]) {
  return modules.filter((mod) => mod.id !== 'help');
}
const sorted = (modules: MenuItem[]) =>
  filterHelpModules(modules).sort((a, b) => a.name.localeCompare(b.name));
export function buildHelpKeyboard(modules: MenuItem[], page = 1, isGuest = false) {
  const all = sorted(modules);
  const pages = Math.max(1, Math.ceil(all.length / HELP_PAGE_SIZE));
  page = Math.max(1, Math.min(page, pages));
  const keyboard = new InlineKeyboard();
  all.slice((page - 1) * HELP_PAGE_SIZE, page * HELP_PAGE_SIZE).forEach((mod, index) => {
    keyboard.text(mod.name, `help:mod:${mod.id}:${page}`);
    if (index % 2) keyboard.row();
  });
  keyboard.row();
  if (pages > 1)
    keyboard
      .text('‹ Prev', `help:page:${page === 1 ? pages : page - 1}`)
      .text(`${page}/${pages}`, `help:noop:${page}:${pages}`)
      .text('Next ›', `help:page:${page === pages ? 1 : page + 1}`)
      .row();
  if (!isGuest) keyboard.text('Close', 'help:close');
  return keyboard;
}
export function renderHelpMainMenu(modules: MenuItem[], page = 1, prefix = '/', isGuest = false) {
  const p = escapeHtml(prefix);
  return {
    text:
      '<b>Commands</b>\n\n' +
      `<code>${p}dl &lt;link&gt;</code> · Download a post\n` +
      `<code>${p}ss &lt;url&gt;</code> · Screenshot a page\n` +
      `<code>${p}wallpaper</code> · Today’s Bing wallpaper\n` +
      (modules.some((mod) => mod.id === 'dump')
        ? `<code>${p}dump &lt;ota.zip URL&gt;</code> · Extract Android partitions\n`
        : '') +
      `<code>${p}ping</code> · Check Telegram API latency\n\n` +
      `Reply to a link with a command, or choose a module for examples.\nIn groups, use <code>${p}command@bot_username</code> or mention the bot first.`,
    keyboard: buildHelpKeyboard(modules, page, isGuest),
  };
}
const examples: Record<string, string> = {
  alert: 'alert names on',
  downloader: 'dl https://www.instagram.com/p/POST_ID/',
  dump: 'dump boot vendor_boot https://example.com/ota.zip',
  ping: 'ping',
  start: 'start',
  wallpaper: 'wallpaper random jp 4k',
  web: 'ss example.com',
};
export function renderModuleHelp(mod: ModuleInfo, prefix = '/', page = 1, isGuest = false) {
  const groups = new Map<string, string[]>();
  for (const detail of mod.commandDetails || []) {
    const key = detail.description || '';
    const commands = groups.get(key) || [];
    commands.push(
      `<code>${escapeHtml(prefix + detail.command)}${detail.usage ? ' ' + escapeHtml(detail.usage) : ''}</code>`,
    );
    groups.set(key, commands);
  }
  let text = `<b>${escapeHtml(mod.name)}</b>\n${escapeHtml(mod.description)}\n\n`;
  text += [...groups]
    .map(([description, commands]) => `${commands.join(', ')}\n${escapeHtml(description)}`)
    .join('\n\n');
  if (mod.id === 'alert')
    text +=
      '\n\nReply to a member’s message with ' +
      '<code>' +
      escapeHtml(prefix + 'history') +
      '</code> to see their global name history. In private, use the command alone for your own history.';
  if (mod.id === 'wallpaper')
    text += '\n\nIn private chats, use Older and Newer to browse the last eight days.';
  if (examples[mod.id])
    text += `\n\nExample: <code>${escapeHtml(prefix + examples[mod.id])}</code>`;
  const keyboard = new InlineKeyboard().text('‹ Commands', `help:page:${page}`);
  if (!isGuest) keyboard.text('Close', 'help:close');
  return { text, keyboard };
}
export class HelpModule extends BaseModule {
  id = 'help';
  name = 'Help';
  description = 'Commands and examples';
  setup() {
    this.command(
      ['help', 'h'],
      async (ctx) => {
        const query = ctx.args[0]?.toLowerCase();
        const module = ctx.modules.find(
          (mod) =>
            mod.id === query || mod.name.toLowerCase() === query || mod.commands.includes(query),
        );
        const view = module
          ? renderModuleHelp(module, ctx.prefix, 1, ctx.isGuest)
          : renderHelpMainMenu(ctx.modules, 1, ctx.prefix, ctx.isGuest);
        if (query && !module)
          view.text = `No command or module called “${escapeHtml(query)}”.\n\n${view.text}`;
        await ctx.respond(view.text, { reply_markup: view.keyboard });
      },
      { description: 'Show commands and examples', usage: '[module]' },
    );
    this.callbackQuery(/^help:(main|page:\d+|mod:[a-z]+:\d+|close|noop:\d+:\d+)$/, async (ctx) => {
      if (!ctx.callbackQuery?.data) return;
      const data = ctx.callbackQuery.data;
      if (data === 'help:close') {
        if (ctx.callbackQuery.inline_message_id)
          await ctx.editMessageText('Help closed', { reply_markup: { inline_keyboard: [] } });
        else await ctx.deleteMessage();
        return;
      }
      if (data.startsWith('help:noop:')) return;
      const parts = data.split(':');
      const module = parts[1] === 'mod' ? ctx.modules.find((mod) => mod.id === parts[2]) : null;
      const view = module
        ? renderModuleHelp(module, ctx.prefix, Number(parts[3]), ctx.isGuest)
        : renderHelpMainMenu(ctx.modules, Number(parts[2]) || 1, ctx.prefix, ctx.isGuest);
      await ctx.editMessageText(view.text, { reply_markup: view.keyboard });
    });
  }
}
