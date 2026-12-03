import { describe, expect, it } from 'vitest'

import { isShareToken, mintShareToken, SHARE_TOKEN_BYTES } from './share-token.js'

describe('share tokens', () => {
  it('carry 256 bits of randomness as 43 base64url characters', () => {
    const tokens = new Set<string>()
    for (let index = 0; index < 200; index += 1) tokens.add(mintShareToken())

    expect(tokens.size).toBe(200)
    for (const token of tokens) {
      expect(token).toHaveLength(43)
      // 32 bytes never need padding, and base64url has no `+` or `/`.
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(isShareToken(token)).toBe(true)
    }
    expect(SHARE_TOKEN_BYTES).toBe(32)
  })

  it('refuses anything that is not exactly what minting produces', () => {
    for (const value of [
      '',
      'short',
      mintShareToken().slice(0, 42),
      `${mintShareToken()}A`,
      `${mintShareToken().slice(0, 42)}+`,
      `${mintShareToken().slice(0, 42)}=`,
      'a'.repeat(43).replace('a', ' '),
      `${mintShareToken()}/etc/passwd`,
    ]) {
      expect(isShareToken(value)).toBe(false)
    }
  })
})
