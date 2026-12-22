// Local integration test. Uses the production extractor with native fetch.
// No archive or image is written to disk.
import '../tests/setup.mjs';
import {
  parsePayloadManifest,
  extractPartitionBytes,
} from '../tgcloud/lib/utils/extractors/payload.js';
const [url, name = 'lk'] = process.argv.slice(2);
if (!url) throw new Error('Usage: node scripts/test-ota.mjs <public-ota-zip-url> [partition]');
const manifest = await parsePayloadManifest(url, fetch);
const partition = manifest.partitions.find((p) => p.name === name);
if (!partition)
  throw new Error('Available partitions: ' + manifest.partitions.map((p) => p.name).join(', '));
const image = await extractPartitionBytes(manifest, partition, false, fetch);
console.log(
  JSON.stringify(
    {
      partition: name,
      imageBytes: image.length,
      archiveBytes: manifest.totalZipSize,
      metadataDownloadedBytes: manifest.downloadedBytes,
      operationDownloadedBytes: partition.compressedBytes,
      ...partition.verification,
    },
    null,
    2,
  ),
);
