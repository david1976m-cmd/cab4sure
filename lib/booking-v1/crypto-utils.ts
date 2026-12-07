export function idempotencyKeyFromBytes(bytes: Uint8Array): string {
  if (bytes.length !== 16) {
    throw new Error('Een aanvraagcode vereist precies 128 bits willekeurige data.');
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
