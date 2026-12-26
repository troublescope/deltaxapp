import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import handler, { handleDump } from '../vercel/api/dump.mjs';

const env = { DUMP_API_SECRET: 'test-secret', BOT_TOKEN: 'test-token' };
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const bytes = Uint8Array.of(1, 2, 3, 4);
const fixture = () => ({
  url: 'https://example.com/ota.zip',
  totalZipSize: bytes.length,
  dataStart: 0,
  blockSize: 1,
  chatId: -100123,
  replyToMessageId: 7,
  partition: {
    name: 'lk',
    size: bytes.length,
    hash: hash(bytes),
    operations: [
      {
        type: 0,
        dataOffset: 0,
        dataLength: bytes.length,
        dstExtents: [{ startBlock: 0, numBlocks: bytes.length }],
      },
    ],
  },
});
const request = (body = fixture(), secret = env.DUMP_API_SECRET, method = 'POST') =>
  new Request('https://dump.example/api/dump', {
    method,
    headers: { 'content-type': 'application/json', 'x-dump-secret': secret },
    ...(['GET', 'HEAD'].includes(method)
      ? {}
      : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });

function transport(raw = bytes, onSend = async () => {}) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/getMe')) return Response.json({ ok: true, result: { id: 99 } });
      if (url.endsWith('/sendDocument')) {
        await onSend(options.body);
        return Response.json({
          ok: true,
          result: { message_id: 88, document: { file_id: 'document-id' } },
        });
      }
      assert.equal(url, 'https://example.com/ota.zip');
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range).map(Number);
      return new Response(raw.slice(start, end + 1), {
        status: 206,
        headers: { 'content-range': `bytes ${start}-${end}/${raw.length}` },
      });
    },
  };
}

test('Vercel auth, malformed requests and metadata fail without network activity', async () => {
  let calls = 0;
  const options = {
    env,
    fetchImpl: async () => {
      calls++;
      throw new Error('Unexpected network');
    },
  };
  assert.equal((await handleDump(request({}, 'wrong'), options)).status, 401);
  assert.equal((await handleDump(request(), { ...options, env: {} })).status, 401);
  assert.equal(
    (await handleDump(request(), { ...options, env: { DUMP_API_SECRET: env.DUMP_API_SECRET } }))
      .status,
    503,
  );
  assert.equal((await handleDump(request('{'), options)).status, 400);
  assert.equal((await handleDump(request({}, env.DUMP_API_SECRET, 'PUT'), options)).status, 405);
  for (const mutate of [
    (b) => {
      b.totalZipSize = 0;
    },
    (b) => {
      b.dataStart = -1;
    },
    (b) => {
      b.blockSize = 0;
    },
    (b) => {
      b.url = 'http://127.0.0.1/ota.zip';
    },
    (b) => {
      b.chatId = 0;
    },
    (b) => {
      b.replyToMessageId = -1;
    },
    (b) => {
      b.partition.hash = '';
    },
    (b) => {
      b.partition.name = '<lk>';
    },
    (b) => {
      b.partition.size = 129 * 1024 * 1024;
    },
    (b) => {
      b.partition.incremental = true;
    },
    (b) => {
      b.partition.operations[0].type = 4;
    },
    (b) => {
      b.partition.operations[0].dstExtents = [null];
    },
  ]) {
    const body = fixture();
    mutate(body);
    assert.equal((await handleDump(request(body), options)).status, 400);
  }
  assert.equal(calls, 0);
});

test('Vercel authenticates capability requests and reports bot identity', async () => {
  const mock = transport();
  const response = await handleDump(request(undefined, env.DUMP_API_SECRET, 'GET'), {
    env,
    fetchImpl: mock.fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    version: 2,
    botId: 99,
    capabilities: ['sha256', 'dst_extents', 'zstd'],
  });
  assert.equal(mock.calls.length, 1);
});

test('Vercel capability diagnostics distinguish Telegram rejection from transport failure', async () => {
  const response = await handleDump(request(undefined, env.DUMP_API_SECRET, 'GET'), {
    env: { ...env, BOT_TOKEN: ` ${env.BOT_TOKEN}\n` },
    fetchImpl: async (url) => {
      assert.equal(url, `https://api.telegram.org/bot${env.BOT_TOKEN}/getMe`);
      return Response.json(
        { ok: false, error_code: 401, description: `Unauthorized ${env.BOT_TOKEN}` },
        { status: 401 },
      );
    },
  });
  assert.equal(response.status, 502);
  const result = await response.json();
  assert.equal(result.telegramStatus, 401);
  assert.equal(result.telegramErrorCode, 401);
  assert.match(result.error, /rejected the configured bot token/);
  assert.ok(!JSON.stringify(result).includes(env.BOT_TOKEN));
  const network = await handleDump(request(undefined, env.DUMP_API_SECRET, 'GET'), {
    env,
    fetchImpl: async () => {
      throw new Error(env.BOT_TOKEN);
    },
  });
  const networkResult = await network.json();
  assert.equal(network.status, 502);
  assert.match(networkResult.error, /before receiving an HTTP response/);
  assert.equal(networkResult.telegramStatus, undefined);
  assert.ok(!JSON.stringify(networkResult).includes(env.BOT_TOKEN));
  const malformed = await handleDump(request(undefined, env.DUMP_API_SECRET, 'GET'), {
    env,
    fetchImpl: async () => new Response('not-json', { status: 503 }),
  });
  const malformedResult = await malformed.json();
  assert.equal(malformedResult.telegramStatus, 503);
  assert.match(malformedResult.error, /not valid JSON/);
});

test('Vercel supports a separate tgcloud secret while preserving existing clients', async () => {
  const secondary = 'tgcloud-test-secret';
  for (const credentials of [
    { BOT_TOKEN: env.BOT_TOKEN, DUMP_API_TGCLOUD_SECRET: secondary },
    { ...env, DUMP_API_TGCLOUD_SECRET: secondary },
  ]) {
    for (const secret of [
      secondary,
      ...(credentials.DUMP_API_SECRET ? [credentials.DUMP_API_SECRET] : []),
    ]) {
      const mock = transport();
      for (const method of ['GET', 'POST']) {
        assert.equal(
          (
            await handleDump(request(fixture(), secret, method), {
              env: credentials,
              fetchImpl: mock.fetchImpl,
            })
          ).status,
          200,
        );
      }
    }
    for (const secret of ['', 'wrong-secret']) {
      for (const method of ['GET', 'POST']) {
        const mock = transport();
        assert.equal(
          (
            await handleDump(request(fixture(), secret, method), {
              env: credentials,
              fetchImpl: mock.fetchImpl,
            })
          ).status,
          401,
        );
        assert.equal(mock.calls.length, 0);
      }
    }
  }
  const empty = { BOT_TOKEN: env.BOT_TOKEN, DUMP_API_SECRET: '', DUMP_API_TGCLOUD_SECRET: '' };
  assert.equal((await handleDump(request(fixture(), ''), { env: empty })).status, 401);
  const noHeader = request();
  noHeader.headers.delete('x-dump-secret');
  assert.equal((await handleDump(noHeader, { env })).status, 401);
  const credentials = { ...env, DUMP_API_TGCLOUD_SECRET: secondary };
  const mock = transport();
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/sendDocument')) throw new Error(`Failure ${secondary}`);
    return mock.fetchImpl(url, options);
  };
  const response = await handleDump(request(fixture(), secondary), { env: credentials, fetchImpl });
  assert.equal(response.status, 502);
  assert.ok(!(await response.text()).includes(secondary));
});

test('Vercel verifies the image before one upload and preserves reply and document identifiers', async () => {
  const mock = transport(bytes, async (form) => {
    assert.equal(form.get('chat_id'), '-100123');
    assert.deepEqual(JSON.parse(form.get('reply_parameters')), { message_id: 7 });
    assert.equal(form.get('document').name, 'lk.img');
    assert.deepEqual(new Uint8Array(await form.get('document').arrayBuffer()), bytes);
    assert.match(form.get('caption'), /SHA-256:.*verified/s);
  });
  const response = await handleDump(request(), { env, fetchImpl: mock.fetchImpl });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.fileId, 'document-id');
  assert.equal(result.messageId, 88);
  assert.equal(result.verification.hash, hash(bytes));
  assert.equal(result.verification.verified, true);
  assert.equal(mock.calls.filter((c) => c.url.endsWith('/sendDocument')).length, 1);
});

test('Vercel rejects hash mismatches, incomplete and overlapping extents before upload', async () => {
  for (const mutate of [
    (b) => {
      b.partition.hash = '0'.repeat(64);
    },
    (b) => {
      b.partition.operations[0].dstExtents[0].numBlocks = 3;
    },
    (b) => {
      b.partition.operations.push(structuredClone(b.partition.operations[0]));
    },
    (b) => {
      b.partition.operations[0].dstExtents[0].startBlock = 1;
    },
    (b) => {
      b.partition.operations[0].dataLength = 5;
    },
  ]) {
    const body = fixture();
    mutate(body);
    const mock = transport();
    const response = await handleDump(request(body), { env, fetchImpl: mock.fetchImpl });
    assert.equal(response.status, 502);
    assert.equal(mock.calls.filter((c) => c.url.endsWith('/sendDocument')).length, 0);
  }
});

test('Vercel places out-of-order operation bytes at their declared destination extents', async () => {
  const body = fixture();
  body.partition.operations = [
    { type: 0, dataOffset: 2, dataLength: 2, dstExtents: [{ startBlock: 2, numBlocks: 2 }] },
    { type: 0, dataOffset: 0, dataLength: 2, dstExtents: [{ startBlock: 0, numBlocks: 2 }] },
  ];
  const mock = transport(bytes, async (form) =>
    assert.deepEqual(new Uint8Array(await form.get('document').arrayBuffer()), bytes),
  );
  assert.equal((await handleDump(request(body), { env, fetchImpl: mock.fetchImpl })).status, 200);
});

test('Vercel decodes Zstandard with verification before delivery', async () => {
  const zstd = Uint8Array.from([
    40, 181, 47, 253, 32, 240, 157, 0, 0, 96, 72, 101, 108, 108, 111, 32, 90, 83, 84, 68, 33, 32, 1,
    0, 225, 83, 37, 9,
  ]);
  const expected = new TextEncoder().encode('Hello ZSTD! '.repeat(20));
  const body = fixture();
  body.totalZipSize = zstd.length;
  body.partition.size = expected.length;
  body.partition.hash = hash(expected);
  Object.assign(body.partition.operations[0], {
    type: 17,
    dataLength: zstd.length,
    dstExtents: [{ startBlock: 0, numBlocks: expected.length }],
  });
  const mock = transport(zstd, async (form) =>
    assert.deepEqual(new Uint8Array(await form.get('document').arrayBuffer()), expected),
  );
  assert.equal((await handleDump(request(body), { env, fetchImpl: mock.fetchImpl })).status, 200);
});

test('Vercel handles gzip names and rejects compressed files over the document limit', async () => {
  const size = 48 * 1024 * 1024 + 1;
  const body = fixture();
  const zero = new Uint8Array(size);
  body.partition.size = size;
  body.partition.hash = hash(zero);
  body.partition.operations = [
    { type: 6, dataOffset: 0, dataLength: 0, dstExtents: [{ startBlock: 0, numBlocks: size }] },
  ];
  const mock = transport(bytes, async (form) => {
    assert.equal(form.get('document').name, 'lk.img.gz');
    const extracted = gunzipSync(Buffer.from(await form.get('document').arrayBuffer()));
    assert.equal(extracted.length, size);
    assert.equal(hash(extracted), hash(zero));
  });
  assert.equal((await handleDump(request(body), { env, fetchImpl: mock.fetchImpl })).status, 200);
  const random = randomBytes(size);
  body.totalZipSize = size;
  body.partition.hash = hash(random);
  body.partition.operations[0].type = 0;
  body.partition.operations[0].dataLength = size;
  const oversized = transport(random);
  const response = await handleDump(request(body), { env, fetchImpl: oversized.fetchImpl });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /compressed image exceeds/);
  assert.equal(oversized.calls.filter((c) => c.url.endsWith('/sendDocument')).length, 0);
});

test('Vercel never repeats an uncertain or rejected Telegram upload and redacts secrets', async () => {
  for (const failure of ['network', 'rejected', 'non-json']) {
    const mock = transport();
    let sends = 0;
    const fetchImpl = async (url, options) => {
      if (url.endsWith('/sendDocument')) {
        sends++;
        if (failure === 'network')
          throw new Error(`Failure ${env.BOT_TOKEN} ${env.DUMP_API_SECRET}`);
        if (failure === 'non-json') return new Response('invalid');
        return Response.json({ ok: false }, { status: 400 });
      }
      return mock.fetchImpl(url, options);
    };
    const response = await handleDump(request(), { env, fetchImpl });
    assert.equal(response.status, 502);
    assert.equal(sends, 1);
    const text = await response.text();
    assert.ok(!text.includes(env.BOT_TOKEN));
    assert.ok(!text.includes(env.DUMP_API_SECRET));
  }
});

test('Node adapter returns JSON authorization failure without exposing configuration', async () => {
  const req = { method: 'POST', headers: {}, body: {} };
  const headers = {};
  let output;
  const res = {
    setHeader: (key, value) => {
      headers[key] = value;
    },
    end: (value) => {
      output = value;
    },
  };
  await handler(req, res);
  assert.equal(res.statusCode, 401);
  assert.match(headers['content-type'], /application\/json/);
  assert.deepEqual(JSON.parse(output), { ok: false, error: 'Unauthorized' });
});
