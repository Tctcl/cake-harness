import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

const USER_KEY_SALT = Buffer.from('cake-v2-user-key-v1', 'utf8');
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Derives a 32-byte per-user encryption key from the Hub master key via HKDF-SHA256.
 */
export function deriveUserKey(masterKey: Buffer, userId: string): Buffer {
  if (masterKey.length !== 32) {
    throw new Error('Master key must be exactly 32 bytes.');
  }
  if (!userId) {
    throw new Error('userId is required to derive user key.');
  }
  const derived = crypto.hkdfSync(
    'sha256',
    masterKey,
    USER_KEY_SALT,
    Buffer.from(userId, 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

/**
 * Encrypts a secret for a specific user using AES-256-GCM with a random 12-byte IV
 * and `userId` bound as Additional Authenticated Data (AAD).
 */
export function encryptSecret(masterKey: Buffer, userId: string, plaintext: string): string {
  const key = deriveUserKey(masterKey, userId);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

/**
 * Decrypts a user-scoped secret, failing closed on any format error, tamper, or wrong userId.
 */
export function decryptSecret(masterKey: Buffer, userId: string, encoded: string): string {
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted secret format.');
  }
  const [, ivHex, tagHex, ctHex] = parts;
  if (!ivHex || !tagHex || ctHex === undefined) {
    throw new Error('Invalid encrypted secret payload.');
  }
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const ciphertext = Buffer.from(ctHex, 'hex');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error('Invalid encrypted secret metadata.');
  }

  const key = deriveUserKey(masterKey, userId);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(userId, 'utf8'));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

/**
 * Hashes a password with scrypt and a random 16-byte salt.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;
}

/**
 * Verifies a password against a stored scrypt hash in constant time.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) {
    return false;
  }
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (salt.length === 0 || expected.length !== 64) {
    return false;
  }
  const actual = await scryptAsync(password, salt, 64);
  if (actual.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Generates a cryptographically random base64url token.
 */
export function generateToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/**
 * Computes lowercase hex SHA-256 digest of a UTF-8 string.
 */
export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}
