import { api, kv } from 'sdk';

// Read-only diagnostics for a single group member. Never sends chat messages.
export default async function (input: { chatId: number; userId: number }) {
  if (!Number.isSafeInteger(input.chatId) || !Number.isSafeInteger(input.userId))
    throw new Error('Provide chatId and userId.');
  const me = await api.getMe();
  const botMember = await api.getChatMember({ chat_id: input.chatId, user_id: me.id });
  const member = await api.getChatMember({ chat_id: input.chatId, user_id: input.userId });
  const stored = await kv.get('namedetector:' + input.chatId + ':' + input.userId, {
    consistent: true,
  });
  const setting = await kv.get('settings:namedetector:' + input.chatId, { consistent: true });
  return {
    bot: me.username,
    privacyDisabled: me.can_read_all_group_messages === true,
    botStatus: botMember.status,
    current: member.user,
    stored,
    notificationsEnabled: typeof setting === 'string',
  };
}
