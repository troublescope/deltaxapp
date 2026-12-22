import { handleMessage } from '../lib/router.js';
export default async function (message, ctx) {
  await handleMessage('guest_message', message, ctx);
}
