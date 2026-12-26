import { kv } from 'sdk';

import type { BotContext } from '../router.js';
type Handler = (ctx: BotContext) => Promise<void>;
type Options = { description?: string; usage?: string; aliases?: string[]; ownerOnly?: boolean };
export class BaseModule {
  version: string;
  commands: (Options & { command: string; handler: Handler })[];
  listeners: { filter: string; handler: Handler }[];
  callbacks: { trigger: string | RegExp; handler: Handler }[];
  constructor() {
    this.version = '1.0.0';
    this.commands = [];
    this.listeners = [];
    this.callbacks = [];
  }
  command(names: string | string[], handler: Handler, options: Options | string = {}) {
    if (typeof options === 'string') options = { description: options };
    names = [...new Set([...(Array.isArray(names) ? names : [names]), ...(options.aliases || [])])];
    for (const command of names) this.commands.push({ command, handler, ...options });
    return this;
  }
  on(filter: string, handler: Handler) {
    this.listeners.push({ filter, handler });
    return this;
  }
  callbackQuery(trigger: string | RegExp, handler?: Handler) {
    if (handler) {
      this.callbacks.push({ trigger, handler });
      return this;
    }
    // Acknowledge upstream fork branches in the central callback handler.
    return { fork() {} };
  }
}
export class PrefixService {
  static async getBotPrefix() {
    const prefix = await kv.get('settings:prefix');
    return typeof prefix === 'string' && prefix ? prefix : '/';
  }
  static async getGuestPrefix() {
    return this.getBotPrefix();
  }
  static async setBotPrefix(_env: unknown, prefix: string) {
    await kv.set('settings:prefix', prefix);
  }
  static async setGuestPrefix(_env: unknown, prefix: string) {
    await kv.set('settings:prefix', prefix);
  }
}
