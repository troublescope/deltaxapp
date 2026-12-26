import { URL } from './url.js';
import { fetch as platformFetch } from 'sdk';

export function publicUrl(value: string) {
  const url = new URL(value);
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  const numeric = /^(?:0x[0-9a-f]+|[0-9]+)(?:\.(?:0x[0-9a-f]+|[0-9]+))*$/i.test(host);
  const ipv4 =
    /^\d+\.\d+\.\d+\.\d+$/.test(host) &&
    host.split('.').every((p) => /^(0|[1-9]\d*)$/.test(p) && Number(p) <= 255);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    !host.includes('.') ||
    host.includes(':') ||
    host.includes('%') ||
    (numeric && !ipv4) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^198\.(18|19)\./.test(host) ||
    /^(192\.0\.(0|2)|198\.51\.100|203\.0\.113)\./.test(host) ||
    /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home|.*\.test)$/.test(host) ||
    /^(0|10|127|169\.254|192\.168)\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(22[4-9]|23\d|24\d|25[0-5])\./.test(host)
  ) {
    throw new Error('Use a public HTTP or HTTPS URL.');
  }
  return url.href;
}
// SDK bodies are async iterables, rather than browser ReadableStreams.
export async function readBytes(
  body: AsyncIterable<Uint8Array | ArrayBuffer>,
  maxBytes = 16 * 1024 * 1024,
) {
  const chunks = [];
  let length = 0;
  for await (const chunk of body) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    length += bytes.length;
    if (length > maxBytes) throw new Error('The remote response is too large.');
    chunks.push(bytes);
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}
export async function fetch(
  url: string,
  {
    maxBytes,
    ...options
  }: NonNullable<Parameters<typeof platformFetch>[1]> & { maxBytes?: number } = {},
) {
  const response = await platformFetch(publicUrl(url), options);
  return {
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    url: response.url,
    headers: response.headers,
    body: response.body,
    json: () => response.json(),
    text: () => response.text(),
    arrayBuffer: async () => (await readBytes(response.body, maxBytes)).buffer,
  };
}
