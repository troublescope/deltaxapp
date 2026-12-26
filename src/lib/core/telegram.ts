import type { InlineKeyboardButton, InlineKeyboardMarkup, Opts } from '@grammyjs/types';
import type { InputFile } from 'sdk';
type Methods = Opts<InputFile>;
type Extra<K extends keyof Methods, P extends keyof Methods[K]> = Omit<
  Methods[K],
  P | 'chat_id' | 'reply_markup'
> & { reply_markup?: InlineKeyboardMarkup };
import { api } from 'sdk';
export { InputFile } from 'sdk';

// Local adapters for the upstream modules' keyboard and API call shapes.
export class InlineKeyboard {
  inline_keyboard: InlineKeyboardButton[][] = [[]];
  private get current() {
    return this.inline_keyboard[this.inline_keyboard.length - 1];
  }
  text(text: string, callback_data: string) {
    this.current.push({ text, callback_data });
    return this;
  }
  url(text: string, url: string) {
    this.current.push({ text, url });
    return this;
  }
  row() {
    if (this.current.length) this.inline_keyboard.push([]);
    return this;
  }
  toJSON() {
    return { inline_keyboard: this.inline_keyboard.filter((row) => row.length) };
  }
}
export function markup(value: InlineKeyboardMarkup) {
  return value instanceof InlineKeyboard ? value.toJSON() : value;
}
function options<T extends { reply_markup?: InlineKeyboardMarkup }>(value?: T) {
  return { ...value, ...(value?.reply_markup ? { reply_markup: markup(value.reply_markup) } : {}) };
}
export const telegram = {
  getMe: () => api.getMe(),
  sendMessage: (
    chat_id: number,
    text: Methods['sendMessage']['text'],
    extra?: Extra<'sendMessage', 'text'>,
  ) => api.sendMessage({ chat_id, text, ...options(extra) }),
  sendPhoto: (
    chat_id: number,
    photo: Methods['sendPhoto']['photo'],
    extra?: Extra<'sendPhoto', 'photo'>,
  ) => api.sendPhoto({ chat_id, photo, ...options(extra) }),
  sendVideo: (
    chat_id: number,
    video: Methods['sendVideo']['video'],
    extra?: Extra<'sendVideo', 'video'>,
  ) => api.sendVideo({ chat_id, video, supports_streaming: true, ...options(extra) }),
  sendDocument: (
    chat_id: number,
    document: Methods['sendDocument']['document'],
    extra?: Extra<'sendDocument', 'document'>,
  ) => api.sendDocument({ chat_id, document, ...options(extra) }),
  sendMediaGroup: (
    chat_id: number,
    media: Methods['sendMediaGroup']['media'],
    extra?: Extra<'sendMediaGroup', 'media'>,
  ) => api.sendMediaGroup({ chat_id, media, ...options(extra) }),
  sendChatAction: (chat_id: number, action: Methods['sendChatAction']['action']) =>
    api.sendChatAction({ chat_id, action }),
  deleteMessage: (chat_id: number, message_id: number) =>
    api.deleteMessage({ chat_id, message_id }),
  editMessageText: (
    chat_id: number,
    message_id: number,
    text: string,
    extra?: Extra<'editMessageText', 'text' | 'message_id' | 'inline_message_id'>,
  ) => api.editMessageText({ chat_id, message_id, text, ...options(extra) }),
  editMessageTextInline: (
    inline_message_id: string,
    text: string,
    extra?: Extra<'editMessageText', 'text' | 'message_id' | 'inline_message_id'>,
  ) => api.editMessageText({ inline_message_id, text, ...options(extra) }),
};
