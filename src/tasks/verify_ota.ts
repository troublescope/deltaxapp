import { parsePayloadManifest, extractPartitionBytes } from '../lib/utils/extractors/payload.js';

// Read-only diagnostic: exercises the same SDK Range and hash path as /dump,
// without sending Telegram messages or storing an image.
export default async function ({
  url,
  partition: name = 'lk',
}: {
  url: string;
  partition?: string;
}) {
  const manifest = await parsePayloadManifest(url);
  const partition = manifest.partitions.find((part) => part.name === name);
  if (!partition)
    throw new Error(
      'Available partitions: ' + manifest.partitions.map((part) => part.name).join(', '),
    );
  const image = await extractPartitionBytes(manifest, partition, false);
  return {
    partition: name,
    imageBytes: image.length,
    archiveBytes: manifest.totalZipSize,
    metadataDownloadedBytes: manifest.downloadedBytes,
    operationDownloadedBytes: partition.compressedBytes,
    ...partition.verification,
  };
}
