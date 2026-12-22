import { api } from 'sdk';
export { InputFile } from 'sdk';

// Local adapters for the upstream modules' keyboard and API call shapes.
export class InlineKeyboard {
  constructor() {
    this.inline_keyboard = [[]];
  }
  text(text, callback_data) {
    this.inline_keyboard.at(-1).push({ text, callback_data });
    return this;
  }
  url(text, url) {
    this.inline_keyboard.at(-1).push({ text, url });
    return this;
  }
  row() {
    if (this.inline_keyboard.at(-1).length) this.inline_keyboard.push([]);
    return this;
  }
  toJSON() {
    return { inline_keyboard: this.inline_keyboard.filter((row) => row.length) };
  }
}
export function markup(value) {
  return value instanceof InlineKeyboard ? value.toJSON() : value;
}
function options(value = {}) {
  return { ...value, ...(value.reply_markup ? { reply_markup: markup(value.reply_markup) } : {}) };
}
export const telegram = {
  getMe: () => api.getMe(),
  sendMessage: (chat_id, text, extra) => api.sendMessage({ chat_id, text, ...options(extra) }),
  sendPhoto: (chat_id, photo, extra) => api.sendPhoto({ chat_id, photo, ...options(extra) }),
  sendVideo: (chat_id, video, extra) =>
    api.sendVideo({ chat_id, video, supports_streaming: true, ...options(extra) }),
  sendDocument: (chat_id, document, extra) =>
    api.sendDocument({ chat_id, document, ...options(extra) }),
  sendMediaGroup: (chat_id, media, extra) =>
    api.sendMediaGroup({ chat_id, media, ...options(extra) }),
  sendChatAction: (chat_id, action) => api.sendChatAction({ chat_id, action }),
  deleteMessage: (chat_id, message_id) => api.deleteMessage({ chat_id, message_id }),
  editMessageText: (chat_id, message_id, text, extra) =>
    api.editMessageText({ chat_id, message_id, text, ...options(extra) }),
  editMessageTextInline: (inline_message_id, text, extra) =>
    api.editMessageText({ inline_message_id, text, ...options(extra) }),
};
