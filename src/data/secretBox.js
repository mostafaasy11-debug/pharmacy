// @ts-check
// Passphrase-based encryption for small secrets (the Gemini API key): PBKDF2-SHA256 -> AES-GCM.
// Protects the key at rest in IndexedDB / backups; the passphrase is never stored.

const ITERATIONS = 250_000;
const enc = new TextEncoder();

/** @param {Uint8Array} bytes */
function toB64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
/** @param {string} b64 */
function fromB64(b64) {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function deriveKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * @param {string} plain
 * @param {string} passphrase
 * @returns {Promise<{ v: 1, iter: number, salt: string, iv: string, ct: string }>}
 */
export async function encryptSecret(plain, passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, ITERATIONS);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plain)));
  return { v: 1, iter: ITERATIONS, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

/**
 * @param {{ v: number, iter: number, salt: string, iv: string, ct: string }} box
 * @param {string} passphrase
 * @returns {Promise<string>} plaintext; rejects on a wrong passphrase or tampered data
 */
export async function decryptSecret(box, passphrase) {
  if (!box || box.v !== 1) throw new Error('UNSUPPORTED_BOX');
  const key = await deriveKey(passphrase, fromB64(box.salt), box.iter || ITERATIONS);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.ct));
  return new TextDecoder().decode(pt);
}
