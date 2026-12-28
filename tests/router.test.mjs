import './setup.mjs';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import processMessage from '../tgcloud/tasks/process_message.js';
import { calls, reset, kv, tasks } from './sdk.mjs';
import { handleMessage, handleCallback, registry, parseCommand } from '../tgcloud/lib/router.js';
import { publicUrl, readBytes } from '../tgcloud/lib/core/http.js';
import { configure } from '../tgcloud/lib/config.js';
const message = (text) => ({
  message_id: 1,
  chat: { id: 10, type: 'private' },
  from: { id: 10, first_name: '<Alice>' },
  text,
});
beforeEach(reset);
test('seven active modules, no AI commands', () => {
  assert.equal(registry().length, 7);
  assert.ok(
    !registry()
      .flatMap((m) => m.commands)
      .some((c) => c.command === 'ai'),
  );
});
test('start leads with the product and provides usable keyboard', async () => {
  await handleMessage('message', message('/start'));
  const sent = calls.find((c) => c.method === 'sendMessage');
  assert.match(sent.params.text, /^<b>Delta<\/b>/);
  assert.match(sent.params.text, /<code>\/help<\/code>/);
  assert.equal(sent.params.reply_markup.inline_keyboard[0][0].callback_data, 'help:main');
});
test('help aliases and callback navigation', async () => {
  await handleMessage('message', message('/h wallpaper'));
  assert.match(calls.find((c) => c.method === 'sendMessage').params.text, /wallpaper random jp 4k/);
  await handleCallback({
    id: 'c1',
    from: { id: 10 },
    message: message(''),
    data: 'help:mod:web:1',
  });
  assert.ok(calls.some((c) => c.method === 'answerCallbackQuery'));
  assert.match(calls.find((c) => c.method === 'editMessageText').params.text, /Screenshots/);
});
test('prefix setting requires configured owner and survives a new invocation', async () => {
  await handleMessage('message', message('/setprefix !'));
  assert.equal(await kv.get('settings:prefix'), null);
  await configure({ ownerId: 10 });
  await handleMessage('message', message('/setprefix !'));
  assert.equal(await kv.get('settings:prefix'), '!');
  calls.length = 0;
  await handleMessage('message', message('/ping'));
  assert.ok(!calls.some((c) => c.method === 'sendMessage'));
  await handleMessage('message', message('!help'));
  assert.ok(calls.some((c) => c.method === 'sendMessage'));
});
test('ignores commands addressed to another bot', () => {
  assert.equal(parseCommand('/help@otherbot', '/', 'deltatestbot').ignored, true);
  assert.equal(parseCommand('@deltatestbot /ping', '/', 'deltatestbot').command, 'ping');
});
test('disabled OTA commands and old buttons cannot queue extraction', async () => {
  for (const command of ['/dump', '/ota', '/payload']) {
    await handleMessage('message', message(`${command} https://example.com/ota.zip`));
    assert.match(calls.at(-1).params.text, /Unknown command/);
  }
  await handleCallback({
    id: 'old',
    from: { id: 10 },
    message: message(''),
    data: 'dump:get:abc:boot',
  });
  assert.match(calls.at(-1).params.text, /disabled/);
  assert.ok(!calls.some((c) => c.method === 'enqueue'));
});
test('start, help and guest ZIP replies omit OTA tools', async () => {
  for (const command of ['/start', '/help']) await handleMessage('message', message(command));
  await handleMessage('guest_message', {
    ...message('https://example.com/ota.zip'),
    guest_query_id: 'zip',
  });
  assert.match(calls.at(-1).params.result.input_message_content.message_text, /Delta/);
  assert.doesNotMatch(JSON.stringify(calls), /dump|OTA|partition/i);
});
test('inline help answers once with an article', async () => {
  await handleMessage('inline_query', {
    id: 'q1',
    query: '/help',
    text: '/help',
    from: { id: 10 },
  });
  const answers = calls.filter((c) => c.method === 'answerInlineQuery');
  assert.equal(answers.length, 1);
  assert.equal(answers[0].params.results[0].type, 'article');
});
test('simple group greeting escapes names', async () => {
  await handleMessage('message', {
    ...message(''),
    new_chat_members: [{ id: 11, first_name: '<Bob>' }],
  });
  assert.equal(calls.find((c) => c.method === 'sendMessage').params.text, 'Welcome, &lt;Bob&gt;.');
});
test('rejects private and credential-bearing URLs', () => {
  for (const url of [
    'http://127.0.0.1/a',
    'http://10.1.2.3/a',
    'http://user:pass@example.com',
    'file:///etc/passwd',
  ])
    assert.throws(() => publicUrl(url));
});
test('SDK body adapter enforces byte limit', async () => {
  async function* body() {
    yield new Uint8Array([1, 2]);
    yield new Uint8Array([3]);
  }
  assert.deepEqual(await readBytes(body(), 3), new Uint8Array([1, 2, 3]));
  await assert.rejects(readBytes(body(), 2), /too large/);
});

test('wallpaper arguments reach Bing and photo delivery', async () => {
  let requested;
  globalThis.testFetch = async (url) => {
    requested = new URL(url);
    return new Response(
      JSON.stringify({
        images: [
          {
            urlbase: '/th?id=OHR.Test',
            title: 'A landscape',
            startdate: '20261222',
            copyright: 'Photographer',
          },
        ],
      }),
    );
  };
  await handleMessage('message', message('/wallpaper 2 jp 4k'));
  assert.equal(requested.searchParams.get('mkt'), 'ja-JP');
  assert.equal(requested.searchParams.get('idx'), '2');
  assert.match(calls.find((c) => c.method === 'sendPhoto').params.photo, /_UHD.jpg$/);
});

test('screenshot falls back when the provider fails', async () => {
  globalThis.testFetch = async () => new Response('{}', { status: 503 });
  await handleMessage('message', message('/ss example.com'));
  assert.match(
    calls.find((c) => c.method === 'sendPhoto').params.photo,
    /^https:\/\/image.thum.io\//,
  );
});

function twitterResponse(count) {
  return new Response(
    JSON.stringify({
      tweet: {
        text: 'A post',
        author: { screen_name: 'someone' },
        media: {
          all: Array.from({ length: count }, (_, i) => ({
            type: 'photo',
            url: `https://pbs.twimg.com/media/test${i}.jpg`,
          })),
        },
      },
    }),
  );
}

async function runDownload(msg) {
  await handleMessage('message', msg);
  const queued = calls.filter((c) => c.method === 'enqueue');
  assert.equal(queued.length, 1);
  assert.equal(queued[0].name, 'process_message');
  assert.ok(!calls.some((c) => c.method === 'deleteMessage'));
  await processMessage(queued[0].input);
}

test('downloader deletes progress after sending the album and remaining photo', async () => {
  globalThis.testFetch = async () => twitterResponse(11);
  await runDownload(message('/dl https://x.com/someone/status/123'));
  const downloadCalls = calls.filter((c) => c.method !== 'getMe');
  assert.deepEqual(
    downloadCalls.map((c) => c.method),
    ['sendMessage', 'enqueue', 'sendChatAction', 'sendMediaGroup', 'sendPhoto', 'deleteMessage'],
  );
  const [progress, job, , album, , cleanup] = downloadCalls;
  assert.equal(job.input.progressMessageId, 42);
  assert.equal(progress.params.text, 'Downloading your post…');
  assert.equal(progress.params.reply_parameters.message_id, 1);
  assert.equal(album.params.media.length, 10);
  assert.deepEqual(cleanup.params, { chat_id: 10, message_id: 42 });
});

test('downloader deletes progress after reporting that no media was found', async () => {
  globalThis.testFetch = async () => twitterResponse(0);
  await runDownload(message('https://x.com/someone/status/123'));
  const [error, cleanup] = calls.slice(-2);
  assert.equal(error.method, 'sendMessage');
  assert.match(error.params.text, /Could not download media/);
  assert.equal(cleanup.method, 'deleteMessage');
  assert.deepEqual(cleanup.params, { chat_id: 10, message_id: 42 });
});

test('downloader deletes progress after sending fallback links if upload fails', async () => {
  globalThis.testFetch = async () => twitterResponse(1);
  globalThis.testApi = async (method, params) => {
    if (method === 'sendPhoto') throw new Error('upload failed');
    if (method === 'sendMessage') {
      return { message_id: params.text === 'Downloading your post…' ? 42 : 43 };
    }
  };
  await runDownload(message('/dl https://x.com/someone/status/123'));
  const [fallback, cleanup] = calls.slice(-2);
  assert.equal(fallback.method, 'sendMessage');
  assert.match(fallback.params.text, /Download links/);
  assert.equal(cleanup.method, 'deleteMessage');
  assert.deepEqual(cleanup.params, { chat_id: 10, message_id: 42 });
});

test('queue failure removes only the progress reply and reports the failure', async (t) => {
  t.mock.method(tasks, 'enqueue', async () => {
    throw new Error('queue unavailable');
  });
  await handleMessage('message', message('/dl https://x.com/someone/status/123'));
  const [progress, cleanup, error] = calls.slice(-3);
  assert.equal(progress.params.text, 'Downloading your post…');
  assert.equal(cleanup.method, 'deleteMessage');
  assert.deepEqual(cleanup.params, { chat_id: 10, message_id: 42 });
  assert.match(error.params.text, /Could not queue/);
});

test('failed progress reply still delivers the photo without deleting anything', async () => {
  globalThis.testFetch = async () => twitterResponse(1);
  globalThis.testApi = async (method) => {
    if (method === 'sendMessage') throw new Error('reply failed');
  };
  await runDownload(message('/dl https://x.com/someone/status/123'));
  assert.equal(calls.at(-1).method, 'sendPhoto');
  assert.ok(!calls.some((c) => c.method === 'deleteMessage'));
});

test('inline downloader uses standard results for every media item', async () => {
  globalThis.testFetch = async () => twitterResponse(2);
  await handleMessage('inline_query', {
    id: 'q2',
    query: '/dl https://x.com/someone/status/123',
    text: '/dl https://x.com/someone/status/123',
    from: { id: 10 },
  });
  const results = calls.find((c) => c.method === 'answerInlineQuery').params.results;
  assert.equal(results.length, 2);
  assert.equal(results[0].type, 'photo');
  assert.ok(!results[0].input_message_content?.rich_message);
  assert.ok(!calls.some((c) => c.method === 'sendMessage' || c.method === 'deleteMessage'));
});

test('disabled greetings stay quiet', async () => {
  await configure({ greetings: false });
  await handleMessage('message', {
    ...message(''),
    new_chat_members: [{ id: 11, first_name: 'Bob' }],
  });
  assert.ok(!calls.some((c) => c.method === 'sendMessage'));
});

test('ping replies once, and never reports failed calls as successful latency', async () => {
  await handleMessage('message', message('/ping'));
  assert.equal(calls.filter((c) => c.method === 'sendMessage').length, 1);
  assert.match(calls.at(-1).params.text, /latency: <code>\d+ ms/);
  globalThis.testApi = async (method) => {
    if (method === 'getMe') throw new Error('offline');
  };
  await handleMessage('message', message('/p'));
  assert.match(calls.at(-1).params.text, /request failed/);
});

test('guest downloads never send chat actions into the source chat', async () => {
  globalThis.testFetch = async () => twitterResponse(1);
  await handleMessage('guest_message', {
    ...message('https://x.com/someone/status/123'),
    guest_query_id: 'g',
  });
  assert.equal(calls.at(-1).method, 'answerGuestQuery');
  assert.ok(
    !calls.some((c) => ['sendChatAction', 'sendMessage', 'deleteMessage'].includes(c.method)),
  );
});

test('private wallpaper browsing edits in place, preserves market and size, and reuses metadata', async () => {
  const requests = [];
  globalThis.testFetch = async (url) => {
    const params = new URL(url).searchParams;
    requests.push([params.get('idx'), params.get('mkt')]);
    return Response.json({ images: [{ urlbase: `/th?id=OHR.Day${params.get('idx')}` }] });
  };
  await handleMessage('message', message('/wallpaper jp 1080'));
  const photo = calls.at(-1).params;
  assert.match(photo.photo, /Day0_1920x1080.jpg$/);
  const buttons = (reply) =>
    reply.reply_markup.inline_keyboard.flat().filter((b) => b.callback_data);
  const [older] = buttons(photo);
  assert.equal(buttons(photo).length, 1);
  const tap = (data) =>
    handleCallback({ id: 'wall', message: message(''), from: { id: 10 }, data });
  await tap(older.callback_data);
  assert.equal(calls.at(-1).method, 'editMessageMedia');
  const edit = calls.at(-1).params;
  assert.equal(edit.message_id, 1);
  assert.match(edit.media.media, /Day1_1920x1080.jpg$/);
  await tap(buttons(edit)[1].callback_data);
  assert.deepEqual(requests, [
    ['0', 'ja-JP'],
    ['1', 'ja-JP'],
  ]);
  assert.match(calls.at(-1).params.media.media, /Day0_1920x1080.jpg$/);
  await tap('wall:ja-JP:1080:7');
  assert.equal(buttons(calls.at(-1).params).length, 1);
});

test('wallpaper callbacks reject invalid inputs and shared chats before fetching', async () => {
  let requests = 0;
  globalThis.testFetch = async () => {
    requests++;
    throw new Error('unexpected');
  };
  for (const [data, type] of [
    ['wall:uk:1080:1', 'private'],
    ['wall:en-US:constructor:1', 'private'],
    ['wall:en-US:1080:8', 'private'],
    ['wall:en-US:1080:1', 'group'],
  ]) {
    await handleCallback({
      id: 'wall',
      data,
      from: { id: 10 },
      message: { ...message(''), chat: { id: 10, type } },
    });
  }
  assert.equal(requests, 0);
  assert.equal(calls.filter((c) => c.method === 'answerCallbackQuery').length, 4);
});

test('Instagram reads carousel media and captions from embedded data', async () => {
  const media = {
    caption: { text: 'Cats & dogs' },
    user: { username: 'pets' },
    like_count: 3,
    carousel_media: [
      { display_uri: 'https://example.com/cat.jpg' },
      { video_url: 'https://example.com/dog.mp4' },
    ],
  };
  globalThis.testFetch = async () =>
    new Response(`<script>${JSON.stringify({ nested: { xig_polaris_media: media } })}</script>`);
  await runDownload(message('/dl https://www.instagram.com/p/ABC/'));
  const group = calls.find((c) => c.method === 'sendMediaGroup').params.media;
  assert.deepEqual(
    group.map((i) => i.type),
    ['photo', 'video'],
  );
  assert.match(group[0].caption, /Cats &amp; dogs/);
});

test('TikTok selects the high definition video from a linked caption', async () => {
  globalThis.testFetch = async () =>
    Response.json({ code: 0, data: { title: 'Video', hdplay: '/test.mp4', play: '/low.mp4' } });
  const { text, ...msg } = message('/dl post');
  await runDownload({
    ...msg,
    caption: text,
    caption_entities: [
      {
        type: 'text_link',
        offset: 4,
        length: 4,
        url: 'https://www.tiktok.com/@foo/video/1234567890123456789',
      },
    ],
  });
  const [video, cleanup] = calls.slice(-2);
  assert.equal(video.method, 'sendVideo');
  assert.equal(video.params.video, 'https://www.tikwm.com/test.mp4');
  assert.equal(cleanup.method, 'deleteMessage');
});

test('X picks the highest bitrate MP4 and ignores incompatible formats', async () => {
  globalThis.testFetch = async () =>
    Response.json({
      tweet: {
        media: {
          all: [
            {
              type: 'video',
              variants: [
                { url: 'https://example.com/low', bitrate: 1, content_type: 'video/mp4' },
                { url: 'https://example.com/high', bitrate: 10, content_type: 'video/mp4' },
                {
                  url: 'https://example.com/playlist',
                  bitrate: 20,
                  content_type: 'application/x-mpegURL',
                },
              ],
            },
          ],
        },
      },
    });
  await runDownload(message('/dl https://x.com/foo/status/123'));
  assert.equal(
    calls.find((c) => c.method === 'sendVideo').params.video,
    'https://example.com/high',
  );
});

test('X fails over directly to the second public media provider', async () => {
  const hosts = [];
  globalThis.testFetch = async (url) => {
    hosts.push(new URL(url).hostname);
    return hosts.length === 1
      ? new Response('', { status: 503 })
      : Response.json({ mediaURLs: ['https://example.com/image.jpg'] });
  };
  await runDownload(message('/dl https://x.com/foo/status/123'));
  assert.deepEqual(hosts, ['api.fxtwitter.com', 'api.vxtwitter.com']);
  assert.equal(
    calls.find((c) => c.method === 'sendPhoto').params.photo,
    'https://example.com/image.jpg',
  );
});

test('non-text updates avoid bot lookup and ignored inline commands get an empty answer', async () => {
  await handleMessage('message', message(''));
  assert.equal(calls.length, 0);
  await handleMessage('inline_query', {
    id: 'q',
    from: { id: 10 },
    query: '/ping@otherbot',
    text: '/ping@otherbot',
  });
  assert.equal(calls.at(-1).method, 'answerInlineQuery');
  assert.deepEqual(calls.at(-1).params.results, []);
});

test('media helpers respect the caption budget at emoji boundaries and reject zero chunks', async () => {
  const { truncateCaption, chunkMediaItems } = await import('../tgcloud/lib/utils/media.js');
  assert.equal(truncateCaption('a😀12345', 5), 'a...');
  assert.equal(truncateCaption('abcdef', 5, 5), '');
  assert.throws(() => chunkMediaItems([1], 0), RangeError);
});
