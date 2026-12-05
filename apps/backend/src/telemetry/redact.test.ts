import { describe, expect, it } from 'vitest'

import { argsHash, hashOf, redactSignature } from './redact.js'

/** What an error signature may not carry: the identity of a path, an account, an id or a secret. */
describe('redactSignature', () => {
  it('replaces an absolute path on either platform', () => {
    expect(redactSignature('ENOENT: no such file, open /home/dev/workspace/src/app.ts'))
      .toBe('ENOENT: no such file, open <path>')
    expect(redactSignature('cannot read C:\\Users\\dev\\cake\\AGENTS.md: permission denied'))
      .toBe('cannot read <path>: permission denied')
  })

  it('replaces an email address', () => {
    expect(redactSignature('the key for dev@example.com was rejected'))
      .toBe('the key for <email> was rejected')
  })

  it('replaces a UUID, which is usually an id nothing outside the row needs', () => {
    expect(redactSignature('thread 3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d is gone'))
      .toBe('thread <uuid> is gone')
  })

  it('replaces a token-shaped string by its prefix, and a JWT by its shape', () => {
    expect(redactSignature('401 from the provider with sk-live-abcdef1234567890'))
      .toBe('401 from the provider with <token>')
    expect(redactSignature('bad header Bearer ghp_abcdefghijklmnopqrstuvwx'))
      .toBe('bad header Bearer <token>')
    expect(redactSignature('expired eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk'))
      .toBe('expired <token>')
  })

  it('replaces a run of digits over four, and leaves a short number readable', () => {
    expect(redactSignature('exit 127 after 1234567 ms on port 8080')).toBe('exit 127 after <n> ms on port 8080')
  })

  it('leaves an ordinary sentence alone, so a stored signature is still worth reading', () => {
    expect(redactSignature('the command timed out after 60s')).toBe('the command timed out after 60s')
  })
})

describe('argsHash', () => {
  it('is the same for the same arguments whatever order they were built in', () => {
    expect(argsHash({ path: 'a.ts', limit: 20 })).toBe(argsHash({ limit: 20, path: 'a.ts' }))
    expect(argsHash({ items: [{ b: 1, a: 2 }] })).toBe(argsHash({ items: [{ a: 2, b: 1 }] }))
  })

  it('tells two different calls apart, and says nothing about what they held', () => {
    const digest = argsHash({ command: 'rm -rf build' })

    expect(digest).toMatch(/^[0-9a-f]{16}$/)
    expect(digest).not.toContain('rm')
    expect(digest).not.toBe(argsHash({ command: 'rm -rf dist' }))
    expect(hashOf('a') === hashOf('b')).toBe(false)
  })
})
