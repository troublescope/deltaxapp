export const calls = [];
const values = new Map();
export const kv = {
  async entries({ prefix, limit = 100, cursor }) {
    const entries = [...values.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b));
    const start = cursor ? Number(cursor) : 0;
    const end = start + limit;
    return {
      entries: entries.slice(start, end),
      cursor: end < entries.length ? String(end) : null,
    };
  },
  async get(key) {
    return values.get(key) ?? null;
  },
  async set(key, value) {
    values.set(key, value);
    return true;
  },
  async add(key, value) {
    if (values.has(key)) return false;
    values.set(key, value);
    return true;
  },
  async compareAndSwap(key, expected, value) {
    // The platform compares and writes atomically, with no yield between them.
    const current = values.get(key) ?? null;
    if (JSON.stringify(current) !== JSON.stringify(expected)) return { ok: false, value: current };
    values.set(key, value);
    return { ok: true, value };
  },
};
export const cache = kv;
export function reset() {
  calls.length = 0;
  values.clear();
  delete globalThis.testFetch;
  delete globalThis.testApi;
}
export const api = new Proxy(
  {},
  {
    get(_, method) {
      return async (params) => {
        calls.push({ method, params });
        if (globalThis.testApi) {
          const result = await globalThis.testApi(method, params);
          if (result !== undefined) return result;
        }
        if (method === 'getMe') return { id: 99, username: 'deltatestbot', first_name: 'Delta' };
        return { message_id: 42, chat: { id: params?.chat_id } };
      };
    },
  },
);
export const tasks = {
  async enqueue(name, input) {
    calls.push({ method: 'enqueue', name, input });
  },
};
export const db = {
  async get() {
    return null;
  },
  async run() {},
};
export const sql = (parts, ...values) => ({ parts, values });
export class InputFile {
  constructor(bytes, name) {
    this.bytes = bytes;
    this.name = name;
  }
}
export async function fetch(url, options) {
  return globalThis.testFetch(url, options);
}
