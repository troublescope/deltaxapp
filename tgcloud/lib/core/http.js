import { URL } from './url.js';
import { fetch as platformFetch } from 'sdk';

export function publicUrl(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    !host.includes('.') ||
    /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/.test(host) ||
    /^(0|10|127|169\.254|192\.168)\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^(22[4-9]|23\d|24\d|25[0-5])\./.test(host)
  ) {
    throw new Error('Use a public HTTP or HTTPS URL.');
  }
  return url.href;
}
// SDK bodies are async iterables, rather than browser ReadableStreams.
export async function readBytes(body, maxBytes = 16 * 1024 * 1024) {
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
export async function fetch(url, { signal: _signal, maxBytes, ...options } = {}) {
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
