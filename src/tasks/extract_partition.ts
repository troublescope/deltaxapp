import { extractPartition } from '../lib/router.js';
export default async function (input: Parameters<typeof extractPartition>[0]) {
  await extractPartition(input);
}
