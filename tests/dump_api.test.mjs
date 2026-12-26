import './setup.mjs';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { configure, getConfig } from '../tgcloud/lib/config.js';
import { environment } from '../tgcloud/lib/core/environment.js';
import { DumpModule } from '../tgcloud/lib/modules/dump.js';
import { reset } from './sdk.mjs';
import verifyDump from '../tgcloud/tasks/verify_dump.js';

const apiUrl = 'https://deltax-dump.vercel.app/api/dump';
const apiSecret = 'test-secret';
const partition = { name: 'boot', size: 4, hash: 'a'.repeat(64), operations: [] };
const manifest = {
  url: 'https://example.com/ota.zip',
  dataStart: 100,
  totalZipSize: 1000,
  blockSize: 4,
};
const delivered = {
  ok: true,
  fileName: 'boot.img',
  fileId: 'telegram-file',
  messageId: 42,
  caption: 'verified image',
  verification: { verified: true, hash: partition.hash },
};
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
function context() {
  return {
    env: { DUMP_API_URL: apiUrl, DUMP_API_SECRET: apiSecret },
    api: {
      sendChatAction: async () => {},
      sendDocument: async () => assert.fail('API delivery must never upload locally'),
    },
  };
}
beforeEach(reset);

test('dump API configuration validates and clears both settings without returning secrets', async () => {
  await assert.rejects(configure({ dumpApiUrl: apiUrl }), /together/);
  for (const value of [
    'http://example.com/api',
    'https://127.0.0.1/api',
    'https://user:pass@example.com/api',
  ])
    await assert.rejects(configure({ dumpApiUrl: value, dumpApiSecret: apiSecret }));
  for (const value of [
    '',
    ' secret',
    'secret ',
    '\tsecret',
    'secret\t',
    'a\nb',
    'a\rb',
    'a\tb',
    'a\0b',
    'a\x1fb',
    'a\x7fb',
    'caf\u00e9',
    '\u{1f512}',
    'a'.repeat(4097),
    true,
  ])
    await assert.rejects(configure({ dumpApiUrl: apiUrl, dumpApiSecret: value }));
  assert.deepEqual(await getConfig(), {});
  const result = await configure({ dumpApiUrl: apiUrl, dumpApiSecret: apiSecret });
  assert.ok(!JSON.stringify(result).includes(apiSecret));
  assert.equal((await environment()).DUMP_API_SECRET, apiSecret);
  await configure({ greetings: false });
  assert.equal((await getConfig()).dumpApiUrl, apiUrl);
  await assert.rejects(configure({ dumpApiUrl: null }), /together/);
  await configure({ dumpApiUrl: null, dumpApiSecret: null });
  assert.equal((await environment()).DUMP_API_URL, undefined);
});

test('dump secrets round-trip through HTTP headers unchanged', async () => {
  for (const secret of ['with internal spaces', '!~AZaz09+/=_-', 'a'.repeat(4096)]) {
    await configure({ dumpApiUrl: apiUrl, dumpApiSecret: secret });
    assert.equal(new Headers({ 'x-dump-secret': secret }).get('x-dump-secret'), secret);
    assert.equal((await getConfig()).dumpApiSecret, secret);
  }
});

test('dump API sends archive bounds, credentials and reply destination and maps delivery IDs', async () => {
  globalThis.testFetch = async (url, options) => {
    assert.equal(url, apiUrl);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['x-dump-secret'], apiSecret);
    assert.deepEqual(JSON.parse(options.body), {
      ...manifest,
      partition,
      chatId: -10010,
      replyToMessageId: 12,
      downloadedBytes: 0,
    });
    return json(delivered);
  };
  const actual = await new DumpModule().sendExtractedPartition(
    context(),
    manifest,
    partition,
    -10010,
    12,
  );
  assert.deepEqual(actual, {
    fileName: delivered.fileName,
    fileId: delivered.fileId,
    messageId: delivered.messageId,
    caption: delivered.caption,
  });
});

test('API errors and uncertain outcomes never replay or expose credentials', async () => {
  const outcomes = [
    () => json({ ok: false, error: apiSecret }, 401),
    () => json({ ok: false, error: apiSecret }, 502),
    () => json({ ok: false }),
    () => new Response('<html>gateway failure</html>', { status: 504 }),
    () => {
      throw new Error(apiSecret);
    },
    () => json({ ...delivered, fileId: undefined }),
    () => json({ ...delivered, verification: { verified: true, hash: '0'.repeat(64) } }),
  ];
  for (const outcome of outcomes) {
    let requests = 0;
    globalThis.testFetch = async () => {
      requests++;
      return outcome();
    };
    await assert.rejects(
      new DumpModule().sendExtractedPartition(context(), manifest, partition, 10),
      (error) => {
        assert.ok(!error.message.includes(apiSecret));
        return /dump API|Dump API/.test(error.message);
      },
    );
    assert.equal(requests, 1);
  }
});

test('partial configuration refuses extraction without requesting or uploading', async () => {
  globalThis.testFetch = async () => assert.fail('partial configuration must not call the API');
  const ctx = context();
  delete ctx.env.DUMP_API_SECRET;
  await assert.rejects(
    new DumpModule().sendExtractedPartition(ctx, manifest, partition, 10),
    /both/,
  );
});

test('guest delivery reuses file IDs and deletes only the confirmed staging document', async () => {
  globalThis.testFetch = async () => json(delivered);
  const ctx = context();
  ctx.answerGuestQuery = async (result) => {
    assert.equal(result.type, 'document');
    assert.equal(result.document_file_id, delivered.fileId);
  };
  let deletes = 0;
  ctx.api.deleteMessage = async (chatId, messageId) => {
    assert.equal(chatId, 10);
    assert.equal(messageId, delivered.messageId);
    deletes++;
  };
  assert.equal(await new DumpModule().trySendGuestDirect(ctx, manifest, partition, 10), true);
  assert.equal(deletes, 1);
});

test('uncertain guest delivery preserves the private-chat warning without retrying', async () => {
  for (const outcome of [
    () => {
      throw new Error('timeout');
    },
    () => json({ ...delivered, messageId: undefined }),
    () => new Response('gateway failure', { status: 504 }),
    () => json({ ok: false }, 502),
  ]) {
    for (const responseFails of [false, true]) {
      let requests = 0;
      globalThis.testFetch = async () => {
        requests++;
        return outcome();
      };
      const ctx = context();
      ctx.answerGuestQuery = async () => assert.fail('delivery is unconfirmed');
      ctx.api.deleteMessage = async () => assert.fail('keep any delivered document');
      let warning;
      ctx.respond = async (text) => {
        warning = text;
        if (responseFails) throw new Error('query expired');
      };
      assert.equal(await new DumpModule().trySendGuestDirect(ctx, manifest, partition, 10), true);
      assert.equal(requests, 1);
      assert.match(warning, /could not be confirmed|incomplete delivery result/i);
      assert.match(warning, /Check your private chat before trying again/);
      assert.ok(!warning.includes(apiSecret));
    }
  }
});

test('read-only SDK diagnostic checks API identity and invalid requests', async () => {
  assert.deepEqual(await verifyDump(), { configured: false, passed: false });
  await configure({ dumpApiUrl: apiUrl, dumpApiSecret: apiSecret });
  globalThis.testFetch = async (_url, options) => {
    assert.equal(options.headers['x-dump-secret'], apiSecret);
    if (options.method === 'POST') {
      assert.equal(options.body, '{}');
      return json({ ok: false }, 400);
    }
    return json({
      ok: true,
      version: 2,
      botId: 99,
      capabilities: ['sha256', 'dst_extents', 'zstd'],
    });
  };
  assert.equal((await verifyDump()).passed, true);
});

test('failed guest answer keeps the uploaded document and never repeats extraction', async () => {
  let requests = 0;
  globalThis.testFetch = async () => {
    requests++;
    return json(delivered);
  };
  const ctx = context();
  ctx.answerGuestQuery = async () => {
    throw new Error('query expired');
  };
  ctx.api.deleteMessage = async () => assert.fail('keep the private-chat document');
  let fallback;
  ctx.respond = async (text) => {
    fallback = text;
  };
  assert.equal(await new DumpModule().trySendGuestDirect(ctx, manifest, partition, 10), true);
  assert.equal(requests, 1);
  assert.match(fallback, /Sent 1 partition/);
  ctx.respond = async () => {
    throw new Error('also expired');
  };
  assert.equal(await new DumpModule().trySendGuestDirect(ctx, manifest, partition, 10), true);
  assert.equal(requests, 2);
});
