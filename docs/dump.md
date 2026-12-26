# OTA partition extraction

Command: /dump <partition> <public-ota-zip-url>

## Vercel extraction API

When configured, tgcloud reads the ZIP and payload manifest and stores the
partition menu session. Both direct commands and partition buttons call the
same API delivery method. Vercel reconstructs the selected partition, verifies
its SHA-256 hash, compresses it if needed, and uploads it to Telegram.
Guest replies reuse the returned Telegram file identifier.

The endpoint is `https://deltax-dump.vercel.app/api/dump`. It accepts POST JSON
containing `url`, `totalZipSize`, `dataStart`, `blockSize`, `partition`, `chatId`,
and optional `replyToMessageId` and `downloadedBytes`. The partition includes
its manifest hash and full-image operations with destination extents.
Authenticate with `x-dump-secret`. Success returns `ok`, `version`, `fileName`,
`fileId`, `messageId`, `caption`, and `verification`. Version 2 verifies the
raw image before upload and supports Zstandard.

Vercel needs `BOT_TOKEN` and either `DUMP_API_TGCLOUD_SECRET` or `DUMP_API_SECRET`.
The additional tgcloud secret allows this integration to be configured without
replacing an existing write-only production secret. Authenticated GET on the
same route returns the API version, capabilities, and Telegram bot ID.
The Vercel and tgcloud deployments must use the same Telegram bot.

Build with `npm run build:dump-api`, then deploy the `vercel/` directory to the
existing `deltax-dump` Vercel project. The generated `vercel/api/dump.mjs` bundles
the shared verified extractor with native Node fetch. It is excluded from Git
and must be built before every deployment. The function has a 60-second limit.

Deploy Vercel first, then run `npm run deploy` for tgcloud. Set `dumpApiUrl` and
`dumpApiSecret` together through the authenticated `tasks/configure` CLI task.
The URL must use public HTTPS. The task returns field names without values.
The CLI normally prints its input arguments, so pass configuration through a
tool that suppresses sensitive arguments and output. Do not put the secret in
shell arguments or tracked files.

Run `npx tgcloud run tasks/verify_dump '{}'` after configuration. This checks
authentication, API version, extraction capabilities, matching bot IDs, and
rejection of invalid requests through the real SDK. It sends no chat messages.

Clear both API configuration fields with `null` to restore the verified local
extractor. Partially configured API settings are refused. When the API is
configured, failed calls never fall back to a local upload or automatically
retry delivery. A timeout can occur after Telegram has accepted the document,
so check the chat before submitting the command again.

## Extraction guarantees

Every request requires HTTP 206 and an exact Content-Range; HTTP 200 is refused
before reading its body. Requests are capped at 1 MiB and attempted up to three
times for transient failures. The extractor reads ZIP/ZIP64 metadata, the CrAU
v2 manifest, and only the selected partition operations. Images are assembled
using dst_extents and verified against new_partition_info.hash before upload.
Supported full-image operations: REPLACE, REPLACE_BZ, REPLACE_XZ, ZSTD (17),
ZERO, and DISCARD. Incremental manifests are refused.

Images over 48 MiB are gzip compressed. Compressed files still over that limit
are refused, as are raw images over the 128 MiB memory guard. Production code
uses memory buffers without temporary files. Vendored fzstd 0.1.1 and
js-sha256 0.11.1 include adjacent MIT licenses. js-sha256 has been adapted to
ESM with its Node wrapper and global export paths removed.

## Platform limitations

Each extraction has a 30-second Range-client deadline. Native fetch in Vercel
supports aborting stalled I/O.
The tgcloud runtime has no timers or documented abort/deadline API: deadline
checks occur after each SDK await and body chunk. A stalled SDK await can
therefore exceed the deadline; strict wall-clock timeouts require platform
HTTP API support. Retries run immediately without timers.

URL validation rejects credentials, local/internal names, private/reserved
IPv4 ranges, alternate numeric IP forms, and IPv6 literals. Requests ask for
redirect rejection and validate the final URL. The SDK documents automatic
redirects and provides no DNS pinning/resolved-address inspection. If it
ignores the redirect option, final-URL checks cannot prevent the redirect
request itself. DNS rebinding and strict redirect rejection require platform
network controls.

## Reproduce verification

Local: node scripts/test-ota.mjs <url> lk

Local API and client regression checks run with `npm test`, which also builds
the Vercel bundle before testing it. API tests mock Telegram delivery and cover
hash mismatches, destination extents, Zstandard, gzip limits, authentication,
and uncertain upload responses.

Platform SDK: npx tgcloud run tasks/verify_ota with a JSON object containing
url and partition. This diagnostic reconstructs the image without storing a
file, sending Telegram messages, or deploying changes.

Verified December 22, 2026 with native fetch and the actual platform SDK:

    URL: https://cdnorg.d.miui.com/OS4.0.1.0.XOGMIXM/tanzanite_global-ota_full-OS4.0.1.0.XOGMIXM-user-17.0-c605ff6805.zip
    Archive:             5,909,031,580 bytes
    ZIP + manifest:          287,830 bytes
    lk operation blobs:     799,300 bytes
    Total downloaded:     1,087,130 bytes
    Decoded lk.img:        3,440,640 bytes
    SHA-256: 2ef4615f33a6bdd2308c5ee22719be68adbf51fc15cf88290bcab7bce138e709
    Hash matches new_partition_info.hash: true

Statistics count consumed response body bytes, including partial failed
attempts, and exclude HTTP/TLS overhead. Captions report metadata plus
operation reads for that extraction. These integration checks do not send a
Telegram document.
