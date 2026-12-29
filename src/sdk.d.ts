// tgcloud injects these modules at runtime. See docs/tgcloud-sdk.md.
declare module 'sdk' {
  import type { ApiMethods } from '@grammyjs/types';
  export class InputFile {
    constructor(bytes: Uint8Array, filename: string);
  }
  type Telegram = ApiMethods<InputFile>;
  export const api: {
    [K in keyof Telegram]: (...args: Parameters<Telegram[K]>) => Promise<ReturnType<Telegram[K]>>;
  };
  interface Store {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown, options?: { ttl: number }): Promise<boolean>;
    compareAndSwap(
      key: string,
      current: unknown,
      next: unknown,
    ): Promise<{ ok: boolean; value: unknown }>;
  }
  interface PersistentStore extends Store {
    entries(options: { prefix: string; limit?: number; cursor?: string }): Promise<{
      entries: [string, unknown][];
      cursor: string | null;
    }>;
    get(key: string, options?: { consistent: boolean }): Promise<unknown>;
  }
  export const kv: PersistentStore;
  export const cache: Store;
  export const tasks: { enqueue(name: string, input: object): Promise<unknown> };
  export const db: {
    get(query: import('sdk/db').Query): Promise<Record<string, unknown> | null>;
    run(query: import('sdk/db').Query): Promise<unknown>;
  };
  export function fetch(
    url: string,
    options?: {
      redirect?: 'follow' | 'error';
      signal?: AbortSignal;
      method?: string;
      headers?: Record<string, string>;
      body?: string | Uint8Array;
    },
  ): Promise<{
    status: number;
    statusText: string;
    ok: boolean;
    url: string;
    headers: { get(name: string): string | null };
    body: AsyncIterable<Uint8Array> & { cancel?(): Promise<void> };
    json(): Promise<unknown>;
    text(): Promise<string>;
  }>;
}
declare module 'sdk/db' {
  interface Column<T> {
    primaryKey(): Column<T>;
    notNull(): Column<T>;
    readonly data: T;
  }
  export function text(name: string): Column<string>;
  export function integer(name: string): Column<number>;
  export function index(name: string): { on(...columns: Column<unknown>[]): object };
  export function table<T extends Record<string, Column<unknown>>>(
    name: string,
    columns: T,
    indexes: (columns: T) => Record<string, object>,
  ): T;
  export interface Query {
    readonly sql: string;
  }
  export function sql(strings: TemplateStringsArray, ...values: unknown[]): Query;
}
