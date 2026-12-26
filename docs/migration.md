# Migration notes

Ported from `DeltaUniverse/DeltaxApp` commit
`5b75d04df5d9b6c933c67579787b6880398251ec` on December 22, 2026.
Upstream code is MIT licensed; see [LICENSE](../LICENSE).

## Included

- Downloader: Instagram, TikTok, and X extractors; direct messages, albums,
  command aliases, reply links, guest media, standard inline results, and link fallback.
- OTA dump: remote ZIP/ZIP64 and payload manifests; partition menus; REPLACE,
  bzip2, XZ, ZERO, and DISCARD operations; gzip uploads; task execution.
- Web: Microlink screenshots with Thum.io fallback, plus owner-only prefix changes.
- Wallpaper: Bing regions, archive days, random selection, and resolutions up to UHD.
- Ping, a rewritten start message, concise paginated help, and simple greetings.

AI and all Cloudflare-specific infrastructure were deliberately excluded at the
user's request. There is no Workers AI binding, Cloudflare D1, Worker request
handler, Hono, grammY runtime dependency, or socket bypass. The Vercel extraction
API was added on December 23, 2026 to move image reconstruction and document
uploads out of tgcloud when configured.

## TypeScript build and provider changes

- `src/` contains the bot source. `npm run build` compiles it for ES2022 and stages only current modules and vendor files under `tgcloud/`. The Node scripts, Vercel adapter, test harness and third-party libraries remain JavaScript. `@grammyjs/types` is a development dependency. The platform SDK declarations describe the subset used by this bot.
- X downloads use FxTwitter and VxTwitter. The former embedded bearer credential and guest API path have been removed. Results depend on the two public providers.
- Private wallpaper browsing uses Telegram's [callback buttons](https://core.telegram.org/bots/api#inlinekeyboardbutton) and [editMessageMedia](https://core.telegram.org/bots/api#editmessagemedia). The router acknowledges taps before fetching the image. Buttons encode a known market, resolution and day index; the archive is relative to the day of the tap.

## Runtime changes

- tgcloud handlers receive Telegram payloads and pass them to the shared router.
- Local API and keyboard adapters preserve the upstream modules' logic while
  making calls through `sdk` using Bot API parameter objects.
- Durable settings use KV; temporary bot metadata uses cache. No hard-coded owner.
- OTA manifests live in SQLite because they can exceed KV's 64 KB value limit.
  Sessions expire after 30 minutes; expired records are removed when saving a session.
- OTA commands and partition buttons enqueue deployed tasks. Tasks run at most
  once and are not retried automatically. Other commands await SDK calls directly.
- With dump API configuration enabled, OTA tasks send the selected partition
  metadata to Vercel, which verifies the raw image before uploading it. The
  generated Node bundle reuses the tgcloud extractor with native fetch.
  API delivery failures never trigger a second local upload.
- The runtime lacks `URL`, `URLSearchParams`, and `atob`. Local parsing, form, and
  base64 adapters replace these browser globals. HTTP bodies use SDK async iterables.
- Gzip uses synchronous, vendored fflate JavaScript instead of browser streams.
  No timers, npm imports, filesystem access, or external sockets are required.
- Standard inline downloads return separate native media results, one per item,
  up to Telegram's 50-result limit. Normal chats receive albums; guest messages
  retain the upstream rich media format.

## Limits

External media and screenshot services can be unavailable or reject a post;
private/deleted content cannot be fetched. These providers have not all been
verified against live posts. Telegram must also be able to fetch returned media.

OTA archives must contain an uncompressed `payload.bin` ZIP member and support
HTTP byte ranges. Partitions have the upstream 128 MiB application limit and are
gzipped above 48 MiB. A compressed file still exceeding 48 MiB is refused.
Incremental operations are refused. Zstandard full-image operations are supported.
Large jobs remain subject to the selected runtime's execution and memory limits,
including Vercel's 60-second function limit. Local fixture tests
are not a guarantee that every real-world OTA fits those limits.

## Vendored libraries

| Library        | Version | Use                                        | License                                   |
| -------------- | ------- | ------------------------------------------ | ----------------------------------------- |
| fflate         | 0.8.2   | Synchronous gzip                           | [MIT](../licenses/fflate-MIT.txt)         |
| url-parse      | 1.5.10  | URL parser, converted to local ES module   | [MIT](../licenses/url-parse-MIT.txt)      |
| querystringify | 2.2.0   | url-parse dependency, ES module adaptation | [MIT](../licenses/querystringify-MIT.txt) |
| requires-port  | 1.0.0   | url-parse dependency, ES module adaptation | [MIT](../licenses/requires-port-MIT.txt)  |
