import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Ed25519Keypair {
  publicKeyPem: string;
  privateKeyPem: string;
  fingerprint: string;
}

export interface WorkerIdentity {
  workerId?: string;
  publicKeyPem: string;
  privateKeyPem: string;
  fingerprint: string;
  hubUrl?: string;
  hubPublicKeyPem?: string;
  hubFingerprint?: string;
}

const IDENTITY_FILENAME = 'identity.json';

/**
 * Computes a human-readable SHA-256 fingerprint (4 uppercase hex blocks, e.g. `4F8A-2B91-C0D3-7E12`)
 * from an Ed25519 SPKI PEM public key.
 */
export function computeKeyFingerprint(publicKeyPem: string): string {
  let keyBytes: Buffer;
  try {
    const keyObj = createPublicKey(publicKeyPem);
    const der = keyObj.export({ type: 'spki', format: 'der' });
    keyBytes = Buffer.isBuffer(der) ? der : Buffer.from(der);
  } catch {
    keyBytes = Buffer.from(publicKeyPem.trim(), 'utf8');
  }
  const hex = createHash('sha256').update(keyBytes).digest('hex').slice(0, 16).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

/**
 * Generates an Ed25519 keypair in SPKI/PKCS#8 PEM format with its fingerprint.
 */
export function generateEd25519Keypair(): Ed25519Keypair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    fingerprint: computeKeyFingerprint(publicKey),
  };
}

/**
 * Signs a UTF-8 nonce string with an Ed25519 private key and returns base64.
 */
export function signChallenge(privateKeyPem: string, nonce: string): string {
  const signature = cryptoSign(null, Buffer.from(nonce, 'utf8'), privateKeyPem);
  return signature.toString('base64');
}

/**
 * Verifies a base64 Ed25519 signature over a UTF-8 nonce string.
 */
export function verifyChallenge(
  publicKeyPem: string,
  nonce: string,
  signatureBase64: string,
): boolean {
  try {
    if (!publicKeyPem || !nonce || !signatureBase64) {
      return false;
    }
    const sig = Buffer.from(signatureBase64, 'base64');
    if (sig.length === 0) {
      return false;
    }
    return cryptoVerify(null, Buffer.from(nonce, 'utf8'), publicKeyPem, sig);
  } catch {
    return false;
  }
}

function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writePrivateFile(filePath: string, content: string): void {
  writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Best-effort on filesystems that reject chmod
    }
  }
}

/**
 * Persists worker identity to `<stateDir>/identity.json` with restrictive permissions (`0600` on POSIX).
 */
export function saveWorkerIdentity(stateDir: string, identity: WorkerIdentity): void {
  ensurePrivateDir(stateDir);
  const filePath = join(stateDir, IDENTITY_FILENAME);
  writePrivateFile(filePath, `${JSON.stringify(identity, null, 2)}\n`);
}

/**
 * Loads `<stateDir>/identity.json` or creates a fresh Ed25519 identity on first run.
 */
export function loadOrCreateWorkerIdentity(stateDir: string): WorkerIdentity {
  ensurePrivateDir(stateDir);
  const filePath = join(stateDir, IDENTITY_FILENAME);
  if (existsSync(filePath)) {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<WorkerIdentity>;
    if (typeof raw.publicKeyPem === 'string' && typeof raw.privateKeyPem === 'string') {
      const identity: WorkerIdentity = {
        publicKeyPem: raw.publicKeyPem,
        privateKeyPem: raw.privateKeyPem,
        fingerprint:
          typeof raw.fingerprint === 'string' && raw.fingerprint.length > 0
            ? raw.fingerprint
            : computeKeyFingerprint(raw.publicKeyPem),
      };
      if (typeof raw.workerId === 'string') identity.workerId = raw.workerId;
      if (typeof raw.hubUrl === 'string') identity.hubUrl = raw.hubUrl;
      if (typeof raw.hubPublicKeyPem === 'string') identity.hubPublicKeyPem = raw.hubPublicKeyPem;
      if (typeof raw.hubFingerprint === 'string') identity.hubFingerprint = raw.hubFingerprint;
      return identity;
    }
  }

  const keypair = generateEd25519Keypair();
  const identity: WorkerIdentity = {
    publicKeyPem: keypair.publicKeyPem,
    privateKeyPem: keypair.privateKeyPem,
    fingerprint: keypair.fingerprint,
  };
  saveWorkerIdentity(stateDir, identity);
  return identity;
}
