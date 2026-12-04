import type { FastifyPluginAsync } from 'fastify'

import type { SshPortRange } from '../environments/ssh-ports.js'

import { AuthService } from '../auth/service.js'
import { coAuthorPair } from '../auth/co-author.js'
import type { Settings } from '../auth/settings-repository.js'
import { DEFAULT_SETTINGS } from '../auth/settings-repository.js'
import type { Agent } from '../agent.js'
import { THINKING_LEVELS } from '../agents/agent-repository.js'
import { modelCatalogOf } from '../agents/run-settings.js'
import { validateBackgroundModel } from '../background/model-chain.js'
import { searxngUrlProblem, WEB_SEARCH_BACKENDS } from '../capabilities/web-search.js'
import { AppError } from '../errors.js'

const backgroundModelSchema = {
  type: 'array',
  maxItems: 20,
  items: {
    type: 'object',
    properties: {
      credentialId: { type: 'string', minLength: 1 },
      modelId: { type: 'string', minLength: 1, maxLength: 200 },
      thinkingLevel: { type: 'string', enum: [...THINKING_LEVELS] },
    },
    required: ['credentialId', 'modelId', 'thinkingLevel'],
    additionalProperties: false,
  },
} as const

const settingsSchema = {
  type: 'object',
  properties: {
    requireTwoFactor: { type: 'boolean' },
    systemPrompt: { type: 'string' },
    defaultSystemPrompt: { type: 'string' },
    subagentSystemPrompt: { type: 'string' },
    defaultSubagentSystemPrompt: { type: 'string' },
    backgroundModel: backgroundModelSchema,
    addCoAuthor: { type: 'boolean' },
    coAuthorName: { type: 'string' },
    coAuthorEmail: { type: 'string' },
    webSearchBackend: { type: 'string', enum: [...WEB_SEARCH_BACKENDS] },
    webSearchUrl: { type: 'string' },
  },
  required: [
    'requireTwoFactor',
    'systemPrompt',
    'defaultSystemPrompt',
    'subagentSystemPrompt',
    'defaultSubagentSystemPrompt',
    'backgroundModel',
    'addCoAuthor',
    'coAuthorName',
    'coAuthorEmail',
    'webSearchBackend',
    'webSearchUrl',
  ],
} as const

const patchSchema = {
  type: 'object',
  properties: {
    requireTwoFactor: { type: 'boolean' },
    systemPrompt: { type: 'string' },
    subagentSystemPrompt: { type: 'string' },
    backgroundModel: backgroundModelSchema,
    addCoAuthor: { type: 'boolean' },
    // The pair is validated where it is read: only both together are a custom co-author.
    coAuthorName: { type: 'string', maxLength: 120 },
    coAuthorEmail: { type: 'string', maxLength: 320 },
    webSearchBackend: { type: 'string', enum: [...WEB_SEARCH_BACKENDS] },
    webSearchUrl: { type: 'string', maxLength: 2000 },
  },
  additionalProperties: false,
} as const

type SettingsPatch = Partial<
  Pick<
    Settings,
    | 'requireTwoFactor'
    | 'systemPrompt'
    | 'subagentSystemPrompt'
    | 'backgroundModel'
    | 'addCoAuthor'
    | 'coAuthorName'
    | 'coAuthorEmail'
    | 'webSearchBackend'
    | 'webSearchUrl'
  >
>

const withDefaultPrompt = (settings: Settings) => ({
  ...settings,
  defaultSystemPrompt: DEFAULT_SETTINGS.systemPrompt,
  defaultSubagentSystemPrompt: DEFAULT_SETTINGS.subagentSystemPrompt,
})

/** The install-wide half of SSH: the host a person puts in `~/.ssh/config`, and the ports containers are given. */
export interface SshSettings {
  readonly host: string
  readonly portRange: SshPortRange
}

export const settingsRoutes: FastifyPluginAsync<{ agent: Agent; ssh: SshSettings }> = async (server, options) => {
  const auth = (): AuthService => options.agent.auth

  // Install-wide, so every signed-in person reads the same answer: the SSH section of Settings shows it beside the keys.
  server.get('/settings/ssh', async () => ({
    host: options.ssh.host,
    portRange: options.ssh.portRange,
  }))

  server.get('/settings', { schema: { response: { 200: settingsSchema } } }, async (request) => {
    AuthService.assertSignedIn(request.actor)

    return withDefaultPrompt(await auth().currentSettings())
  })

  server.put<{ Body: SettingsPatch }>(
    '/settings',
    { schema: { body: patchSchema, response: { 200: settingsSchema } } },
    async (request) => {
      AuthService.assertSignedIn(request.actor)

      if (request.body.backgroundModel !== undefined) {
        // A background chain names models of the one merged list: which account pays is the router's decision.
        const models = await options.agent.providers.models()
        validateBackgroundModel(
          request.body.backgroundModel,
          modelCatalogOf(
            models.map((model) => ({
              key: model.key,
              name: model.name,
              vendor: model.vendor,
              contextWindow: model.contextWindow,
              maxOutput: model.maxOutput,
              active: model.active,
              offerings: model.offerings.map((offering) => ({
                accountId: offering.accountId,
                label: offering.label,
                provider: offering.provider,
                billing: offering.billing,
                cost: offering.cost,
                modelId: model.key,
                createdAt: '',
              })),
            })),
          ),
        )
      }

      // A SearXNG backend is a URL the tool will call, so the one that would not parse is refused where it is written
      // rather than silently leaving `web_search` unoffered. Any other backend keeps the URL for when it is chosen again.
      if (request.body.webSearchBackend === 'searxng') {
        const problem = searxngUrlProblem(request.body.webSearchUrl ?? (await auth().currentSettings()).webSearchUrl)
        if (problem !== undefined) {
          throw new AppError(problem, { statusCode: 400, code: 'WEB_SEARCH_URL_INVALID' })
        }
      }

      // A pair is validated before it is stored, so an install cannot hold a name that would break the trailer or an
      // address that is not one. An empty pair is how a custom co-author is turned off.
      const pair =
        request.body.coAuthorName === undefined && request.body.coAuthorEmail === undefined
          ? undefined
          : coAuthorPair(request.body)
      const patch = pair === undefined ? request.body : { ...request.body, ...pair }

      return withDefaultPrompt(await auth().updateSettings(patch))
    },
  )
}
