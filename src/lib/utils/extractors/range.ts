import { fetch, publicUrl } from '../../core/http.js';

export const RANGE_CHUNK_BYTES = 1024 * 1024;
export const RANGE_TIMEOUT_MS = 30000;

// Stats count response body bytes, including partial bodies from failed attempts.
export function createRangeClient(
  fetchImpl = fetch,
  stats: { downloadedBytes: number; totalSize?: number } = { downloadedBytes: 0 },
  options: { attempts?: number; timeoutMs?: number } = {},
) {
  const timeoutMs = options.timeoutMs ?? RANGE_TIMEOUT_MS;
  const attempts = options.attempts ?? 3;
  return {
    stats,
    async request(url: string, start: number, end: number) {
      publicUrl(url);
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end - start >= RANGE_CHUNK_BYTES
      )
        throw new Error('Invalid HTTP Range request size.');
      for (let attempt = 0; attempt < attempts; attempt++) {
        let response;
        let timer;
        const deadline = Date.now() + timeoutMs;
        const checkDeadline = () => {
          if (Date.now() >= deadline) throw new Error('HTTP Range request timed out.');
        };
        // Browser/Node test tools can abort stalled I/O. tgcloud has no timers:
        // there we enforce the deadline at each SDK await/stream boundary.
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        try {
          if (controller && typeof setTimeout === 'function')
            timer = setTimeout(() => controller.abort(), timeoutMs);
          response = await fetchImpl(url, {
            headers: {
              Range: `bytes=${start}-${end}`,
              'Accept-Encoding': 'identity',
              'User-Agent': 'curl/8.5.0',
            },
            redirect: 'error',
            signal: controller?.signal,
            maxBytes: end - start + 1,
          });
          checkDeadline();
          if (response.url) publicUrl(response.url);
          if (response.status !== 206) {
            const error = new Error(
              `Server must support HTTP Range (206); received HTTP ${response.status}. Full ZIP downloads are disabled.`,
            );
            throw Object.assign(error, {
              permanent: response.status < 500 && response.status !== 429,
            });
          }
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
            response.headers.get('content-range') || '',
          );
          if (
            !range ||
            Number(range[1]) !== start ||
            Number(range[2]) !== end ||
            Number(range[3]) <= end
          )
            throw Object.assign(new Error('Invalid HTTP Content-Range response.'), {
              permanent: true,
            });
          const totalSize = Number(range[3]);
          if (
            !Number.isSafeInteger(totalSize) ||
            (stats.totalSize && stats.totalSize !== totalSize)
          )
            throw Object.assign(new Error('Remote ZIP size changed during extraction.'), {
              permanent: true,
            });
          stats.totalSize = totalSize;
          const length = end - start + 1;
          const output = new Uint8Array(length);
          let offset = 0;
          for await (const chunk of response.body) {
            stats.downloadedBytes += chunk.length;
            checkDeadline();
            if (offset + chunk.length > length)
              throw Object.assign(new Error('HTTP Range body exceeds requested size.'), {
                permanent: true,
              });
            output.set(chunk, offset);
            offset += chunk.length;
          }
          checkDeadline();
          if (offset !== length) throw new Error('Remote byte range is truncated.');
          return { bytes: output, totalSize: Number(range[3]) };
        } catch (error) {
          if (
            (error instanceof Error && 'permanent' in error && error.permanent) ||
            attempt + 1 === attempts
          )
            throw error;
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          await response?.body?.cancel?.().catch(() => {});
        }
      }
      throw new Error('Invalid range attempt count.');
    },
  };
}
