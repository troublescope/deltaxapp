import { timingSafeEqual } from 'node:crypto';
import {
  extractPartitionBytes,
  MAX_PARTITION_RAW_BYTES,
  TELEGRAM_RAW_LIMIT_BYTES,
} from '../../tgcloud/lib/utils/extractors/payload.js';
import { publicUrl } from '../../tgcloud/lib/core/http.js';
import { renderDumpCaption } from '../../tgcloud/lib/utils/dump_caption.js';

const json = (status, payload) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

function authorized(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  const actual = Buffer.from(provided);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new Error('Invalid request body.');
  const { url, totalZipSize, dataStart, blockSize, partition, chatId, replyToMessageId } = body;
  if (typeof url !== 'string' || url.length > 8192) throw new Error('Invalid OTA URL.');
  publicUrl(url);
  if (
    !integer(totalZipSize, 1) ||
    !integer(dataStart) ||
    dataStart >= totalZipSize ||
    !integer(blockSize, 1) ||
    blockSize > MAX_PARTITION_RAW_BYTES
  )
    throw new Error('Invalid OTA archive metadata.');
  if (
    !Number.isSafeInteger(chatId) ||
    chatId === 0 ||
    (replyToMessageId !== undefined && !integer(replyToMessageId, 1))
  )
    throw new Error('Invalid Telegram destination.');
  if (
    !partition ||
    typeof partition !== 'object' ||
    !/^[a-z0-9_]{1,64}$/i.test(partition.name || '') ||
    !integer(partition.size, 1) ||
    partition.size > MAX_PARTITION_RAW_BYTES ||
    !/^[a-f0-9]{64}$/.test(partition.hash || '') ||
    !Array.isArray(partition.operations) ||
    partition.operations.length === 0 ||
    partition.operations.length > 200000 ||
    partition.incremental ||
    body.incremental
  )
    throw new Error('Invalid or unsupported OTA partition.');
  for (const op of partition.operations) {
    if (
      !op ||
      ![0, 1, 6, 7, 8, 17].includes(op.type) ||
      !integer(op.dataOffset) ||
      !integer(op.dataLength) ||
      !Array.isArray(op.dstExtents) ||
      op.dstExtents.length === 0 ||
      op.dstExtents.some(
        (extent) => !extent || !integer(extent.startBlock) || !integer(extent.numBlocks, 1),
      )
    )
      throw new Error('Invalid OTA operation.');
  }
  return body;
}

// Request/Response implementation is also used by the Node adapter below.
export async function handleDump(
  request,
  { env = process.env, fetchImpl = globalThis.fetch } = {},
) {
  if (!['GET', 'POST'].includes(request.method))
    return json(405, { ok: false, error: 'Method not allowed.' });
  const providedSecret = request.headers.get('x-dump-secret');
  if (
    ![env.DUMP_API_SECRET, env.DUMP_API_TGCLOUD_SECRET].some((secret) =>
      authorized(providedSecret, secret),
    )
  )
    return json(401, { ok: false, error: 'Unauthorized' });
  const botToken = typeof env.BOT_TOKEN === 'string' ? env.BOT_TOKEN.trim() : '';
  if (!botToken) return json(503, { ok: false, error: 'BOT_TOKEN is not configured on Vercel.' });
  if (request.method === 'GET') {
    let telegramStatus;
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/getMe`);
      telegramStatus = response.status;
      const result = await response.json();
      if (!response.ok || !result.ok || !result.result?.id)
        return json(502, {
          ok: false,
          error: [401, 404].includes(response.status)
            ? 'Telegram rejected the configured bot token.'
            : 'Telegram did not confirm bot identity.',
          telegramStatus,
          ...(Number.isInteger(result.error_code) ? { telegramErrorCode: result.error_code } : {}),
        });
      return json(200, {
        ok: true,
        version: 2,
        botId: result.result.id,
        capabilities: ['sha256', 'dst_extents', 'zstd'],
      });
    } catch {
      return json(502, {
        ok: false,
        error:
          telegramStatus === undefined
            ? 'Telegram identity request failed before receiving an HTTP response.'
            : 'Telegram identity response was not valid JSON.',
        ...(telegramStatus === undefined ? {} : { telegramStatus }),
      });
    }
  }
  let body;
  try {
    body = validate(await request.json());
  } catch (error) {
    return json(400, {
      ok: false,
      error: error instanceof SyntaxError ? 'Invalid JSON body.' : error.message,
    });
  }
  try {
    const { url, totalZipSize, dataStart, blockSize, partition, chatId, replyToMessageId } = body;
    const useGzip = partition.size > TELEGRAM_RAW_LIMIT_BYTES;
    const fileName = `${partition.name}.img${useGzip ? '.gz' : ''}`;
    const manifest = {
      url,
      totalZipSize,
      dataStart,
      blockSize,
      downloadedBytes: integer(body.downloadedBytes) ? body.downloadedBytes : 0,
    };
    const bytes = await extractPartitionBytes(manifest, partition, useGzip, fetchImpl);
    if (bytes.length > TELEGRAM_RAW_LIMIT_BYTES)
      throw new Error('The compressed image exceeds the Telegram upload limit.');
    const archiveName = url.split('/').pop()?.split('?')[0] || 'ota.zip';
    const caption =
      renderDumpCaption(fileName, archiveName, partition, useGzip ? bytes.length : undefined) +
      `\nSHA-256: <code>${partition.verification.hash}</code> (verified)` +
      `\nDownloaded: <code>${partition.verification.downloadedBytes} bytes</code>`;
    const form = new FormData();
    form.set('chat_id', String(chatId));
    form.set('caption', caption);
    form.set('parse_mode', 'HTML');
    if (replyToMessageId !== undefined)
      form.set('reply_parameters', JSON.stringify({ message_id: replyToMessageId }));
    form.set('document', new Blob([bytes], { type: 'application/octet-stream' }), fileName);
    // Do not retry this request. An uncertain response may follow a completed upload.
    const response = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendDocument`, {
      method: 'POST',
      body: form,
    });
    const result = await response.json();
    if (
      !response.ok ||
      !result.ok ||
      typeof result.result?.document?.file_id !== 'string' ||
      !integer(result.result?.message_id, 1)
    )
      throw new Error('Telegram did not confirm document delivery.');
    return json(200, {
      ok: true,
      version: 2,
      fileName,
      fileId: result.result.document.file_id,
      messageId: result.result.message_id,
      caption,
      verification: partition.verification,
    });
  } catch (error) {
    let detail = error instanceof Error ? error.message : 'Extraction failed.';
    for (const secret of [
      env.BOT_TOKEN,
      botToken,
      env.DUMP_API_SECRET,
      env.DUMP_API_TGCLOUD_SECRET,
    ])
      if (secret) detail = detail.split(secret).join('[redacted]');
    return json(502, { ok: false, error: detail });
  }
}

export default async function handler(req, res) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(',') : value);
  }
  const options = { method: req.method, headers };
  if (!['GET', 'HEAD'].includes(req.method)) {
    if (req.body !== undefined)
      options.body =
        typeof req.body === 'string' || Buffer.isBuffer(req.body)
          ? req.body
          : JSON.stringify(req.body);
    else {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) {
          res.statusCode = 413;
          res.end('Request too large.');
          return;
        }
        chunks.push(chunk);
      }
      options.body = Buffer.concat(chunks);
    }
  }
  const response = await handleDump(new Request('https://dump.invalid/api/dump', options));
  res.statusCode = response.status;
  for (const [name, value] of response.headers) res.setHeader(name, value);
  res.end(await response.text());
}
