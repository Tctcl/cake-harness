import { describe, expect, it } from 'vitest'

import { deliveryKey, normaliseWebhook, signatureOf, verifySignature } from './webhook.js'

const secret = 'a-webhook-secret'
const body = JSON.stringify({ action: 'opened', repository: { full_name: 'Tctcl/cake-t' } })

describe('verifySignature', () => {
  it('accepts the signature the secret makes and nothing else', () => {
    expect(verifySignature(secret, body, signatureOf(secret, body))).toBe(true)
    expect(verifySignature(secret, body, signatureOf('another-secret', body))).toBe(false)
    // A body edited after signing is a different body.
    expect(verifySignature(secret, `${body} `, signatureOf(secret, body))).toBe(false)
  })

  it('refuses a missing, shapeless or short header without throwing', () => {
    expect(verifySignature(secret, body, undefined)).toBe(false)
    expect(verifySignature(secret, body, '')).toBe(false)
    expect(verifySignature(secret, body, 'sha256=')).toBe(false)
    expect(verifySignature(secret, body, 'sha1=abc')).toBe(false)
  })

  it('compares case-insensitively over the hex digest GitHub may upper-case', () => {
    expect(verifySignature(secret, body, signatureOf(secret, body).toUpperCase())).toBe(true)
  })
})

describe('normaliseWebhook', () => {
  it('reads the fields a template can name out of a pull request delivery', () => {
    const event = normaliseWebhook(
      'pull_request',
      body,
      {
        action: 'opened',
        repository: { full_name: 'Tctcl/cake-t', html_url: 'https://github.com/Tctcl/cake-t' },
        sender: { login: 'octocat' },
        pull_request: { title: 'Add triggers', html_url: 'https://github.com/Tctcl/cake-t/pull/1', head: { ref: 'feat/t' } },
      },
    )
    expect(event.eventType).toBe('pull_request')
    expect(event.action).toBe('opened')
    expect(event.repo).toBe('Tctcl/cake-t')
    expect(event.sender).toBe('octocat')
    expect(event.title).toBe('Add triggers')
    expect(event.ref).toBe('feat/t')
    expect(event.url).toBe('https://github.com/Tctcl/cake-t/pull/1')
  })

  it('reads a release and a push, which name their parts differently', () => {
    const release = normaliseWebhook('release', body, {
      action: 'published',
      release: { tag_name: 'v1.2.3', name: 'The release', html_url: 'https://example.test/r' },
    })
    expect(release.title).toBe('The release')
    expect(release.url).toBe('https://example.test/r')

    const push = normaliseWebhook('push', body, {
      ref: 'refs/heads/main',
      head_commit: { message: 'fix: a thing' },
      compare: { html_url: 'https://example.test/compare' },
    })
    expect(push.ref).toBe('refs/heads/main')
    expect(push.title).toBe('fix: a thing')
    expect(push.url).toBe('https://example.test/compare')
  })

  it('survives a body that is not the shape the event type promises', () => {
    const event = normaliseWebhook('push', 'not json', undefined)
    expect(event.repo).toBe('')
    expect(event.payload).toBe('not json')
    expect(normaliseWebhook('', '{}', null).eventType).toBe('unknown')
  })
})

describe('deliveryKey', () => {
  it('names one delivery by the id GitHub sent, so a redelivery collides with the first', () => {
    expect(deliveryKey('abc', body)).toBe('github:abc')
  })

  it('falls back to the body itself when there is no delivery id', () => {
    expect(deliveryKey(undefined, body)).toBe(deliveryKey('', body))
    expect(deliveryKey(undefined, body)).not.toBe(deliveryKey(undefined, `${body} `))
  })
})
