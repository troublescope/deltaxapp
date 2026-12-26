import { parsePayloadManifest, MAX_PARTITION_RAW_BYTES } from '../lib/utils/extractors/payload.js';

// Parse only the ranged ZIP directory and OTA manifest; no partition data is downloaded.
export default async function ({ url }: { url: unknown }) {
  if (typeof url !== 'string' || url.length > 2048) throw new Error('Provide one OTA ZIP URL.');
  const manifest = await parsePayloadManifest(url);
  return {
    archiveBytes: manifest.totalZipSize,
    payloadOffset: manifest.payloadStart,
    manifestBytes: manifest.dataStart - manifest.payloadStart - 24,
    blockSize: manifest.blockSize,
    partitions: manifest.partitions.map(({ name, size, hash, incremental, operations }) => ({
      name,
      size,
      supported:
        !manifest.incremental &&
        !incremental &&
        /^[a-f0-9]{64}$/.test(hash || '') &&
        size <= MAX_PARTITION_RAW_BYTES &&
        operations.every((op) => [0, 1, 6, 7, 8, 17].includes(op.type)),
      operationTypes: [...new Set(operations.map((op) => op.type))],
    })),
  };
}
