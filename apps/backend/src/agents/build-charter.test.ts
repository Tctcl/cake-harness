import { describe, expect, it } from 'vitest'

import { BUILD_AGENT_INSTRUCTIONS, WORKSPACE_AGENT_NAME } from './defaults.js'
import { AgentRepository } from './agent-repository.js'
import { seedGlobalAgents } from './global-defaults.js'
import { renderReminder } from './turn-reminder.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { ensureLocalUser } from '../threads/local-user.js'

const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('Build charter (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  describe('Build charter', () => {
    it('seeds the Builder charter on the global Build of a fresh database', async () => {
      const opened = await openTestDatabase()
      try {
        const ownerId = await ensureLocalUser(opened.database.pool, opened.database.schema)
        const agents = new AgentRepository(opened.database.pool, opened.database.schema)
        const build = (await agents.listForProject(ownerId, null)).find((agent) => agent.name === WORKSPACE_AGENT_NAME)
        if (build === undefined) throw new Error('the seed wrote no Build profile')

        // The migrations seeded it; the boot seed that follows writes nothing over it.
        expect(build.instructions).toBe(BUILD_AGENT_INSTRUCTIONS)
        await seedGlobalAgents(opened.database.pool, opened.database.schema)
        const again = (await agents.listForProject(ownerId, null)).find((agent) => agent.name === WORKSPACE_AGENT_NAME)
        expect(again?.instructions).toBe(BUILD_AGENT_INSTRUCTIONS)
      } finally {
        await opened.dispose()
      }
    })

    it('carries the charter in the prompt a Build turn is composed with', async () => {
      const opened = await openTestDatabase()
      try {
        const ownerId = await ensureLocalUser(opened.database.pool, opened.database.schema)
        const agents = new AgentRepository(opened.database.pool, opened.database.schema)
        const build = (await agents.listForProject(ownerId, null)).find((agent) => agent.name === WORKSPACE_AGENT_NAME)
        if (build === undefined) throw new Error('the seed wrote no Build profile')

        // What `agent.ts` composes for a turn: the profile's instructions are the first stable section of the reminder.
        const reminder = renderReminder({ instructions: build.instructions, tools: [], subagents: [], skills: [] })
        expect(reminder).toContain(`Instructions\n${BUILD_AGENT_INSTRUCTIONS}`)
        expect(reminder).toContain('Read before you write.')
        expect(reminder).toContain('Prove it.')
      } finally {
        await opened.dispose()
      }
    })
  })
}
