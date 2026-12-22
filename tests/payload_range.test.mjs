import './setup.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRangeClient } from '../tgcloud/lib/utils/extractors/range.js';
import { extractPartitionBytes, fetchRange } from '../tgcloud/lib/utils/extractors/payload.js';
import { publicUrl } from '../tgcloud/lib/core/http.js';

const url = 'https://example.com/ota.zip';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const response = (bytes, start = 0, total = bytes.length) =>
  new Response(bytes, {
    status: 206,
    headers: { 'content-range': `bytes ${start}-${start + bytes.length - 1}/${total}` },
  });

test('HTTP 200 is rejected without reading the body or retrying', async () => {
  let calls = 0;
  let reads = 0;
  const client = createRangeClient(async () => {
    calls++;
    return {
      status: 200,
      body: {
        async *[Symbol.asyncIterator]() {
          reads++;
          yield new Uint8Array(10);
        },
      },
    };
  });
  await assert.rejects(() => client.request(url, 0, 0), /206/);
  assert.equal(calls, 1);
  assert.equal(reads, 0);
});

test('Range retries a transient failure and counts bytes', async () => {
  let calls = 0;
  const client = createRangeClient(async () => {
    if (++calls === 1) throw new Error('network error');
    return response(Uint8Array.of(3, 4));
  });
  assert.deepEqual((await client.request(url, 0, 1)).bytes, Uint8Array.of(3, 4));
  assert.equal(calls, 2);
  assert.equal(client.stats.downloadedBytes, 2);
});

test('Range rejects wrong Content-Range and caps retries', async () => {
  await assert.rejects(
    () => createRangeClient(async () => response(Uint8Array.of(1), 1, 3)).request(url, 0, 0),
    /Content-Range/,
  );
  let calls = 0;
  await assert.rejects(
    () =>
      createRangeClient(async () => {
        calls++;
        throw new Error('offline');
      }).request(url, 0, 0),
    /offline/,
  );
  assert.equal(calls, 3);
});

test('Range timeout aborts a stalled request and retries', async () => {
  let calls = 0;
  const client = createRangeClient(
    (_url, { signal }) => {
      calls++;
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('timeout'))),
      );
    },
    { downloadedBytes: 0 },
    { timeoutMs: 10, attempts: 2 },
  );
  await assert.rejects(() => client.request(url, 0, 0), /timeout/);
  assert.equal(calls, 2);
});

test('Large ranges are split into requests of at most 1 MiB', async () => {
  let calls = 0;
  const total = 1024 * 1024 + 3;
  const out = await fetchRange(url, 0, total - 1, async (_url, { headers }) => {
    const [start, end] = headers.Range.slice(6).split('-').map(Number);
    assert.ok(end - start < 1024 * 1024);
    calls++;
    return response(new Uint8Array(end - start + 1), start, total);
  });
  assert.equal(calls, 2);
  assert.equal(out.length, total);
});

test('Scattered dst_extents are written in order and SHA-256 is mandatory', async () => {
  const raw = Uint8Array.of(1, 2, 3, 4);
  const expected = Uint8Array.of(3, 4, 1, 2);
  const manifest = { url, dataStart: 0, blockSize: 1 };
  const partition = {
    size: 4,
    hash: hash(expected),
    operations: [
      {
        type: 0,
        dataOffset: 0,
        dataLength: 4,
        dstExtents: [
          { startBlock: 2, numBlocks: 2 },
          { startBlock: 0, numBlocks: 2 },
        ],
      },
    ],
  };
  const fetcher = async () => response(raw);
  assert.deepEqual(await extractPartitionBytes(manifest, partition, false, fetcher), expected);
  assert.equal(partition.verification.verified, true);
  partition.hash = '0'.repeat(64);
  await assert.rejects(
    () => extractPartitionBytes(manifest, partition, false, fetcher),
    /SHA-256 mismatch/,
  );
  assert.equal(partition.verification, undefined);
  delete partition.hash;
  await assert.rejects(
    () => extractPartitionBytes(manifest, partition, false, fetcher),
    /missing its SHA-256/,
  );
});

test('Incremental OTA and overlapping extents fail before downloading data', async () => {
  const manifest = { url, dataStart: 0, blockSize: 1 };
  const fetcher = () => assert.fail('No network expected');
  const partition = {
    size: 4,
    hash: hash(new Uint8Array(4)),
    operations: [
      {
        type: 4,
        dataOffset: 0,
        dataLength: 4,
        dstExtents: [{ startBlock: 0, numBlocks: 4 }],
      },
    ],
  };
  await assert.rejects(
    () => extractPartitionBytes(manifest, partition, false, fetcher),
    /Only full OTA/,
  );
  partition.operations[0].type = 0;
  partition.operations[0].dstExtents = [
    { startBlock: 0, numBlocks: 3 },
    { startBlock: 2, numBlocks: 1 },
  ];
  await assert.rejects(
    () => extractPartitionBytes(manifest, partition, false, fetcher),
    /overlapping/,
  );
});

test('ZERO and ZSTD operations verify their final hashes', async () => {
  for (const type of [6, 17]) {
    const output = type === 6 ? new Uint8Array(3) : Uint8Array.of(97, 98, 99);
    // Valid Zstandard single-segment frame with one raw block containing abc.
    const zstd = Uint8Array.of(0x28, 0xb5, 0x2f, 0xfd, 0x20, 3, 25, 0, 0, 97, 98, 99);
    const partition = {
      size: 3,
      hash: hash(output),
      operations: [
        {
          type,
          dataOffset: 0,
          dataLength: type === 6 ? 0 : zstd.length,
          dstExtents: [{ startBlock: 0, numBlocks: 3 }],
        },
      ],
    };
    const bytes = await extractPartitionBytes(
      { url, dataStart: 0, blockSize: 1 },
      partition,
      false,
      async () => {
        assert.equal(type, 17);
        return response(zstd);
      },
    );
    assert.deepEqual(bytes, output);
  }
});

test('Public URL validation rejects local, internal and alternate numeric addresses', () => {
  for (const host of [
    'localhost',
    'localhost.',
    '10.1.2.3',
    '127.0.0.1',
    '127.0.0.1.',
    '127.1',
    '0177.0.0.1',
    '0x7f.0.0.1',
    '2130706433',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '100.64.0.1',
    'foo.internal',
  ])
    assert.throws(() => publicUrl('http://' + host + '/ota.zip'), /public HTTP/);
});

test('ZSTD compressed blocks decode byte-for-byte', async () => {
  // Python 3.14 compression.zstd fixture, rather than a raw Zstandard block.
  const zstd = Uint8Array.from([
    40, 181, 47, 253, 32, 240, 157, 0, 0, 96, 72, 101, 108, 108, 111, 32, 90, 83, 84, 68, 33, 32, 1,
    0, 225, 83, 37, 9,
  ]);
  const expected = new TextEncoder().encode('Hello ZSTD! '.repeat(20));
  const partition = {
    size: expected.length,
    hash: hash(expected),
    operations: [
      {
        type: 17,
        dataOffset: 0,
        dataLength: zstd.length,
        dstExtents: [{ startBlock: 0, numBlocks: expected.length }],
      },
    ],
  };
  assert.deepEqual(
    await extractPartitionBytes({ url, dataStart: 0, blockSize: 1 }, partition, false, async () =>
      response(zstd),
    ),
    expected,
  );
});

test('Bot sends partition.img only after hash verification', async () => {
  const { DumpModule } = await import('../tgcloud/lib/modules/dump.js');
  const module = new DumpModule();
  const raw = Uint8Array.of(1, 2, 3, 4);
  const partition = {
    name: 'lk',
    size: 4,
    hash: hash(raw),
    operations: [
      {
        type: 0,
        dataOffset: 0,
        dataLength: 4,
        dstExtents: [{ startBlock: 0, numBlocks: 4 }],
      },
    ],
  };
  let sends = 0;
  const ctx = {
    api: {
      sendChatAction: async () => {},
      sendDocument: async (chat, file, options) => {
        sends++;
        assert.equal(chat, 10);
        assert.equal(file.name, 'lk.img');
        assert.deepEqual(file.bytes, raw);
        assert.match(options.caption, /verified/);
        return { message_id: 1, document: { file_id: 'image' } };
      },
    },
  };
  globalThis.testFetch = async () => response(raw);
  try {
    await module.sendExtractedPartition(ctx, { url, dataStart: 0, blockSize: 1 }, partition, 10);
    assert.equal(sends, 1);
    partition.hash = '0'.repeat(64);
    await assert.rejects(
      () => module.sendExtractedPartition(ctx, { url, dataStart: 0, blockSize: 1 }, partition, 10),
      /SHA-256 mismatch/,
    );
    assert.equal(sends, 1);
  } finally {
    delete globalThis.testFetch;
  }
});
