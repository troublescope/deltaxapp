import type { Message, Update } from '@grammyjs/types';
import { handleMessage } from '../lib/router.js';
export default async function (message: Message, ctx: { update: Update }) {
  await handleMessage('guest_message', message, ctx);
}
