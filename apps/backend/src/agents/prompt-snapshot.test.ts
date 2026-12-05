import { describe, expect, it, vi } from 'vitest'

import { AgentRepository } from '../agents/agent-repository.js'
import { openTestDatabase } from '../test/postgres/database.js'
import { ensureLocalUser } from '../threads/local-user.js'
import { ProjectRepository } from '../projects/project-repository.js'
import { PromptSnapshotRepository } from './prompt-snapshot.js'

/**
 * Runs against a real server like the other repository suites: `DATABASE_URL` must point at a disposable database, and
 * each case gets a database of its own, copied from the run's migrated template. Without the variable the file reports
 * nothing instead of failing.
 */
const url = process.env['DATABASE_URL']

if (url === undefined) {
  describe.skip('PromptSnapshotRepository (DATABASE_URL is not set)', () => {
    it('is covered against a live server only', () => {})
  })
} else {
  interface Repos {
    readonly snapshots: PromptSnapshotRepository
    readonly agents: AgentRepository
    readonly projects: ProjectRepository
    readonly ownerId: string
  }

  const withSnapshots = async (use: (repos: Repos) => Promise<void>): Promise<void> => {
    const opened = await openTestDatabase()
    const { schema } = opened.database
    try {
      const ownerId = await ensureLocalUser(opened.database.pool, schema)
      await use({
        snapshots: new PromptSnapshotRepository(opened.database.pool, schema),
        agents: new AgentRepository(opened.database.pool, schema),
        projects: new ProjectRepository(opened.database.pool, schema),
        ownerId,
      })
    } finally {
      await opened.dispose()
    }
  }

  describe('PromptSnapshotRepository', () => {
    it('keeps the text a conversation started with after the setting changes', async () => {
      await withSnapshots(async ({ snapshots }) => {
        const live = vi.fn(async () => 'the first system prompt')

        await expect(snapshots.systemPrompt(41, live)).resolves.toBe('the first system prompt')
        live.mockResolvedValue('a later system prompt')

        await expect(snapshots.systemPrompt(41, live)).resolves.toBe('the first system prompt')
        expect(live).toHaveBeenCalledTimes(1)
        // A conversation that has not started reads today's setting.
        await expect(snapshots.systemPrompt(42, live)).resolves.toBe('a later system prompt')
      })
    })

    it('freezes the append per agent, so switching back resumes the text that agent started with', async () => {
      await withSnapshots(async ({ snapshots, agents, projects, ownerId }) => {
        const project = await projects.create(ownerId, { name: 'Snapshot', slug: 'snapshot' })
        const build = await agents.default(ownerId)
        if (build === undefined) throw new Error('the schema seeded no default agent')
        const reviewer = await agents.createForProject(project.id, { name: 'Reviewer', systemPromptAppend: 'Review.' })

        await expect(snapshots.append(7, build.id, async () => 'Build as it was')).resolves.toBe('Build as it was')
        await expect(snapshots.append(7, reviewer.id, async () => 'Review.')).resolves.toBe('Review.')
        // Both agents keep their own text even though the profile is edited afterwards.
        const live = vi.fn(async () => 'Build as it is now')

        await expect(snapshots.append(7, build.id, live)).resolves.toBe('Build as it was')
        expect(live).not.toHaveBeenCalled()
        await expect(snapshots.append(8, build.id, live)).resolves.toBe('Build as it is now')
      })
    })
  })
}
