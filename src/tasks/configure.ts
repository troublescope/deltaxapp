import { configure } from '../lib/config.js';
export default async function (input: Record<string, unknown>) {
  return configure(input);
}
