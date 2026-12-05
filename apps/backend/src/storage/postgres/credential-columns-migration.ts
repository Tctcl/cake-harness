import type { PostgresSchema } from './schema.js'

/**
 * What the provider-account move (42) left behind: a key the agent and the conversation no longer name, and an OAuth flow
 * that created an account without a key to it.
 *
 * Which account pays for a call is a property of the model now, so `agents.credential_id` and
 * `chat_threads.credential_id` hold an id nothing reads — 42 dropped the references that made an old value meaningful,
 * and this drops the columns themselves. `oauth_flows.account_id` is the opposite case: the flow writes the account it
 * created on completion, so the row must disappear with that account rather than outlive it as a dangling uuid. The
 * flows are swept by `expires_at` anyway, so the cascade only ever costs a pending one.
 */
export const credentialColumnsMigration = (schema: PostgresSchema): readonly string[] => {
  const { tables } = schema

  return [
    // `IF EXISTS` because 42 ran the drop of each reference, not of each column, on every install that applied it.
    `ALTER TABLE ${tables.agents} DROP COLUMN IF EXISTS credential_id`,
    `ALTER TABLE ${tables.chatThreads} DROP COLUMN IF EXISTS credential_id`,
    `ALTER TABLE ${tables.oauthFlows} ADD CONSTRAINT ${schema.prefix}oauth_flows_account_id_fkey
      FOREIGN KEY (account_id) REFERENCES ${tables.providerAccounts} (id) ON DELETE CASCADE`,
  ]
}
