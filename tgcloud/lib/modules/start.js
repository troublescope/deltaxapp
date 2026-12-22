import { BaseModule } from '../core/index.js';
import { InlineKeyboard } from '../core/telegram.js';
import { escapeHtml } from '../html.js';

export function startText(prefix = '/', name) {
  return (
    `${name ? `Hi, ${escapeHtml(name)}.\n\n` : ''}<b>Delta</b>\n` +
    'Download posts from Instagram, TikTok and X, take a web screenshot, or grab a Bing wallpaper.\n\n' +
    `Send a post link to get started. Use <code>${escapeHtml(prefix)}help</code> for OTA extraction and the full command list.`
  );
}
export class StartModule extends BaseModule {
  id = 'start';
  name = 'Start';
  description = 'Get started with Delta';
  setup() {
    this.command(
      'start',
      async (ctx) => {
        const keyboard = new InlineKeyboard().text('Commands', 'help:main');
        if (ctx.me.username)
          keyboard.row().url('Add to group', `https://t.me/${ctx.me.username}?startgroup=new`);
        await ctx.respond(startText(ctx.prefix, ctx.from?.first_name), { reply_markup: keyboard });
      },
      'Show what Delta can do',
    );
  }
}
