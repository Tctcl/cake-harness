/**
 * How one MCP server is told the key it authenticates with, in one place because the answer has to be the same for both
 * transports and documented in one sentence.
 *
 * A workspace MCP server carries literal variables in `env`, and may name a `kind: 'mcp'` credential instead of writing a
 * secret down. That credential's value is one string, and a server that needs it as a variable or as a header gets it
 * under a fixed name rather than a per-server mapping (which the rows do not have):
 *
 * - stdio: the process environment gains `MCP_CREDENTIAL`.
 * - http: every request carries `Authorization: Bearer <value>`.
 *
 * Anything more specific belongs in `env`, where a user can name the variable their server actually reads.
 */

/** The variable a stdio server reads its key from. */
export const MCP_CREDENTIAL_ENV = 'MCP_CREDENTIAL'

/** The literal variables a row carries, plus the credential's value when one is configured. */
export const launchEnv = (
  env: Readonly<Record<string, string>>,
  credential: string | undefined,
): Record<string, string> => ({
  ...env,
  ...(credential === undefined ? {} : { [MCP_CREDENTIAL_ENV]: credential }),
})

/** The headers an http server's requests carry: the row's own first, so a credential never replaces an explicit one. */
export const launchHeaders = (
  credential: string | undefined,
): Record<string, string> => (credential === undefined ? {} : { authorization: `Bearer ${credential}` })
