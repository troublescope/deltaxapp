import type { InlineQuery, Update } from '@grammyjs/types';
import { handleMessage } from '../lib/router.js';
export default async function (query: InlineQuery, ctx: { update: Update }) {
  await handleMessage('inline_query', { text: query.query, ...query }, ctx);
}
