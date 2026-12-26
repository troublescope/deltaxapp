// Resolve the extractor's SDK fetch import when bundling for Node.
export const fetch = (...args) => globalThis.fetch(...args);
