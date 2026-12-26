import type { CallbackQuery, Update } from '@grammyjs/types';
import { handleCallback } from '../lib/router.js';
export default async function (query: CallbackQuery, ctx: { update: Update }) {
  await handleCallback(query, ctx);
}
