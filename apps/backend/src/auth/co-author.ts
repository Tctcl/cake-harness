import { z } from 'zod'

import { AppError } from '../errors.js'

/**
 * The co-author line a commit gets when an admin turns the setting on. The address is the GitHub `noreply` one of the
 * `Cake-harness` account, so GitHub draws Cake's avatar beside the line instead of leaving a blank one.
 */
export const DEFAULT_CO_AUTHOR = 'Cake <364573380+Cake-harness@users.noreply.github.com>'

const NAME_LIMIT = 120
const EMAIL_LIMIT = 320

/**
 * The setting as stored: the switch, and the custom pair that replaces the default address. An empty pair is not a
 * custom co-author — the default applies — so the two strings are either both set or both empty.
 */
export interface CoAuthorSettings {
  readonly addCoAuthor: boolean
  readonly coAuthorName: string
  readonly coAuthorEmail: string
}

/**
 * What one run's shell gets as `CAKE_CO_AUTHOR`: the whole trailer value, read from the settings for that run, so an
 * edit applies to the next command without restarting a container. `undefined` leaves the variable unset, which is also
 * what a person's own terminal has, and that is what keeps their commits their own.
 */
export const coAuthorTrailer = (settings: CoAuthorSettings): string | undefined => {
  if (!settings.addCoAuthor) return undefined

  const name = settings.coAuthorName.trim()
  const email = settings.coAuthorEmail.trim()

  return name === '' || email === '' ? DEFAULT_CO_AUTHOR : `${name} <${email}>`
}

/** The `env` an exec call adds, or nothing: the environment's own variables stay as they are either way. */
export const coAuthorEnv = (trailer: string | undefined): { readonly env?: Record<string, string> } =>
  trailer === undefined ? {} : { env: { CAKE_CO_AUTHOR: trailer } }

/** A trailer value is one line: a newline would start a second trailer, and `<` or `>` would break the address apart. */
const coAuthorName = z
  .string()
  .trim()
  .min(1, 'Enter a name for the custom co-author.')
  .max(NAME_LIMIT, `A co-author name is at most ${String(NAME_LIMIT)} characters.`)
  .regex(/^[^\r\n<>]*$/, 'A co-author name cannot contain line breaks, < or >.')

const coAuthorEmail = z
  .string()
  .trim()
  .max(EMAIL_LIMIT, `A co-author email is at most ${String(EMAIL_LIMIT)} characters.`)
  .pipe(z.email('Enter a valid email address for the custom co-author.'))

const customCoAuthor = z.object({ name: coAuthorName, email: coAuthorEmail })

const invalid = (message: string): AppError =>
  new AppError(message, { statusCode: 400, code: 'settings.invalid_co_author' })

/**
 * The custom pair an edit asks to store, validated and trimmed. Both are given together or both are empty, which is what
 * turns a custom co-author off: an empty pair is never stored as one, the default address answers for it instead.
 */
export const coAuthorPair = (input: {
  readonly coAuthorName?: string | undefined
  readonly coAuthorEmail?: string | undefined
}): Pick<CoAuthorSettings, 'coAuthorName' | 'coAuthorEmail'> => {
  const name = (input.coAuthorName ?? '').trim()
  const email = (input.coAuthorEmail ?? '').trim()
  if (name === '' && email === '') return { coAuthorName: '', coAuthorEmail: '' }

  if (name === '' || email === '') {
    throw invalid('Give both a co-author name and an email, or leave both empty.')
  }

  const parsed = customCoAuthor.safeParse({ name, email })
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? 'The custom co-author is not valid.')

  return { coAuthorName: parsed.data.name, coAuthorEmail: parsed.data.email }
}
