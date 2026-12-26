type RangeFetch = typeof fetch & { rangeClient?: ReturnType<typeof createRangeClient> };
export type Partition = ReturnType<typeof parsePartitionUpdate> & {
  verification?: { hash: string; verified: true; downloadedBytes: number };
};
export type Manifest = Awaited<ReturnType<typeof parsePayloadManifest>>;
import { gzipSync } from '../../vendor/fflate.js';
import { fetch, publicUrl } from '../../core/http.js';
import { createRangeClient, RANGE_CHUNK_BYTES } from './range.js';
import { decompress as decompressZstd } from '../../vendor/fzstd.js';
import { sha256 } from '../../vendor/sha256.js';
/**
 * Copyright (c) 2026 Deltax App
 * Licensed under the MIT License.
 * See LICENSE in the project root for license information.
 */

import { decompressBzip2 } from './bzip2.js';
import { decompressXz } from './xz.js';

export const MAX_PARTITION_RAW_BYTES = 128 * 1024 * 1024; // Application extraction guard
export const TELEGRAM_RAW_LIMIT_BYTES = 48 * 1024 * 1024; // 48 MB raw -> gzip above this

export const PayloadOpType = {
  REPLACE: 0,
  REPLACE_BZ: 1,
  MOVE: 2,
  BSDIFF: 3,
  SOURCE_COPY: 4,
  SOURCE_BSDIFF: 5,
  REPLACE_XZ: 8,
  ZERO: 6,
  DISCARD: 7,
  ZSTD: 17,
};

function readUint16LE(buf: Uint8Array, offset: number) {
  return buf[offset] | (buf[offset + 1] << 8);
}

function readUint32LE(buf: Uint8Array, offset: number) {
  return (
    (buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16) | (buf[offset + 3] << 24)) >>> 0
  );
}

function readUint64LE(buf: Uint8Array, offset: number) {
  const lo = readUint32LE(buf, offset);
  const hi = readUint32LE(buf, offset + 4);
  return hi * 0x100000000 + lo;
}

function readUint32BE(buf: Uint8Array, offset: number) {
  return (
    ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0
  );
}

function readUint64BE(buf: Uint8Array, offset: number) {
  const hi = readUint32BE(buf, offset);
  const lo = readUint32BE(buf, offset + 4);
  return hi * 0x100000000 + lo;
}

/**
 * Fetches an inclusive byte range [start, end] from a URL.
 */
export async function fetchRange(
  url: string,
  start: number,
  end: number,
  fetchImpl: RangeFetch = fetch,
) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start)
    throw new Error('Invalid byte range.');
  const client = fetchImpl.rangeClient || createRangeClient(fetchImpl);
  const output = new Uint8Array(end - start + 1);
  for (let offset = start; offset <= end; offset += RANGE_CHUNK_BYTES) {
    const limit = Math.min(end, offset + RANGE_CHUNK_BYTES - 1);
    output.set((await client.request(url, offset, limit)).bytes, offset - start);
  }
  return output;
}

export async function probeRemoteZip(url: string, fetchImpl: RangeFetch = fetch) {
  const client = fetchImpl.rangeClient || createRangeClient(fetchImpl);
  const { totalSize } = await client.request(url, 0, 0);
  if (!Number.isSafeInteger(totalSize) || totalSize < 22) throw new Error('Invalid ZIP size.');
  return { totalSize };
}

/**
 * Locates `payload.bin` inside a remote ZIP / ZIP64 archive using HTTP Range requests.
 */
export async function findPayloadOffset(url: string, fetchImpl: RangeFetch = fetch) {
  const { totalSize } = await probeRemoteZip(url, fetchImpl);
  const tailSize = Math.min(22 + 65535, totalSize);
  const tailStart = totalSize - tailSize;
  const tail = await fetchRange(url, tailStart, totalSize - 1, fetchImpl);

  let eocdIdx = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (
      readUint32LE(tail, i) === 0x06054b50 &&
      i + 22 + readUint16LE(tail, i + 20) === tail.length
    ) {
      eocdIdx = i;
      break;
    }
  }
  if (eocdIdx === -1) {
    throw new Error('Invalid ZIP archive: EOCD signature not found');
  }

  if (readUint16LE(tail, eocdIdx + 4) || readUint16LE(tail, eocdIdx + 6))
    throw new Error('Multi-disk ZIP archives are unsupported.');
  let cdSize = readUint32LE(tail, eocdIdx + 12);
  let cdOffset = readUint32LE(tail, eocdIdx + 16);

  // Check for ZIP64 EOCD Locator (PK\x06\x07)
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorOffset = tailStart + eocdIdx - 20;
    if (locatorOffset < 0) throw new Error('Missing ZIP64 locator.');
    const locator =
      eocdIdx >= 20
        ? tail.subarray(eocdIdx - 20, eocdIdx)
        : await fetchRange(url, locatorOffset, locatorOffset + 19, fetchImpl);
    if (
      readUint32LE(locator, 0) !== 0x07064b50 ||
      readUint32LE(locator, 4) !== 0 ||
      readUint32LE(locator, 16) !== 1
    )
      throw new Error('Missing ZIP64 locator.');
    const z64EocdOffset = readUint64LE(locator, 8);
    if (
      !Number.isSafeInteger(z64EocdOffset) ||
      z64EocdOffset < 0 ||
      z64EocdOffset + 56 > locatorOffset
    )
      throw new Error('Invalid ZIP64 record offset.');
    const z64Eocd = await fetchRange(url, z64EocdOffset, z64EocdOffset + 55, fetchImpl);
    if (z64Eocd[0] !== 0x50 || z64Eocd[1] !== 0x4b || z64Eocd[2] !== 0x06 || z64Eocd[3] !== 0x06) {
      throw new Error('Invalid ZIP64 EOCD signature');
    }
    if (readUint32LE(z64Eocd, 16) || readUint32LE(z64Eocd, 20))
      throw new Error('Multi-disk ZIP64 archives are unsupported.');
    cdSize = readUint64LE(z64Eocd, 40);
    cdOffset = readUint64LE(z64Eocd, 48);
  }

  if (
    !Number.isSafeInteger(cdSize) ||
    !Number.isSafeInteger(cdOffset) ||
    cdSize <= 0 ||
    cdOffset < 0 ||
    cdOffset + cdSize > totalSize ||
    cdSize > 4 * 1024 * 1024
  ) {
    throw new Error(`Central Directory too large (${cdSize} bytes)`);
  }

  const cd = await fetchRange(url, cdOffset, cdOffset + cdSize - 1, fetchImpl);
  const decoder = new TextDecoder();
  let pos = 0;
  let payloadLfhOffset = null;

  while (pos + 46 <= cd.length) {
    if (cd[pos] !== 0x50 || cd[pos + 1] !== 0x4b || cd[pos + 2] !== 0x01 || cd[pos + 3] !== 0x02) {
      break;
    }
    const compMethod = readUint16LE(cd, pos + 10);
    const compSize32 = readUint32LE(cd, pos + 20);
    const uncompSize32 = readUint32LE(cd, pos + 24);
    const nameLen = readUint16LE(cd, pos + 28);
    const extraLen = readUint16LE(cd, pos + 30);
    const commentLen = readUint16LE(cd, pos + 32);
    const relOffset32 = readUint32LE(cd, pos + 42);

    if (pos + 46 + nameLen + extraLen + commentLen > cd.length)
      throw new Error('Truncated ZIP directory.');
    const name = decoder.decode(cd.subarray(pos + 46, pos + 46 + nameLen));
    if (name === 'payload.bin' || name.endsWith('/payload.bin')) {
      if (readUint16LE(cd, pos + 8) & 1) throw new Error('Encrypted ZIP entries are unsupported.');
      if (compMethod !== 0) {
        throw new Error(
          `payload.bin is compressed (method ${compMethod}); only STORE (0) is supported`,
        );
      }

      let offset = relOffset32;
      if (relOffset32 === 0xffffffff) {
        const extra = cd.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
        let epos = 0;
        while (epos + 4 <= extra.length) {
          const eid = readUint16LE(extra, epos);
          const esz = readUint16LE(extra, epos + 2);
          if (eid === 0x0001) {
            let fieldPos = epos + 4;
            if (uncompSize32 === 0xffffffff) fieldPos += 8;
            if (compSize32 === 0xffffffff) fieldPos += 8;
            if (fieldPos + 8 > epos + 4 + esz || fieldPos + 8 > extra.length)
              throw new Error('Invalid ZIP64 extra field.');
            offset = readUint64LE(extra, fieldPos);
            break;
          }
          epos += 4 + esz;
        }
      }
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset + 30 > totalSize ||
        offset === 0xffffffff
      )
        throw new Error('Invalid payload ZIP offset.');
      payloadLfhOffset = offset;
      break;
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }

  if (payloadLfhOffset === null) {
    throw new Error('payload.bin not found inside OTA ZIP');
  }

  const lfh = await fetchRange(url, payloadLfhOffset, payloadLfhOffset + 29, fetchImpl);
  if (lfh[0] !== 0x50 || lfh[1] !== 0x4b || lfh[2] !== 0x03 || lfh[3] !== 0x04) {
    throw new Error('Invalid ZIP Local File Header for payload.bin');
  }
  const lfhNameLen = readUint16LE(lfh, 26);
  const lfhExtraLen = readUint16LE(lfh, 28);
  const payloadStart = payloadLfhOffset + 30 + lfhNameLen + lfhExtraLen;

  if (payloadStart + 24 > cdOffset) throw new Error('Invalid payload local header lengths.');
  return { totalZipSize: totalSize, payloadStart };
}

// --- Lightweight Protobuf Wire Parser for DeltaArchiveManifest ---

function readVarint(buf: Uint8Array, pos: number) {
  let result = 0;
  let multiplier = 1;
  let i = pos;
  while (i < buf.length) {
    const byte = buf[i++];
    result += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(result)) throw new Error('Unsafe protobuf integer.');
      return [result, i];
    }
    multiplier *= 128;
    if (i - pos >= 10) throw new Error('Invalid protobuf varint.');
  }
  throw new Error('Truncated protobuf varint');
}

function* iterProtoFields(buf: Uint8Array) {
  let i = 0;
  while (i < buf.length) {
    const [tag, nextPos] = readVarint(buf, i);
    i = nextPos;
    const field = Math.floor(tag / 8);
    if (!field) throw new Error('Invalid protobuf field.');
    const wireType = tag & 7;
    if (wireType === 0) {
      const [val, afterVal] = readVarint(buf, i);
      i = afterVal;
      yield { field, wireType, value: val };
    } else if (wireType === 2) {
      const [len, afterLen] = readVarint(buf, i);
      i = afterLen;
      if (len > buf.length - i) throw new Error('Truncated protobuf field.');
      yield { field, wireType, value: buf.subarray(i, i + len) };
      i += len;
    } else if (wireType === 1) {
      if (i + 8 > buf.length) throw new Error('Truncated protobuf field.');
      yield { field, wireType, value: buf.subarray(i, i + 8) };
      i += 8;
    } else if (wireType === 5) {
      if (i + 4 > buf.length) throw new Error('Truncated protobuf field.');
      yield { field, wireType, value: buf.subarray(i, i + 4) };
      i += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType ${wireType}`);
    }
  }
}

function parseExtent(buf: Uint8Array) {
  let startBlock = 0;
  let numBlocks = 0;
  for (const f of iterProtoFields(buf)) {
    if (f.field === 1 && typeof f.value === 'number') startBlock = f.value;
    else if (f.field === 2 && typeof f.value === 'number') numBlocks = f.value;
  }
  return { startBlock, numBlocks };
}

function parseInstallOp(buf: Uint8Array) {
  let type = 0;
  let dataOffset = 0;
  let dataLength = 0;
  const dstExtents = [];

  for (const f of iterProtoFields(buf)) {
    if (f.field === 1 && typeof f.value === 'number') type = f.value;
    else if (f.field === 2 && typeof f.value === 'number') dataOffset = f.value;
    else if (f.field === 3 && typeof f.value === 'number') dataLength = f.value;
    // InstallOperation field 4 is src_extents; dst_extents is field 6.
    else if (f.field === 6 && f.value instanceof Uint8Array) {
      dstExtents.push(parseExtent(f.value));
    }
  }
  return { type, dataOffset, dataLength, dstExtents };
}

function parsePartitionUpdate(buf: Uint8Array, textDecoder: TextDecoder) {
  let name = '';
  let size = 0;
  let hash = '';
  let incremental = false;
  const operations = [];
  let compressedBytes = 0;

  for (const f of iterProtoFields(buf)) {
    if (f.field === 1 && f.value instanceof Uint8Array) {
      name = textDecoder.decode(f.value);
    } else if (f.field === 6) {
      incremental = true;
    } else if (f.field === 7 && f.value instanceof Uint8Array) {
      for (const nf of iterProtoFields(f.value)) {
        if (nf.field === 1 && typeof nf.value === 'number') {
          size = nf.value;
        } else if (nf.field === 2 && nf.value instanceof Uint8Array) {
          hash = Array.from(nf.value, (b) => b.toString(16).padStart(2, '0')).join('');
        }
      }
    } else if (f.field === 8 && f.value instanceof Uint8Array) {
      const op = parseInstallOp(f.value);
      operations.push(op);
      compressedBytes += op.dataLength;
    }
  }

  return { name, size, hash, incremental, operations, compressedBytes };
}

/**
 * Parses the CrAU v2 header and DeltaArchiveManifest from a remote payload.bin.
 */
export async function parsePayloadManifest(url: string, fetchImpl: RangeFetch = fetch) {
  url = publicUrl(url);
  const stats = { downloadedBytes: 0 };
  const rangeClient = createRangeClient(fetchImpl, stats);
  const originalFetch = fetchImpl;
  const rangedFetch = (...args: Parameters<typeof fetch>) => originalFetch(...args);
  rangedFetch.rangeClient = rangeClient;
  fetchImpl = rangedFetch;
  const { totalZipSize, payloadStart } = await findPayloadOffset(url, fetchImpl);
  const header = await fetchRange(url, payloadStart, payloadStart + 23, fetchImpl);

  const magic = String.fromCharCode(header[0], header[1], header[2], header[3]);
  if (magic !== 'CrAU') {
    throw new Error(`Invalid payload magic: ${magic} (expected CrAU)`);
  }

  const version = readUint64BE(header, 4);
  if (version !== 2) {
    throw new Error(`Unsupported payload version: ${version} (expected 2)`);
  }

  const manifestSize = readUint64BE(header, 12);
  const metaSigSize = readUint32BE(header, 20);
  if (
    !Number.isSafeInteger(manifestSize) ||
    manifestSize <= 0 ||
    payloadStart + 24 + manifestSize + metaSigSize > totalZipSize ||
    manifestSize > 8 * 1024 * 1024
  ) {
    throw new Error(`Manifest too large (${manifestSize} bytes)`);
  }

  const manifestBuf = await fetchRange(
    url,
    payloadStart + 24,
    payloadStart + 24 + manifestSize - 1,
    fetchImpl,
  );

  const textDecoder = new TextDecoder();
  let blockSize = 4096;
  const partitions: Partition[] = [];

  for (const f of iterProtoFields(manifestBuf)) {
    if (f.field === 3 && typeof f.value === 'number') {
      blockSize = f.value;
    } else if (f.field === 13 && f.value instanceof Uint8Array) {
      partitions.push(parsePartitionUpdate(f.value, textDecoder));
    }
  }

  if (!Number.isSafeInteger(blockSize) || blockSize <= 0)
    throw new Error('Invalid OTA block size.');
  const dataStart = payloadStart + 24 + manifestSize + metaSigSize;

  return {
    url,
    totalZipSize,
    payloadStart,
    dataStart,
    blockSize,
    downloadedBytes: stats.downloadedBytes,
    // Payload minor_version identifies the manifest format, not whether the
    // OTA is incremental. Incremental status is tracked per partition update.
    incremental: false,
    partitions,
  };
}

/**
 * Streams a single partition's decoded raw image bytes sequentially.
 */
export async function* streamPartition(
  url: string,
  dataStart: number,
  partition: Partition,
  blockSize: number,
  fetchImpl: RangeFetch = fetch,
) {
  if (
    partition.incremental ||
    partition.operations.some((op) => ![0, 1, 6, 7, 8, 17].includes(op.type))
  )
    throw new Error('Incremental or unsupported OTA. Only full OTA images can be extracted.');
  for (const op of partition.operations) {
    const expected = op.dstExtents.reduce(
      (total, extent) => total + extent.numBlocks * blockSize,
      0,
    );
    if (!Number.isSafeInteger(expected) || expected <= 0 || expected > MAX_PARTITION_RAW_BYTES)
      throw new Error('Invalid OTA operation size.');
    let chunk;
    if (op.type === PayloadOpType.ZERO || op.type === PayloadOpType.DISCARD)
      chunk = new Uint8Array(expected);
    else {
      if (!op.dataLength) throw new Error('Payload operation has no data.');
      const raw = await fetchRange(
        url,
        dataStart + op.dataOffset,
        dataStart + op.dataOffset + op.dataLength - 1,
        fetchImpl,
      );
      if (op.type === PayloadOpType.REPLACE) chunk = raw;
      else if (op.type === PayloadOpType.REPLACE_BZ) chunk = decompressBzip2(raw);
      else if (op.type === PayloadOpType.REPLACE_XZ) chunk = decompressXz(raw);
      else if (op.type === PayloadOpType.ZSTD) chunk = decompressZstd(raw);
      else throw new Error('Only full OTA operations are supported.');
    }
    if (chunk.length !== expected) throw new Error('Decoded OTA operation has an unexpected size.');
    yield { bytes: chunk, extents: op.dstExtents };
  }
}

export async function extractPartitionBytes(
  manifest: Manifest,
  partition: Partition,
  gzipCompress: boolean,
  fetchImpl: RangeFetch = fetch,
) {
  delete partition.verification;
  if (
    manifest.incremental ||
    partition.incremental ||
    partition.operations.some((op) => ![0, 1, 6, 7, 8, 17].includes(op.type))
  )
    throw new Error('Incremental or unsupported OTA. Only full OTA images can be extracted.');
  if (
    !Number.isSafeInteger(partition.size) ||
    partition.size < 0 ||
    partition.size > MAX_PARTITION_RAW_BYTES
  ) {
    throw new Error('Partition exceeds the 128 MiB extraction limit.');
  }
  if (!/^[a-f0-9]{64}$/.test(partition.hash || ''))
    throw new Error('OTA partition is missing its SHA-256 hash.');
  const stats = {
    downloadedBytes: manifest.downloadedBytes || 0,
    totalSize: manifest.totalZipSize,
  };
  const client = createRangeClient(fetchImpl, stats);
  const rangedFetch = (...args: Parameters<typeof fetch>) => fetchImpl(...args);
  rangedFetch.rangeClient = client;
  const intervals = [];
  for (const op of partition.operations) {
    if (
      !Number.isSafeInteger(op.dataOffset) ||
      op.dataOffset < 0 ||
      !Number.isSafeInteger(op.dataLength) ||
      op.dataLength < 0 ||
      op.dataLength > MAX_PARTITION_RAW_BYTES ||
      (manifest.totalZipSize &&
        manifest.dataStart + op.dataOffset + op.dataLength > manifest.totalZipSize)
    )
      throw new Error('Invalid OTA operation data range.');
    for (const extent of op.dstExtents) {
      const start = extent.startBlock * manifest.blockSize;
      const end = start + extent.numBlocks * manifest.blockSize;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start ||
        end > partition.size
      )
        throw new Error('OTA extent is outside its partition.');
      intervals.push([start, end]);
    }
  }
  intervals.sort((a, b) => a[0] - b[0]);
  let covered = 0;
  for (const [start, end] of intervals) {
    if (start !== covered) throw new Error('OTA partition has overlapping or missing extents.');
    covered = end;
  }
  if (covered !== partition.size) throw new Error('OTA partition is incomplete.');
  const output = new Uint8Array(partition.size);
  let written = 0;
  for await (const { bytes, extents } of streamPartition(
    manifest.url,
    manifest.dataStart,
    partition,
    manifest.blockSize,
    rangedFetch,
  )) {
    let offset = 0;
    for (const extent of extents) {
      const position = extent.startBlock * manifest.blockSize;
      const size = extent.numBlocks * manifest.blockSize;
      if (position < 0 || position + size > output.length)
        throw new Error('OTA extent is outside its partition.');
      output.set(bytes.subarray(offset, offset + size), position);
      offset += size;
      written += size;
    }
  }
  if (written !== partition.size) throw new Error('OTA partition is incomplete.');
  const hash = sha256(output);
  if (hash !== partition.hash)
    throw new Error('SHA-256 mismatch: expected ' + partition.hash + ', got ' + hash);
  partition.verification = { hash, verified: true, downloadedBytes: stats.downloadedBytes };
  return gzipCompress ? gzipSync(output) : output;
}
