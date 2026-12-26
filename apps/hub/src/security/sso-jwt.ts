import crypto from 'node:crypto';

const SSO_JWT_SALT = Buffer.from('cake-sso-jwt-v1', 'utf8');
const SSO_JWT_INFO = Buffer.from('hs256', 'utf8');
const CAKE_JWT_ISSUER = 'cake-hub';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

export interface CakeJwtClaimsInput {
  readonly sub: string;
  readonly username: string;
  readonly isAdmin: boolean;
  readonly aud: string;
  readonly scope?: string | undefined;
}

export interface CakeJwtPayload {
  readonly iss: typeof CAKE_JWT_ISSUER;
  readonly sub: string;
  readonly username: string;
  readonly isAdmin: boolean;
  readonly aud: string;
  readonly scope?: string | undefined;
  readonly iat: number;
  readonly exp: number;
}

/**
 * Derives a dedicated 32-byte HS256 signing key from the Hub master key via HKDF-SHA256.
 * Never reuses raw `masterKey` bytes directly as an HMAC key.
 */
export function deriveSsoJwtKey(masterKey: Buffer): Buffer {
  if (masterKey.length !== 32) {
    throw new Error('Master key must be exactly 32 bytes.');
  }
  const derived = crypto.hkdfSync('sha256', masterKey, SSO_JWT_SALT, SSO_JWT_INFO, 32);
  return Buffer.from(derived);
}

/**
 * Signs a compact HS256 JWT (`iss: 'cake-hub'`) using an HKDF-derived signing key.
 */
export function signCakeJwt(
  masterKey: Buffer,
  claims: CakeJwtClaimsInput,
  ttlSeconds: number,
): string {
  if (!claims.sub || !claims.username || !claims.aud) {
    throw new Error('JWT claims require non-empty sub, username, and aud.');
  }
  if (!Number.isFinite(ttlSeconds)) {
    throw new Error('JWT ttlSeconds must be a finite number.');
  }

  const signingKey = deriveSsoJwtKey(masterKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' } as const;
  const payload: CakeJwtPayload = {
    iss: CAKE_JWT_ISSUER,
    sub: claims.sub,
    username: claims.username,
    isAdmin: claims.isAdmin,
    aud: claims.aud,
    ...(claims.scope !== undefined ? { scope: claims.scope } : {}),
    iat: nowSeconds,
    exp: nowSeconds + Math.floor(ttlSeconds),
  };

  const headerB64 = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureB64 = crypto
    .createHmac('sha256', signingKey)
    .update(signingInput, 'utf8')
    .digest('base64url');

  return `${signingInput}.${signatureB64}`;
}

/**
 * Verifies an HS256 Cake JWT in constant time (`crypto.timingSafeEqual`),
 * checking issuer, expiration, and optional expected audience.
 */
export function verifyCakeJwt(
  masterKey: Buffer,
  token: string,
  expectedAud?: string,
): CakeJwtPayload {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new Error('Missing JWT token.');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid JWT format.');
  }
  const headerB64 = parts[0];
  const payloadB64 = parts[1];
  const sigB64 = parts[2];
  if (
    !headerB64 ||
    !payloadB64 ||
    !sigB64 ||
    !BASE64URL_RE.test(headerB64) ||
    !BASE64URL_RE.test(payloadB64) ||
    !BASE64URL_RE.test(sigB64)
  ) {
    throw new Error('Malformed JWT segments.');
  }

  const signingKey = deriveSsoJwtKey(masterKey);
  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto
    .createHmac('sha256', signingKey)
    .update(signingInput, 'utf8')
    .digest();
  const actualSig = Buffer.from(sigB64, 'base64url');

  if (
    actualSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(actualSig, expectedSig) ||
    actualSig.toString('base64url') !== sigB64
  ) {
    throw new Error('Invalid JWT signature.');
  }

  let headerObj: unknown;
  let payloadObj: unknown;
  try {
    headerObj = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payloadObj = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Invalid JWT JSON encoding.');
  }

  if (!headerObj || typeof headerObj !== 'object' || Array.isArray(headerObj)) {
    throw new Error('Invalid JWT header.');
  }
  const header = headerObj as Record<string, unknown>;
  if (header.alg !== 'HS256' || (header.typ !== undefined && header.typ !== 'JWT')) {
    throw new Error('Unsupported JWT algorithm or type.');
  }

  if (!payloadObj || typeof payloadObj !== 'object' || Array.isArray(payloadObj)) {
    throw new Error('Invalid JWT payload.');
  }
  const rec = payloadObj as Record<string, unknown>;
  if (rec.iss !== CAKE_JWT_ISSUER) {
    throw new Error('Invalid JWT issuer.');
  }
  if (
    typeof rec.sub !== 'string' ||
    rec.sub === '' ||
    typeof rec.username !== 'string' ||
    rec.username === '' ||
    typeof rec.isAdmin !== 'boolean' ||
    typeof rec.aud !== 'string' ||
    rec.aud === '' ||
    typeof rec.iat !== 'number' ||
    !Number.isFinite(rec.iat) ||
    typeof rec.exp !== 'number' ||
    !Number.isFinite(rec.exp)
  ) {
    throw new Error('Missing or invalid required JWT claims.');
  }
  if (rec.scope !== undefined && typeof rec.scope !== 'string') {
    throw new Error('Invalid JWT scope claim.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (rec.exp <= nowSeconds) {
    throw new Error('JWT has expired.');
  }

  if (expectedAud !== undefined && rec.aud !== expectedAud) {
    throw new Error('JWT audience mismatch.');
  }

  return {
    iss: CAKE_JWT_ISSUER,
    sub: rec.sub,
    username: rec.username,
    isAdmin: rec.isAdmin,
    aud: rec.aud,
    ...(typeof rec.scope === 'string' ? { scope: rec.scope } : {}),
    iat: rec.iat,
    exp: rec.exp,
  };
}
