import { BaseModule } from '../core/index.js';
import { html } from '../html.js';
import { logger } from '../utils/index.js';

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
        await ctx.api.getMe().catch(() => {});
        const latency = Math.round(Date.now() - start);

        const latencyText = html`Telegram API latency: <code>${latency} ms</code>`;

        // Guest replies are one-shot answerGuestQuery results with no
        // editable inline message id, so measure first and respond once.
        if (ctx.isGuest) {
          await ctx.respond(latencyText);
          return;
        }

        const sent = await ctx.respond('Measuring Telegram API latency');

        if (!sent) return;

        if (sent.inline_message_id) {
          await ctx.api
            .editMessageTextInline(sent.inline_message_id, latencyText, { parse_mode: 'HTML' })
            .catch((err) => logger.error({ err }, 'failed to edit inline message text'));
        } else if (sent.message_id) {
          const chatId = sent.chat?.id || ctx.chat?.id || ctx.msg?.chat?.id;
          if (chatId) {
            await ctx.api
              .editMessageText(chatId, sent.message_id, latencyText, { parse_mode: 'HTML' })
              .catch((err) => logger.error({ err }, 'failed to edit message text'));
          }
        }
      },
      {
        description: 'Measure Telegram API latency',
        aliases: ['p'],
      },
    );
  }
}
