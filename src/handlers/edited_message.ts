import type { Message } from '@grammyjs/types';
import { observeMessage } from '../lib/modules/alert.js';

export default async function (message: Message) {
  await observeMessage(message);
}
