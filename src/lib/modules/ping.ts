import { BaseModule } from '../core/index.js';
import { html } from '../html.js';

/**
 * PingModule measures roundtrip latency to the Telegram Bot API.
 * Registers /ping and /p commands.
 */
export class PingModule extends BaseModule {
  id = 'ping';
  name = 'Ping';
  description = 'Telegram Bot API round-trip time';
  version = '1.0.0';

  setup() {
    this.command(
      ['ping', 'p'],
      async (ctx) => {
        // Measure pure API roundtrip over the established warm connection
        const start = Date.now();
        await ctx.api.getMe();
        const latency = Date.now() - start;
        await ctx.respond(html`Telegram API latency: <code>${latency} ms</code>`);
      },
      {
        description: 'Measure Telegram API latency',
        aliases: ['p'],
      },
    );
  }
}
