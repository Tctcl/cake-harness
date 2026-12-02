import type { FastifyPluginAsync } from 'fastify'

import type { Agent } from '../agent.js'
import { deploymentModes, releaseChannels } from '../config.js'

const updateSchema = {
  type: 'object',
  properties: {
    channel: { type: 'string', enum: [...releaseChannels] },
    deployment: { type: 'string', enum: [...deploymentModes] },
    current: { type: ['string', 'null'] },
    latest: { type: ['string', 'null'] },
    url: { type: ['string', 'null'] },
    available: { type: ['boolean', 'null'] },
    checkedAt: { type: ['string', 'null'] },
    error: { type: ['string', 'null'] },
    // What applying the update means in this deployment mode. A sentence, because the notice shows it as one.
    instructions: { type: 'string' },
  },
  required: [
    'channel',
    'deployment',
    'current',
    'latest',
    'url',
    'available',
    'checkedAt',
    'error',
    'instructions',
  ],
} as const

export const updateRoutes: FastifyPluginAsync<{ agent: Agent }> = async (server, options) => {
  // Registered on `/updates` alone: the status has no id, there is one install, and the check is the only action.
  server.get('/updates', { schema: { response: { 200: updateSchema } } }, async () =>
    options.agent.updateStatus(),
  )

  // Forcing the check from the UI must not wait for the interval; concurrent callers share one request.
  server.post(
    '/updates',
    { config: { permission: 'updates.manage' }, schema: { response: { 200: updateSchema } } },
    async () =>
    options.agent.checkForUpdates(),
  )
}
