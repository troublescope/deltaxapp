import { kv } from 'sdk';

export class BaseModule {
  constructor() {
    this.version = '1.0.0';
    this.commands = [];
    this.listeners = [];
    this.callbacks = [];
  }
  command(names, handler, options = {}) {
    if (typeof options === 'string') options = { description: options };
    names = [...new Set([...(Array.isArray(names) ? names : [names]), ...(options.aliases || [])])];
    for (const command of names) this.commands.push({ command, handler, ...options });
    return this;
  }
  on(filter, handler) {
    this.listeners.push({ filter, handler });
    return this;
  }
  callbackQuery(trigger, handler) {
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
    return (await kv.get('settings:prefix')) || '/';
  }
  static async getGuestPrefix() {
    return this.getBotPrefix();
  }
  static async setBotPrefix(_env, prefix) {
    await kv.set('settings:prefix', prefix);
  }
  static async setGuestPrefix(_env, prefix) {
    await kv.set('settings:prefix', prefix);
  }
}
