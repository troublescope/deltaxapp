import type { ChatMemberUpdated } from '@grammyjs/types';
import { observeMembers } from '../lib/modules/alert.js';

export default async function (update: ChatMemberUpdated) {
  await observeMembers(update.chat, [update.new_chat_member.user]);
}
