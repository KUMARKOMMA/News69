import { scrypt, pbkdf2, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const deriveScrypt = promisify(scrypt);
const derivePbkdf2 = promisify(pbkdf2);

// Verify existing Werkzeug hashes; never accept a plaintext configuration.
export async function verifyPassword(hash, password) {
  if (typeof hash !== 'string' || typeof password !== 'string' || password.length < 1 || password.length > 256) return false;
  const [method, salt, encoded, extra] = hash.trim().split('$');
  if (extra !== undefined || !salt || !encoded || !/^[a-f0-9]+$/i.test(encoded) || encoded.length % 2) throw new Error('Invalid owner password hash');
  const expected = Buffer.from(encoded, 'hex');
  if (expected.length < 16 || expected.length > 128) throw new Error('Invalid owner password hash');
  const parts = method.split(':');
  let actual;
  if (parts[0] === 'scrypt' && parts.length === 4) {
    const [N, r, p] = parts.slice(1).map(Number);
    if (!Number.isInteger(N) || N < 2 || N > 65536 || (N & (N - 1)) || !Number.isInteger(r) || r < 1 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) throw new Error('Invalid owner password hash');
    if (128 * N * r > 128 * 1024 * 1024) throw new Error('Invalid owner password hash');
    actual = await deriveScrypt(password, salt, expected.length, { N, r, p, maxmem: 160 * 1024 * 1024 });
  } else if (parts[0] === 'pbkdf2' && parts.length === 3 && ['sha256', 'sha512'].includes(parts[1])) {
    const iterations = Number(parts[2]);
    if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 3000000) throw new Error('Invalid owner password hash');
    actual = await derivePbkdf2(password, salt, iterations, expected.length, parts[1]);
  } else throw new Error('Invalid owner password hash');
  return timingSafeEqual(actual, expected);
}
