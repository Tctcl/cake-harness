import type { KickstartSessionResult } from '@cake/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import { requireAuth, type HubServices } from './context.js';

const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(80).optional(),
  status: z.enum(['active', 'parked', 'archived']).optional(),
  goal: z.string().max(1000).optional(),
  inScopeNow: z.string().max(1000).optional(),
  notNow: z.string().max(1000).optional(),
  workspacePath: z.string().trim().max(1000).nullable().optional(),
  priority: z.enum(['p0', 'p1', 'p2', 'p3', 'archive', 'delete']).optional(),
  commitments: z.string().max(10_000).optional(),
});

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  status: z.enum(['active', 'parked', 'archived']).optional(),
  goal: z.string().max(1000).optional(),
  inScopeNow: z.string().max(1000).optional(),
  notNow: z.string().max(1000).optional(),
  workspacePath: z.string().trim().max(1000).nullable().optional(),
  priority: z.enum(['p0', 'p1', 'p2', 'p3', 'archive', 'delete']).optional(),
  commitments: z.string().max(10_000).optional(),
});

const AddMemberSchema = z.object({
  username: z.string().trim().min(1).max(64),
});

const KickstartSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  idea: z.string().trim().min(1).max(20_000),
  step1AgentEngine: z.string().trim().min(1).max(64).optional(),
  step1Model: z.string().trim().min(1).max(128).optional(),
  step2AgentEngine: z.string().trim().min(1).max(64).optional(),
  step2Model: z.string().trim().min(1).max(128).optional(),
  environmentId: z.string().trim().min(1).nullable().optional(),
});

const KickstartStep2Schema = z.object({
  threadId: z.string().trim().min(1).max(128),
  agentEngine: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(128).optional(),
});

function deriveProjectName(idea: string): string {
  const firstLine = idea.split(/\r?\n/)[0]?.trim() ?? '';
  const cleaned = firstLine.replace(/\s+/g, ' ');
  if (cleaned.length <= 48) {
    return cleaned || 'Kickstart Project';
  }
  return `${cleaned.slice(0, 45).trimEnd()}...`;
}

export function registerProjectsRoutes(app: FastifyInstance, services: HubServices): void {
  app.get('/api/projects', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const projects = await services.store.listProjects(auth.user.id);
    return { projects };
  });

  app.post('/api/projects', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = CreateProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid project payload' });
    }
    const project = await services.store.createProject(auth.user.id, parsed.data);
    return reply.status(201).send({ project });
  });

  app.patch('/api/projects/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = UpdateProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid project patch' });
    }
    const project = await services.store.updateProject(auth.user.id, id, parsed.data);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found.' });
    }
    return { project };
  });

  app.delete('/api/projects/:id', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    try {
      const deleted = await services.store.deleteProject(auth.user.id, id);
      if (!deleted) {
        return reply.status(404).send({ error: 'Project not found.' });
      }
      return { ok: true, deleted: true };
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  // ---------------------------------------------------------------------------
  // Shared Projects (project_members)
  // ---------------------------------------------------------------------------

  app.get('/api/projects/:id/members', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    try {
      const members = await services.store.listProjectMembers(auth.user.id, id);
      return { members };
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      throw err;
    }
  });

  app.post('/api/projects/:id/members', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = AddMemberSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid member payload' });
    }

    const targetUser = await services.store.getUserByUsername(parsed.data.username);
    if (!targetUser) {
      return reply.status(404).send({ error: 'User not found.' });
    }

    try {
      const member = await services.store.addProjectMember(
        auth.user.id,
        id,
        targetUser.id,
      );
      return reply.status(201).send({ member });
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  app.delete('/api/projects/:id/members/:memberUserId', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id, memberUserId } = request.params as {
      id: string;
      memberUserId: string;
    };
    try {
      const removed = await services.store.removeProjectMember(
        auth.user.id,
        id,
        memberUserId,
      );
      if (!removed) {
        return reply.status(404).send({ error: 'Project member not found.' });
      }
      return { ok: true };
    } catch (err) {
      if (err instanceof StoreNotFoundError) {
        return reply.status(404).send({ error: err.message });
      }
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }
  });

  // ---------------------------------------------------------------------------
  // One-Click Project Kickstart (Step 1: scope/spec, Step 2: brand + UI sketch)
  // ---------------------------------------------------------------------------

  app.post('/api/projects/kickstart', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const parsed = KickstartSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid kickstart payload' });
    }

    const envId = parsed.data.environmentId ?? null;
    let envLabel: string | null = null;
    if (envId !== null) {
      const worker = await services.store.getWorker(auth.user.id, envId);
      if (!worker) {
        return reply.status(404).send({ error: 'Worker environment not found.' });
      }
      envLabel = worker.name;
    }

    const taskRoutes = await services.store.listTaskRoutes(auth.user.id);
    const sysRoute = taskRoutes.find((r) => r.taskType === 'systems-architecture');
    const uiRoute = taskRoutes.find((r) => r.taskType === 'ui-design');

    const step1AgentEngine =
      parsed.data.step1AgentEngine ?? sysRoute?.agentEngine ?? 'pi';
    const step1Model = parsed.data.step1Model ?? sysRoute?.model ?? 'auto';
    const step2AgentEngine =
      parsed.data.step2AgentEngine ?? uiRoute?.agentEngine ?? 'pi';
    const step2Model = parsed.data.step2Model ?? uiRoute?.model ?? 'auto';

    const projectName = parsed.data.name ?? deriveProjectName(parsed.data.idea);
    const project = await services.store.createProject(auth.user.id, {
      name: projectName,
      status: 'active',
      goal: parsed.data.idea,
      inScopeNow: 'MVP scope & core architecture',
      notNow: 'Deferred enhancements outside MVP',
    });

    await Promise.all([
      services.knowledgeTree.writeFile(
        auth.user.id,
        `project/${project.slug}/scope.md`,
        [
          `# ${project.name} — Scope`,
          '',
          `- **Goal:** ${parsed.data.idea}`,
          '- **In scope now:** MVP scope & core architecture',
          '- **Not now:** Deferred enhancements outside MVP',
          '',
        ].join('\n'),
      ),
      services.knowledgeTree.writeFile(
        auth.user.id,
        `project/${project.slug}/spec.md`,
        [
          `# ${project.name} — Technical Spec`,
          '',
          '## Idea',
          parsed.data.idea,
          '',
          '## Architecture & Milestones',
          'Step 1 systems architecture in progress.',
          '',
        ].join('\n'),
      ),
    ]);

    let thread = await services.store.createThread(auth.user.id, {
      projectId: project.id,
      title: `${project.name} — Kickstart`,
      environmentId: envId,
      environmentLabel: envLabel,
      agentEngine: step1AgentEngine,
      model: step1Model,
      mode: 'plan',
      permissionMode: 'ask',
      kickstartStep: 1,
      kickstartStep2Engine: step2AgentEngine,
      kickstartStep2Model: step2Model,
    });

    const step1Prompt = [
      `Kickstart Step 1 (Scope & Technical Spec) for project "${project.name}".`,
      `Idea: ${parsed.data.idea}`,
      '',
      `We initialized project/${project.slug}/scope.md and project/${project.slug}/spec.md.`,
      'Clarify the sharpest MVP boundaries, propose the technical architecture, and outline verifiable checks.',
    ].join('\n');

    try {
      const turnEngine = thread.agentEngine.startsWith('acp:')
        ? services.acpBridge
        : services.piEngine;
      await turnEngine.startTurn({
        userId: auth.user.id,
        threadId: thread.id,
        text: step1Prompt,
        authorName: auth.user.username,
        mode: 'plan',
        model: step1Model,
        taskType: 'systems-architecture',
      });
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }

    thread = (await services.store.getThread(auth.user.id, thread.id)) ?? thread;

    const result: KickstartSessionResult = {
      project,
      thread,
      step: 1,
      step2AgentEngine,
      step2Model,
    };
    return reply.status(201).send(result);
  });

  app.post('/api/projects/:id/kickstart/step2', async (request, reply) => {
    const auth = await requireAuth(request, reply, services);
    if (!auth) {
      return;
    }
    const { id } = request.params as { id: string };
    const parsed = KickstartStep2Schema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: parsed.error.issues[0]?.message ?? 'Invalid kickstart step2 payload' });
    }

    const project = await services.store.getProject(auth.user.id, id);
    if (!project) {
      return reply.status(404).send({ error: 'Project not found.' });
    }

    let thread = await services.store.getThread(auth.user.id, parsed.data.threadId);
    if (!thread || thread.projectId !== project.id) {
      return reply.status(404).send({ error: 'Thread not found.' });
    }

    if (services.eventHub.getActiveRunByThread(auth.user.id, thread.id)) {
      return reply
        .status(409)
        .send({ error: 'Thread already has an active run. Wait for Step 1 to finish or stop it.' });
    }

    const taskRoutes = await services.store.listTaskRoutes(auth.user.id);
    const uiRoute = taskRoutes.find((r) => r.taskType === 'ui-design');
    const step2AgentEngine =
      parsed.data.agentEngine ?? uiRoute?.agentEngine ?? thread.agentEngine;
    const step2Model = parsed.data.model ?? uiRoute?.model ?? thread.model;

    const brandPath = `project/${project.slug}/brand.md`;
    const existingBrand = await services.knowledgeTree.readFile(auth.user.id, brandPath);
    if (existingBrand === undefined) {
      await services.knowledgeTree.writeFile(
        auth.user.id,
        brandPath,
        [
          `# ${project.name} — Brand & Visual Direction`,
          '',
          '- **Tone:** Calm, crisp, high-craft',
          '- **Typography & Palette:** Clean sans-serif with accessible contrast',
          '',
        ].join('\n'),
      );
    }

    thread =
      (await services.store.updateThread(auth.user.id, thread.id, {
        agentEngine: step2AgentEngine,
        model: step2Model,
        kickstartStep: 2,
        kickstartStep2Engine: step2AgentEngine,
        kickstartStep2Model: step2Model,
      })) ?? thread;

    const step2Prompt = [
      `Kickstart Step 2 (Brand & Interactive UI Sketch) for project "${project.name}".`,
      `Define visual/brand direction in ${brandPath} and emit an interactive HTML/SVG UI sketch Artifact using cake_emit_artifact.`,
    ].join('\n');

    try {
      const turnEngine = thread.agentEngine.startsWith('acp:')
        ? services.acpBridge
        : services.piEngine;
      await turnEngine.startTurn({
        userId: auth.user.id,
        threadId: thread.id,
        text: step2Prompt,
        authorName: auth.user.username,
        mode: thread.mode,
        model: step2Model,
        taskType: 'ui-design',
      });
    } catch (err) {
      if (err instanceof StoreConflictError) {
        return reply.status(err.statusCode).send({ error: err.message });
      }
      throw err;
    }

    thread = (await services.store.getThread(auth.user.id, thread.id)) ?? thread;

    const result: KickstartSessionResult = {
      project,
      thread,
      step: 2,
      step2AgentEngine,
      step2Model,
    };
    return result;
  });
}
