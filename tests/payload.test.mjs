import './setup.mjs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decompressBzip2 } from '../tgcloud/lib/utils/extractors/bzip2.js';
import { decompressXz } from '../tgcloud/lib/utils/extractors/xz.js';
import {
  parsePayloadManifest,
  extractPartitionBytes,
  MAX_PARTITION_RAW_BYTES,
  PayloadOpType,
} from '../tgcloud/lib/utils/extractors/payload.js';

// Adapted from upstream's MIT-licensed OTA fixtures.
function encodeVarint(n) {
  const out = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Uint8Array.from(out);
}

function pbBytes(field, bytes) {
  const tag = encodeVarint(field * 8 + 2);
  const len = encodeVarint(bytes.length);
  const res = new Uint8Array(tag.length + len.length + bytes.length);
  res.set(tag, 0);
  res.set(len, tag.length);
  res.set(bytes, tag.length + len.length);
  return res;
}

function pbVarint(field, val) {
  const tag = encodeVarint(field * 8 + 0);
  const v = encodeVarint(val);
  const res = new Uint8Array(tag.length + v.length);
  res.set(tag, 0);
  res.set(v, tag.length);
  return res;
}

function concatBytes(...parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildSyntheticZipWithPayload(payloadBin) {
  const nameBytes = new TextEncoder().encode('payload.bin');
  // Local File Header (30 + nameLen)
  const lfh = new Uint8Array(30 + nameBytes.length);
  const lfhView = new DataView(lfh.buffer);
  lfhView.setUint32(0, 0x04034b50, true);
  lfhView.setUint16(4, 20, true);
  lfhView.setUint16(8, 0, true); // method = STORE (0)
  lfhView.setUint32(18, payloadBin.length, true);
  lfhView.setUint32(22, payloadBin.length, true);
  lfhView.setUint16(26, nameBytes.length, true);
  lfh.set(nameBytes, 30);

  const cdOffset = lfh.length + payloadBin.length;
  // Central Directory File Header (46 + nameLen)
  const cd = new Uint8Array(46 + nameBytes.length);
  const cdView = new DataView(cd.buffer);
  cdView.setUint32(0, 0x02014b50, true);
  cdView.setUint16(4, 20, true);
  cdView.setUint16(6, 20, true);
  cdView.setUint16(10, 0, true); // method = STORE (0)
  cdView.setUint32(20, payloadBin.length, true);
  cdView.setUint32(24, payloadBin.length, true);
  cdView.setUint16(28, nameBytes.length, true);
  cdView.setUint32(42, 0, true); // local header offset = 0
  cd.set(nameBytes, 46);

  // EOCD (22 bytes)
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, 1, true);
  eocdView.setUint16(10, 1, true);
  eocdView.setUint32(12, cd.length, true);
  eocdView.setUint32(16, cdOffset, true);

  return concatBytes(lfh, payloadBin, cd, eocd);
}

// Force ZIP64 directory fields even for a small fixture, including the entry offset.
function makeZip64(zip, commentLength = 0) {
  const originalEocd = new DataView(zip.buffer, zip.byteOffset + zip.length - 22, 22);
  const cdOffset = originalEocd.getUint32(16, true);
  const cdSize = originalEocd.getUint32(12, true);
  const cd = new Uint8Array(cdSize + 28);
  cd.set(zip.subarray(cdOffset, cdOffset + cdSize));
  const view = new DataView(cd.buffer);
  const compressedSize = view.getUint32(20, true);
  const uncompressedSize = view.getUint32(24, true);
  view.setUint32(20, 0xffffffff, true);
  view.setUint32(24, 0xffffffff, true);
  view.setUint32(42, 0xffffffff, true);
  view.setUint16(30, 28, true);
  view.setUint16(cdSize, 1, true);
  view.setUint16(cdSize + 2, 24, true);
  view.setBigUint64(cdSize + 4, BigInt(uncompressedSize), true);
  view.setBigUint64(cdSize + 12, BigInt(compressedSize), true);
  view.setBigUint64(cdSize + 20, 0n, true);
  const record = new Uint8Array(56);
  const rv = new DataView(record.buffer);
  rv.setUint32(0, 0x06064b50, true);
  rv.setBigUint64(4, 44n, true);
  rv.setBigUint64(24, 1n, true);
  rv.setBigUint64(32, 1n, true);
  rv.setBigUint64(40, BigInt(cd.length), true);
  rv.setBigUint64(48, BigInt(cdOffset), true);
  const locator = new Uint8Array(20);
  const lv = new DataView(locator.buffer);
  lv.setUint32(0, 0x07064b50, true);
  lv.setBigUint64(8, BigInt(cdOffset + cd.length), true);
  lv.setUint32(16, 1, true);
  const eocd = zip.slice(-22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(12, 0xffffffff, true);
  ev.setUint32(16, 0xffffffff, true);
  ev.setUint16(20, commentLength, true);
  return concatBytes(
    zip.subarray(0, cdOffset),
    cd,
    record,
    locator,
    eocd,
    new Uint8Array(commentLength),
  );
}

function createRangeFetchMock(archiveBytes, supportRanges = true) {
  return async (_url, init) => {
    const method = init?.method || 'GET';
    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'content-length': String(archiveBytes.length),
          ...(supportRanges ? { 'accept-ranges': 'bytes' } : {}),
        },
      });
    }
    const rangeHeader = init?.headers?.Range || init?.headers?.range;
    if (!supportRanges) {
      return new Response(archiveBytes, { status: 200 });
    }
    const match = String(rangeHeader).match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), archiveBytes.length - 1);
    const slice = archiveBytes.subarray(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'content-range': `bytes ${start}-${end}/${archiveBytes.length}`,
      },
    });
  };
}

const BZ2_SAMPLE = Uint8Array.from([
  66, 90, 104, 57, 49, 65, 89, 38, 83, 89, 29, 220, 235, 113, 0, 0, 11, 157, 128, 96, 0, 16, 0, 36,
  64, 50, 36, 196, 80, 32, 0, 35, 63, 245, 74, 105, 161, 163, 50, 20, 192, 1, 52, 253, 203, 46, 144,
  149, 248, 74, 24, 97, 77, 41, 8, 122, 166, 150, 74, 155, 23, 114, 69, 56, 80, 144, 29, 220, 235,
  113,
]);

const XZ_SAMPLE = Uint8Array.from([
  253, 55, 122, 88, 90, 0, 0, 4, 230, 214, 180, 70, 2, 0, 33, 1, 22, 0, 0, 0, 116, 47, 229, 163,
  224, 0, 59, 0, 27, 93, 0, 36, 25, 73, 152, 111, 16, 13, 26, 202, 174, 58, 196, 67, 71, 166, 56,
  192, 208, 227, 127, 48, 191, 101, 247, 175, 64, 0, 0, 0, 180, 145, 247, 69, 91, 21, 209, 135, 0,
  1, 55, 60, 152, 105, 238, 159, 31, 182, 243, 125, 1, 0, 0, 0, 0, 4, 89, 90,
]);

describe('Deltax App - OTA Payload Range Extractor & Bzip2', () => {
  test('decompressXz decodes standard XZ (LZMA2) stream byte-for-byte', () => {
    const out = decompressXz(XZ_SAMPLE);
    const text = new TextDecoder().decode(out);
    assert.equal(text, 'Hello DeltaxApp XZ! '.repeat(3));
  });
  test('decompressBzip2 decodes standard BZh9 stream byte-for-byte', () => {
    const out = decompressBzip2(BZ2_SAMPLE);
    const text = new TextDecoder().decode(out);
    assert.equal(text, 'Hello DeltaxApp bzip2! '.repeat(3));
  });

  test('decompressBzip2 throws on invalid header', () => {
    assert.throws(() => decompressBzip2(new Uint8Array([1, 2, 3, 4])), /Invalid bzip2 header/);
  });

  test('parsePayloadManifest & extractPartitionBytes extract REPLACE, ZERO, DISCARD, and REPLACE_BZ partitions', async () => {
    const lkRaw = new TextEncoder().encode('LK_IMAGE_DATA_BLOCK');
    const bootPart1 = new TextEncoder().encode('Hello DeltaxApp bzip2! '.repeat(3));
    const bootRawSize = bootPart1.length + 16; // followed by 16 ZERO bytes

    const opLk = concatBytes(
      pbVarint(1, 0), // Android InstallOperation.REPLACE
      pbVarint(2, 0),
      pbVarint(3, lkRaw.length),
      // Source extents must never be interpreted as destination extents.
      pbBytes(4, concatBytes(pbVarint(1, 100), pbVarint(2, 2))),
      pbBytes(6, concatBytes(pbVarint(1, 0), pbVarint(2, lkRaw.length))),
    );
    const partLk = concatBytes(
      pbBytes(1, new TextEncoder().encode('lk')),
      pbBytes(
        7,
        concatBytes(
          pbVarint(1, lkRaw.length),
          pbBytes(2, createHash('sha256').update(lkRaw).digest()),
        ),
      ),
      pbBytes(8, opLk),
    );

    const opBootBz = concatBytes(
      pbVarint(1, 1), // Android InstallOperation.REPLACE_BZ
      pbVarint(2, lkRaw.length),
      pbVarint(3, BZ2_SAMPLE.length),
      pbBytes(6, concatBytes(pbVarint(1, 0), pbVarint(2, bootPart1.length))),
    );
    const opBootZero = concatBytes(
      pbVarint(1, 6), // Android InstallOperation.ZERO
      pbBytes(6, concatBytes(pbVarint(1, bootPart1.length), pbVarint(2, 8))),
    );
    const opBootDiscard = concatBytes(
      pbVarint(1, 7), // Android InstallOperation.DISCARD
      pbBytes(6, concatBytes(pbVarint(1, bootPart1.length + 8), pbVarint(2, 8))),
    );
    const partBoot = concatBytes(
      pbBytes(1, new TextEncoder().encode('boot')),
      pbBytes(
        7,
        concatBytes(
          pbVarint(1, bootRawSize),
          pbBytes(
            2,
            createHash('sha256')
              .update(concatBytes(bootPart1, new Uint8Array(16)))
              .digest(),
          ),
        ),
      ),
      pbBytes(8, opBootBz),
      pbBytes(8, opBootZero),
      pbBytes(8, opBootDiscard),
    );

    const partSystem = concatBytes(
      pbBytes(1, new TextEncoder().encode('system')),
      pbBytes(7, pbVarint(1, MAX_PARTITION_RAW_BYTES + 1024)),
    );

    const manifestBytes = concatBytes(
      pbVarint(3, 1), // byte-sized blocks for this synthetic fixture
      pbVarint(12, 1), // nonzero minor_version is valid for full payloads
      pbBytes(13, partLk),
      pbBytes(13, partBoot),
      pbBytes(13, partSystem),
    );

    const header = new Uint8Array(24);
    header.set([0x43, 0x72, 0x41, 0x55], 0); // CrAU
    const hView = new DataView(header.buffer);
    hView.setUint32(4, 0, true);
    hView.setUint32(8, 2, false); // version = 2 (BE)
    hView.setUint32(12, 0, false);
    hView.setUint32(16, manifestBytes.length, false); // manifestSize (BE)
    hView.setUint32(20, 0, false); // metaSigSize = 0

    const payloadBin = concatBytes(header, manifestBytes, lkRaw, BZ2_SAMPLE);
    const zipBytes = buildSyntheticZipWithPayload(payloadBin);
    const mockFetch = createRangeFetchMock(zipBytes, true);

    const manifest = await parsePayloadManifest('https://example.com/ota.zip', mockFetch);
    assert.equal(manifest.blockSize, 1);
    assert.equal(manifest.incremental, false);
    assert.equal(manifest.partitions.length, 3);

    const lk = manifest.partitions.find((p) => p.name === 'lk');
    const boot = manifest.partitions.find((p) => p.name === 'boot');
    const system = manifest.partitions.find((p) => p.name === 'system');

    const extractedLk = await extractPartitionBytes(manifest, lk, false, mockFetch);
    assert.deepEqual(extractedLk, lkRaw);
    assert.deepEqual(lk.operations[0].dstExtents, [{ startBlock: 0, numBlocks: lkRaw.length }]);
    assert.equal(PayloadOpType.ZERO, 6);
    assert.equal(PayloadOpType.DISCARD, 7);

    // Keep rejecting malformed decoded lengths after correcting the field mapping.
    await assert.rejects(
      () =>
        extractPartitionBytes(
          manifest,
          {
            ...lk,
            operations: [
              {
                ...lk.operations[0],
                dstExtents: [{ startBlock: 0, numBlocks: lkRaw.length + 1 }],
              },
            ],
          },
          false,
          mockFetch,
        ),
      /outside its partition/,
    );

    const extractedBoot = await extractPartitionBytes(manifest, boot, false, mockFetch);
    assert.equal(extractedBoot.length, bootRawSize);
    assert.equal(
      new TextDecoder().decode(extractedBoot.subarray(0, bootPart1.length)),
      'Hello DeltaxApp bzip2! '.repeat(3),
    );
    assert.deepEqual(extractedBoot.subarray(bootPart1.length), new Uint8Array(16));

    // ZIP64 EOCD, ZIP64 entry offset, and maximum-length ZIP comment.
    for (const commentLength of [0, 65535]) {
      const zip64Fetch = createRangeFetchMock(makeZip64(zipBytes, commentLength));
      const zip64Manifest = await parsePayloadManifest('https://example.com/zip64.zip', zip64Fetch);
      assert.deepEqual(
        await extractPartitionBytes(zip64Manifest, zip64Manifest.partitions[0], false, zip64Fetch),
        lkRaw,
      );
    }

    // Gzipped output check
    const gzBoot = await extractPartitionBytes(manifest, boot, true, mockFetch);
    assert.equal(gzBoot[0], 0x1f);
    assert.equal(gzBoot[1], 0x8b);

    // 128 MB guard check
    await assert.rejects(
      () => extractPartitionBytes(manifest, system, true, mockFetch),
      /128 MiB extraction limit/,
    );
  });

  test('parsePayloadManifest throws when server does not support Range requests', async () => {
    const mockFetch = createRangeFetchMock(new Uint8Array(128), false);
    await assert.rejects(
      () => parsePayloadManifest('https://example.com/no-range.zip', mockFetch),
      /must support HTTP Range/,
    );
  });
});
