import { handleMessage } from '../lib/router.js';
export default async function (query, ctx) {
  await handleMessage('inline_query', { text: query.query, from: query.from, ...query }, ctx);
}
