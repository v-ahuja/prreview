const encoder = new TextEncoder();
export function base64url(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export function decode64(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export async function hash(value) { return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))); }
async function encryptionKey(value) {
  const bytes = decode64(value);
  if (bytes.length !== 32) throw new Error('SHARING_ENCRYPTION_KEY must contain 32 base64-encoded bytes.');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encrypt(value, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(key), encoder.encode(value));
  return `${base64url(iv)}.${base64url(new Uint8Array(cipher))}`;
}
export async function decrypt(value, key) {
  const [iv, cipher] = value.split('.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode64(iv) }, await encryptionKey(key), decode64(cipher));
  return new TextDecoder().decode(plain);
}
