import { handleCallback } from '../lib/router.js';
export default async function (query, ctx) {
  await handleCallback(query, ctx);
}
