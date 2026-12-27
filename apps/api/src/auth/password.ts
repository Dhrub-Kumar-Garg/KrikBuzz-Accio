import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const KEY_LENGTH_BYTES = 64;
const SALT_LENGTH_BYTES = 16;
const HASH_PREFIX = 'scrypt';

// Precomputed valid-format hash used to equalize timing when a login email does not exist.
const DUMMY_SALT = '00000000000000000000000000000000';
const DUMMY_HASH_PROMISE = scryptAsync(
  'timing-equalization-placeholder',
  DUMMY_SALT,
  KEY_LENGTH_BYTES,
) as Promise<Buffer>;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SALT_LENGTH_BYTES).toString('hex');
  const derived = (await scryptAsync(password, salt, KEY_LENGTH_BYTES)) as Buffer;
  return `${HASH_PREFIX}$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== HASH_PREFIX) {
    return false;
  }

  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex || expectedHex.length % 2 !== 0) {
    return false;
  }

  let expected: Buffer;
  try {
    expected = Buffer.from(expectedHex, 'hex');
  } catch {
    return false;
  }
  if (expected.length === 0) {
    return false;
  }

  const derived = (await scryptAsync(password, salt, expected.length)) as Buffer;
  if (derived.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(derived, expected);
}

/** Runs an scrypt derivation against a fixed dummy salt so missing emails do not return instantly. */
export async function consumeDummyPasswordCheck(password: string): Promise<void> {
  const expected = await DUMMY_HASH_PROMISE;
  const derived = (await scryptAsync(password, DUMMY_SALT, KEY_LENGTH_BYTES)) as Buffer;
  crypto.timingSafeEqual(derived, expected);
}
