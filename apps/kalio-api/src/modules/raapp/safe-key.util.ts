/** Names an RA-App may not use as a target: writing through them would change the server's own objects. */
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isUnsafeKey(key: string): boolean {
  return UNSAFE_KEYS.has(key);
}

export function assertSafeKeys(...keys: string[]): void {
  const unsafe = keys.find(isUnsafeKey);
  if (unsafe) throw new Error(`"${unsafe}" cannot be used as a target name in an RA-App`);
}
