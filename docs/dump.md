# OTA partition extraction

Command: /dump <partition> <public-ota-zip-url>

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

The request deadline is 30 seconds. Native fetch supports aborting stalled I/O.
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
