import bcrypt from 'bcryptjs';

const BCRYPT_SALT_ROUNDS = 10;

// Valid bcrypt hash generated from a random placeholder so missing-email logins perform a real compare.
const DUMMY_HASH_PROMISE = bcrypt.hash('timing-equalization-placeholder', BCRYPT_SALT_ROUNDS);

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_SALT_ROUNDS);
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash.startsWith('$2a$') && !storedHash.startsWith('$2b$')) {
    return false;
  }
  return bcrypt.compare(password, storedHash);
}

/** Runs a bcrypt compare against a fixed dummy hash so missing emails do not return instantly. */
export async function consumeDummyPasswordCheck(password: string): Promise<void> {
  const dummyHash = await DUMMY_HASH_PROMISE;
  await bcrypt.compare(password, dummyHash);
}
