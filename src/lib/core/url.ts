import ParseUrl from '../vendor/url-parse.js';

// tgcloud has no browser URL globals. These local adapters cover parsing and
// form encoding used by the original extractors without modifying globals.
export class URLSearchParams {
  private pairs: string[][];
  constructor(input: string | string[][] | Record<string, string | number> = '') {
    this.pairs =
      typeof input === 'string'
        ? input
            .replace(/^\?/, '')
            .split('&')
            .filter(Boolean)
            .map((pair) => {
              const equal = pair.indexOf('=');
              return [
                equal < 0 ? pair : pair.slice(0, equal),
                equal < 0 ? '' : pair.slice(equal + 1),
              ].map((value) => decodeURIComponent(value.replace(/\+/g, ' ')));
            })
        : Array.isArray(input)
          ? input.map(([key, value]) => [String(key), String(value)])
          : Object.entries(input).map(([key, value]) => [key, String(value)]);
  }
  get(key: string) {
    return this.pairs.find((pair) => pair[0] === String(key))?.[1] ?? null;
  }
  toString() {
    const encode = (value: string) =>
      encodeURIComponent(value)
        .replace(/%20/g, '+')
        .replace(/[!'()~]/g, (value) => '%' + value.charCodeAt(0).toString(16).toUpperCase());
    return this.pairs.map((pair) => pair.map(encode).join('=')).join('&');
  }
}
export class URL extends ParseUrl {
  search: string;
  searchParams: URLSearchParams;
  constructor(value: string, base?: string) {
    super(String(value), base ? String(base) : {});
    if (!this.protocol || (['http:', 'https:'].includes(this.protocol) && !this.hostname))
      throw new TypeError('Invalid URL.');
    this.search = typeof this.query === 'string' ? this.query : '';
    this.searchParams = new URLSearchParams(this.search);
  }
}
export function decodeBase64(input: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let bits = 0;
  let count = 0;
  const bytes = [];
  for (const char of input.replace(/=+$/, '')) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new TypeError('Invalid base64 data.');
    bits = (bits << 6) | value;
    count += 6;
    if (count >= 8) {
      count -= 8;
      bytes.push((bits >>> count) & 255);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
