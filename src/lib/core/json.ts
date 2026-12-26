// Read only the fields needed from untrusted, version-dependent provider JSON.
export function field(value: unknown, ...keys: (string | number)[]): unknown {
  for (const key of keys) {
    if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}
export function text(value: unknown, ...keys: (string | number)[]) {
  const result = field(value, ...keys);
  return typeof result === 'string' ? result : undefined;
}
export function count(value: unknown, ...keys: (string | number)[]) {
  const result = field(value, ...keys);
  return typeof result === 'number' && Number.isFinite(result) ? result : undefined;
}
export function list(value: unknown, ...keys: (string | number)[]): unknown[] {
  const result = field(value, ...keys);
  return Array.isArray(result) ? result : [];
}
