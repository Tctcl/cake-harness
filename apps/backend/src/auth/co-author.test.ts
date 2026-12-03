import { describe, expect, it } from 'vitest'

import { DEFAULT_CO_AUTHOR, GIT_HOOKS_PATH, coAuthorEnv, coAuthorPair, coAuthorTrailer } from './co-author.js'

const settings = (overrides: Partial<Parameters<typeof coAuthorTrailer>[0]> = {}) => ({
  addCoAuthor: false,
  coAuthorName: '',
  coAuthorEmail: '',
  ...overrides,
})

describe('the co-author a run’s commits carry', () => {
  it('is nothing at all while the setting is off, which is how an install starts', () => {
    expect(coAuthorTrailer(settings())).toBeUndefined()
    expect(coAuthorEnv(undefined)).toEqual({})
  })

  it('is Cake at its own noreply address when the setting is on and no custom pair is stored', () => {
    expect(coAuthorTrailer(settings({ addCoAuthor: true }))).toBe(DEFAULT_CO_AUTHOR)
    expect(DEFAULT_CO_AUTHOR).toBe('Cake <364573380+Cake-harness@users.noreply.github.com>')
  })

  it('is the custom pair when one is stored, and only when both halves are there', () => {
    expect(coAuthorTrailer(settings({ addCoAuthor: true, coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' })))
      .toBe('Acme Bot <bot@acme.dev>')
    // A half pair cannot come from the route; a hand-edited row must still not produce a broken trailer.
    expect(coAuthorTrailer(settings({ addCoAuthor: true, coAuthorName: 'Acme Bot' }))).toBe(DEFAULT_CO_AUTHOR)
    expect(coAuthorTrailer(settings({ addCoAuthor: true, coAuthorName: '  ', coAuthorEmail: 'bot@acme.dev' })))
      .toBe(DEFAULT_CO_AUTHOR)
  })

  it('keeps the pair while the setting is off, so turning it back on restores the same address', () => {
    expect(coAuthorTrailer(settings({ coAuthorName: 'Acme Bot', coAuthorEmail: 'bot@acme.dev' }))).toBeUndefined()
  })
})

describe('the environment a run’s shell carries', () => {
  it('names the trailer and points git at the image’s hook shims, and nothing without one', () => {
    expect(coAuthorEnv(undefined)).toEqual({})
    expect(coAuthorEnv(DEFAULT_CO_AUTHOR)).toEqual({
      env: {
        CAKE_CO_AUTHOR: DEFAULT_CO_AUTHOR,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.hooksPath',
        GIT_CONFIG_VALUE_0: GIT_HOOKS_PATH,
      },
    })
    expect(GIT_HOOKS_PATH).toBe('/usr/local/share/cake/git-hooks')
  })

  it('appends its config pair to a run that already carries pairs, instead of replacing them', () => {
    expect(coAuthorEnv(DEFAULT_CO_AUTHOR, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'user.name' })).toEqual({
      env: {
        CAKE_CO_AUTHOR: DEFAULT_CO_AUTHOR,
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_2: 'core.hooksPath',
        GIT_CONFIG_VALUE_2: GIT_HOOKS_PATH,
      },
    })
    // A count that is not a positive integer is no pairs, not a crash: the variable is an environment's to get wrong.
    expect(coAuthorEnv(DEFAULT_CO_AUTHOR, { GIT_CONFIG_COUNT: 'zero' }).env?.['GIT_CONFIG_COUNT']).toBe('1')
  })
})

describe('the custom pair an edit stores', () => {
  it('is trimmed and kept when both halves are valid', () => {
    expect(coAuthorPair({ coAuthorName: '  Acme Bot ', coAuthorEmail: ' bot@acme.dev ' })).toEqual({
      coAuthorName: 'Acme Bot',
      coAuthorEmail: 'bot@acme.dev',
    })
  })

  it('is cleared when both halves are empty, which is how a custom co-author is turned off', () => {
    expect(coAuthorPair({ coAuthorName: '', coAuthorEmail: '' })).toEqual({ coAuthorName: '', coAuthorEmail: '' })
    expect(coAuthorPair({})).toEqual({ coAuthorName: '', coAuthorEmail: '' })
  })

  it('refuses a name that would break the trailer apart or start a second one', () => {
    for (const name of ['Cake <x>', 'Cake\nCo-Authored-By: Other <o@example.com>', 'Cake\r\nBot']) {
      expect(() => coAuthorPair({ coAuthorName: name, coAuthorEmail: 'bot@acme.dev' }))
        .toThrow(expect.objectContaining({ code: 'settings.invalid_co_author', statusCode: 400 }))
    }
  })

  it('refuses an address that is not one', () => {
    expect(() => coAuthorPair({ coAuthorName: 'Acme Bot', coAuthorEmail: 'not-an-address' }))
      .toThrow(expect.objectContaining({ code: 'settings.invalid_co_author', statusCode: 400 }))
  })

  it('refuses half a pair rather than storing one that cannot be used', () => {
    expect(() => coAuthorPair({ coAuthorName: 'Acme Bot' }))
      .toThrow(expect.objectContaining({ code: 'settings.invalid_co_author' }))
    expect(() => coAuthorPair({ coAuthorEmail: 'bot@acme.dev' }))
      .toThrow(expect.objectContaining({ code: 'settings.invalid_co_author' }))
  })
})
