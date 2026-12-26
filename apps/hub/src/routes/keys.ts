import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { encryptSecret } from '../security/crypto.js';
import { requireAuth, type HubServices } from './context.js';

const AddKeySchema = z.object({
  provider: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(128).optional(),
  apiKey: z.string().trim().min(4).max(1024),
});

const TestKeySchema = z.object({
  provider: z.string().trim().min(1).max(64),
  apiKey: z.string().trim().max(1024),
});

const PROVIDER_PREFIX_RULES: Readonly<Record<string, { readonly prefix: string; readonly hint: string }>> = {
  anthropic: { prefix: 'sk-ant-', hint: 'Anthropic API keys normally start with sk-ant-' },
  openai: { prefix: 'sk-', hint: 'OpenAI API keys normally start with sk-' },
  openrouter: { prefix: 'sk-or-', hint: 'OpenRouter API keys normally start with sk-or-' },
  google: { prefix: 'AIza', hint: 'Google Gemini API keys normally start with AIza' },
  gemini: { prefix: 'AIza', hint: 'Google Gemini API keys normally start with AIza' },
  xai: { prefix: 'xai-', hint: 'xAI API keys normally start with xai-' },
  grok: { prefix: 'xai-', hint: 'xAI API keys normally start with xai-' },
  groq: { prefix: 'gsk_', hint: 'Groq API keys normally start with gsk_' },
};

function validateApiKeyFormat(
  providerRaw: string,
  apiKeyRaw: string,
): { readonly ok: boolean; readonly message: string } {
  const provider = providerRaw.trim().toLowerCase();
  const apiKey = apiKeyRaw.trim();
  if (!apiKey) {
    return { ok: false, message: 'API key cannot be empty.' };
  }
  if (/\s/.test(apiKey)) {
    return { ok: false, message: 'API key must not contain whitespace.' };
  }
  if (apiKey.length < 8) {
    return { ok: false, message: 'API key looks too short (minimum 8 characters).' };
  }
  const rule = PROVIDER_PREFIX_RULES[provider];
  if (rule && !apiKey.startsWith(rule.prefix)) {
    return { ok: false, message: `${rule.hint}.` };
  }
  return { ok: true, message: `Key format looks valid for ${provider} (ending ${maskLast4(apiKey)}).` };
}

function maskLast4(secret: string): string {
  if (secret.length <= 4) {
    return secret;
  }
  return secret.slice(-4);
}

export function registerKeysRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/keys', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const keys = await services.store.listApiKeys(auth.user.id);
    return { keys };
  });

  app.post('/api/keys', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = AddKeySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid API key payload' });
    }

    const encryptedKey = encryptSecret(
      services.config.masterKey,
      auth.user.id,
      parsed.data.apiKey,
    );
    const key = await services.store.createApiKey(auth.user.id, {
      provider: parsed.data.provider.toLowerCase(),
      label: parsed.data.label ?? parsed.data.provider,
      encryptedKey,
      last4: maskLast4(parsed.data.apiKey),
    });
    return reply.status(201).send({ key });
  });

  app.post('/api/keys/test', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = TestKeySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid API key test payload' });
    }
    return validateApiKeyFormat(parsed.data.provider, parsed.data.apiKey);
  });

  app.delete('/api/keys/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const deleted = await services.store.deleteApiKey(auth.user.id, id);
    if (!deleted) {
      return reply.status(404).send({ error: 'API key not found.' });
    }
    return { ok: true };
  });
}
