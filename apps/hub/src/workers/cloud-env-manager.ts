import crypto from 'node:crypto';
import http from 'node:http';
import type { AcpAgentId, WorkerRecord } from '@cake/shared';

export const DEFAULT_CLOUD_ENV_IMAGE = 'ghcr.io/tctcl/cake-harness/cloud-env:latest';
export const DEFAULT_CLOUD_ENV_NETWORK = 'cake-cloud-envs';
export const DEFAULT_INTERNAL_HUB_URL = 'http://app:3100';
const CLOUD_ENV_MEMORY_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const CLOUD_ENV_NANO_CPUS = 2_000_000_000; // 2 vCPU
const PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const IMAGE_PULL_TIMEOUT_MS = 180_000;

export interface DockerHttpRequest {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly body?: unknown;
  readonly timeoutMs?: number | undefined;
}

export interface DockerHttpResponse {
  readonly statusCode: number;
  readonly body: string;
}

export type DockerRequestFn = (req: DockerHttpRequest) => Promise<DockerHttpResponse>;

export interface CloudEnvManagerOptions {
  readonly dockerHost?: string | undefined;
  readonly image?: string | undefined;
  readonly network?: string | undefined;
  readonly hubInternalUrl?: string | undefined;
  readonly dockerRequest?: DockerRequestFn | undefined;
}

export interface CreateCloudEnvInput {
  readonly userId: string;
  readonly name: string;
  readonly hubInternalUrl?: string | undefined;
  readonly pairCode: string;
  readonly preinstallAcp?: readonly AcpAgentId[] | undefined;
}

export interface CreatedCloudEnvResult {
  readonly containerId: string;
  readonly volumeName: string;
  readonly state: 'running';
}

export type CloudEnvContainerState = NonNullable<WorkerRecord['dockerContainerState']>;

export class DockerApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'DockerApiError';
    this.statusCode = statusCode;
  }
}

/**
 * Sanitizes an environment name into a Docker-safe lowercase slug (`^[a-z0-9-]+$`).
 */
export function sanitizeCloudEnvSlug(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  if (!cleaned || !/^[a-z0-9-]+$/.test(cleaned)) {
    return 'env';
  }
  return cleaned;
}

/**
 * Computes the deterministic persistent named volume for a user's cloud environment.
 */
export function buildCloudEnvVolumeName(userId: string, name: string): string {
  const shortUserId =
    userId
      .replace(/[^a-zA-Z0-9]/g, '')
      .toLowerCase()
      .slice(0, 8) || 'user';
  const slug = sanitizeCloudEnvSlug(name);
  return `cake_cloudenv_${shortUserId}_${slug}`;
}

function parseDockerEndpoint(rawHost: string | undefined): {
  readonly socketPath?: string;
  readonly hostname?: string;
  readonly port?: number;
} {
  const trimmed = rawHost?.trim() ?? '';
  if (trimmed === '') {
    return { socketPath: '/var/run/docker.sock' };
  }
  if (trimmed.startsWith('unix://')) {
    return { socketPath: trimmed.slice('unix://'.length) || '/var/run/docker.sock' };
  }
  if (trimmed.startsWith('/')) {
    return { socketPath: trimmed };
  }
  const normalized = trimmed.replace(/^tcp:\/\//i, 'http://');
  const parsed = new URL(normalized);
  if (parsed.protocol !== 'http:') {
    throw new Error(`Unsupported DOCKER_HOST protocol: ${parsed.protocol}`);
  }
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 2375;
  return {
    hostname: parsed.hostname,
    port: Number.isInteger(port) && port > 0 ? port : 2375,
  };
}

/**
 * Default Docker Engine HTTP transport built purely on `node:http` (TCP or Unix socket).
 */
export function createNodeDockerRequest(dockerHost?: string): DockerRequestFn {
  const endpoint = parseDockerEndpoint(dockerHost ?? process.env.DOCKER_HOST);

  return (req: DockerHttpRequest): Promise<DockerHttpResponse> => {
    return new Promise<DockerHttpResponse>((resolve, reject) => {
      const payload = req.body !== undefined ? JSON.stringify(req.body) : undefined;
      const headers: Record<string, string | number> = {};
      if (payload !== undefined) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
      }

      const timeoutMs = req.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
      const options: http.RequestOptions = {
        ...(endpoint.socketPath !== undefined
          ? { socketPath: endpoint.socketPath }
          : { hostname: endpoint.hostname, port: endpoint.port }),
        path: req.path,
        method: req.method,
        headers,
      };

      const httpReq = http.request(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 500,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => reject(err));
      });

      httpReq.setTimeout(timeoutMs, () => {
        httpReq.destroy(new Error(`Docker Engine request timed out (${req.method} ${req.path})`));
      });
      httpReq.on('error', (err) => reject(err));

      if (payload !== undefined) {
        httpReq.write(payload);
      }
      httpReq.end();
    });
  };
}

function parseDockerErrorMessage(body: string, fallback: string): string {
  if (!body) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(body) as { message?: string };
    if (typeof parsed.message === 'string' && parsed.message.trim() !== '') {
      return parsed.message.trim();
    }
  } catch {
    // Plain text response body.
  }
  return body.slice(0, 300);
}

/**
 * Hub-side Cloud Environment Manager talking directly to the Docker Engine HTTP API
 * over `DOCKER_HOST` (`tcp://cake-socket-proxy:2375` / `http://...`) or `/var/run/docker.sock`.
 */
export class CloudEnvManager {
  readonly image: string;
  readonly network: string;
  readonly hubInternalUrl: string;
  readonly #request: DockerRequestFn;

  constructor(options: CloudEnvManagerOptions = {}) {
    this.image =
      options.image?.trim() ||
      process.env.CAKE_CLOUD_ENV_IMAGE?.trim() ||
      DEFAULT_CLOUD_ENV_IMAGE;
    this.network =
      options.network?.trim() ||
      process.env.CAKE_CLOUD_ENV_NETWORK?.trim() ||
      DEFAULT_CLOUD_ENV_NETWORK;
    this.hubInternalUrl =
      options.hubInternalUrl?.trim() ||
      process.env.CAKE_INTERNAL_HUB_URL?.trim() ||
      DEFAULT_INTERNAL_HUB_URL;
    this.#request = options.dockerRequest ?? createNodeDockerRequest(options.dockerHost);
  }

  /**
   * Checks whether the Docker Engine API (or socket proxy) is reachable within 2 seconds.
   */
  async probeAvailable(): Promise<boolean> {
    try {
      const ping = await this.#request({
        method: 'GET',
        path: '/_ping',
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      if (ping.statusCode >= 200 && ping.statusCode < 300) {
        return true;
      }
      const version = await this.#request({
        method: 'GET',
        path: '/version',
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      return version.statusCode >= 200 && version.statusCode < 300;
    } catch {
      return false;
    }
  }

  /**
   * Ensures volume & network exist, creates a resource-limited Cloud Env container,
   * starts it, and returns the container ID + persistent volume name.
   */
  async createCloudEnv(input: CreateCloudEnvInput): Promise<CreatedCloudEnvResult> {
    const slug = sanitizeCloudEnvSlug(input.name);
    const shortUserId =
      input.userId
        .replace(/[^a-zA-Z0-9]/g, '')
        .toLowerCase()
        .slice(0, 8) || 'user';
    const volumeName = buildCloudEnvVolumeName(input.userId, input.name);
    const containerName = `cake-env-${shortUserId}-${slug}-${crypto.randomBytes(3).toString('hex')}`;
    const effectiveHubUrl = input.hubInternalUrl?.trim() || this.hubInternalUrl;
    const preinstallList = (input.preinstallAcp ?? []).join(',');

    await this.#ensureVolume(volumeName, input.userId, input.name);
    await this.#ensureNetwork(this.network);

    const createPayload = {
      Image: this.image,
      Labels: {
        'cake.managed': 'true',
        'cake.userId': input.userId,
        'cake.envName': input.name,
      },
      Env: [
        `CAKE_HUB_URL=${effectiveHubUrl}`,
        `CAKE_PAIR_CODE=${input.pairCode}`,
        `CAKE_WORKER_NAME=${input.name}`,
        'CAKE_WORKER_KIND=docker',
        'CAKE_WORKER_ROOT=/home/cake/workspace',
        `CAKE_PREINSTALL_ACP=${preinstallList}`,
      ],
      HostConfig: {
        Memory: CLOUD_ENV_MEMORY_BYTES,
        NanoCpus: CLOUD_ENV_NANO_CPUS,
        RestartPolicy: { Name: 'unless-stopped' },
        Binds: [`${volumeName}:/home/cake`],
        NetworkMode: this.network,
      },
    };

    const createPath = `/containers/create?name=${encodeURIComponent(containerName)}`;
    let createRes = await this.#request({
      method: 'POST',
      path: createPath,
      body: createPayload,
    });

    // Auto-pull the Cloud Env image once if not cached locally yet.
    if (createRes.statusCode === 404) {
      await this.#pullImage(this.image);
      createRes = await this.#request({
        method: 'POST',
        path: createPath,
        body: createPayload,
      });
    }

    if (createRes.statusCode < 200 || createRes.statusCode >= 300) {
      throw new DockerApiError(
        `Failed to create cloud env container: ${parseDockerErrorMessage(
          createRes.body,
          `HTTP ${createRes.statusCode}`,
        )}`,
        createRes.statusCode,
      );
    }

    const parsed = JSON.parse(createRes.body) as { Id?: string };
    if (!parsed.Id) {
      throw new DockerApiError('Docker Engine did not return a container Id.', 500);
    }

    await this.startContainer(parsed.Id);
    return {
      containerId: parsed.Id,
      volumeName,
      state: 'running',
    };
  }

  async startContainer(containerId: string): Promise<void> {
    const res = await this.#request({
      method: 'POST',
      path: `/containers/${encodeURIComponent(containerId)}/start`,
    });
    if (res.statusCode !== 204 && res.statusCode !== 304 && (res.statusCode < 200 || res.statusCode >= 300)) {
      throw new DockerApiError(
        `Failed to start container ${containerId}: ${parseDockerErrorMessage(
          res.body,
          `HTTP ${res.statusCode}`,
        )}`,
        res.statusCode,
      );
    }
  }

  async stopContainer(containerId: string): Promise<void> {
    const res = await this.#request({
      method: 'POST',
      path: `/containers/${encodeURIComponent(containerId)}/stop?t=10`,
    });
    if (res.statusCode !== 204 && res.statusCode !== 304 && (res.statusCode < 200 || res.statusCode >= 300)) {
      throw new DockerApiError(
        `Failed to stop container ${containerId}: ${parseDockerErrorMessage(
          res.body,
          `HTTP ${res.statusCode}`,
        )}`,
        res.statusCode,
      );
    }
  }

  async removeContainer(containerId: string, deleteVolume = false): Promise<void> {
    let volumesToDelete: string[] = [];
    if (deleteVolume) {
      const inspectRes = await this.#request({
        method: 'GET',
        path: `/containers/${encodeURIComponent(containerId)}/json`,
      });
      if (inspectRes.statusCode >= 200 && inspectRes.statusCode < 300) {
        try {
          const info = JSON.parse(inspectRes.body) as {
            Mounts?: Array<{ Type?: string; Name?: string }>;
          };
          volumesToDelete = (info.Mounts ?? [])
            .filter(
              (m) =>
                m.Type === 'volume' &&
                typeof m.Name === 'string' &&
                m.Name.startsWith('cake_cloudenv_'),
            )
            .map((m) => m.Name as string);
        } catch {
          volumesToDelete = [];
        }
      }
    }

    const delRes = await this.#request({
      method: 'DELETE',
      path: `/containers/${encodeURIComponent(containerId)}?force=true`,
    });
    if (delRes.statusCode !== 404 && (delRes.statusCode < 200 || delRes.statusCode >= 300)) {
      throw new DockerApiError(
        `Failed to remove container ${containerId}: ${parseDockerErrorMessage(
          delRes.body,
          `HTTP ${delRes.statusCode}`,
        )}`,
        delRes.statusCode,
      );
    }

    for (const volumeName of volumesToDelete) {
      await this.#request({
        method: 'DELETE',
        path: `/volumes/${encodeURIComponent(volumeName)}`,
      }).catch(() => undefined);
    }
  }

  async inspectState(containerId: string): Promise<CloudEnvContainerState | null> {
    const res = await this.#request({
      method: 'GET',
      path: `/containers/${encodeURIComponent(containerId)}/json`,
    });
    if (res.statusCode === 404) {
      return null;
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new DockerApiError(
        `Failed to inspect container ${containerId}: ${parseDockerErrorMessage(
          res.body,
          `HTTP ${res.statusCode}`,
        )}`,
        res.statusCode,
      );
    }

    const info = JSON.parse(res.body) as {
      State?: {
        Status?: string;
        Running?: boolean;
        Restarting?: boolean;
        ExitCode?: number;
        Error?: string;
      };
    };
    const state = info.State;
    if (!state) {
      return 'stopped';
    }
    if (state.Running === true) {
      return 'running';
    }
    if (state.Status === 'created' || state.Restarting === true) {
      return 'creating';
    }
    if (
      state.Status === 'dead' ||
      (typeof state.Error === 'string' && state.Error.trim() !== '') ||
      (typeof state.ExitCode === 'number' && state.ExitCode !== 0 && state.Status === 'exited')
    ) {
      return 'error';
    }
    return 'stopped';
  }

  async #ensureVolume(volumeName: string, userId: string, envName: string): Promise<void> {
    const check = await this.#request({
      method: 'GET',
      path: `/volumes/${encodeURIComponent(volumeName)}`,
    });
    if (check.statusCode >= 200 && check.statusCode < 300) {
      return;
    }
    if (check.statusCode !== 404) {
      throw new DockerApiError(
        `Failed to inspect volume ${volumeName}: ${parseDockerErrorMessage(
          check.body,
          `HTTP ${check.statusCode}`,
        )}`,
        check.statusCode,
      );
    }

    const create = await this.#request({
      method: 'POST',
      path: '/volumes/create',
      body: {
        Name: volumeName,
        Labels: {
          'cake.managed': 'true',
          'cake.userId': userId,
          'cake.envName': envName,
        },
      },
    });
    if (create.statusCode < 200 || create.statusCode >= 300) {
      throw new DockerApiError(
        `Failed to create volume ${volumeName}: ${parseDockerErrorMessage(
          create.body,
          `HTTP ${create.statusCode}`,
        )}`,
        create.statusCode,
      );
    }
  }

  async #ensureNetwork(networkName: string): Promise<void> {
    const check = await this.#request({
      method: 'GET',
      path: `/networks/${encodeURIComponent(networkName)}`,
    });
    if (check.statusCode >= 200 && check.statusCode < 300) {
      return;
    }
    if (check.statusCode !== 404) {
      throw new DockerApiError(
        `Failed to inspect network ${networkName}: ${parseDockerErrorMessage(
          check.body,
          `HTTP ${check.statusCode}`,
        )}`,
        check.statusCode,
      );
    }

    const create = await this.#request({
      method: 'POST',
      path: '/networks/create',
      body: {
        Name: networkName,
        CheckDuplicate: true,
        Driver: 'bridge',
        Labels: {
          'cake.managed': 'true',
        },
      },
    });
    if (create.statusCode !== 409 && (create.statusCode < 200 || create.statusCode >= 300)) {
      throw new DockerApiError(
        `Failed to create network ${networkName}: ${parseDockerErrorMessage(
          create.body,
          `HTTP ${create.statusCode}`,
        )}`,
        create.statusCode,
      );
    }
  }

  async #pullImage(image: string): Promise<void> {
    const res = await this.#request({
      method: 'POST',
      path: `/images/create?fromImage=${encodeURIComponent(image)}`,
      timeoutMs: IMAGE_PULL_TIMEOUT_MS,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new DockerApiError(
        `Failed to pull cloud env image '${image}': ${parseDockerErrorMessage(
          res.body,
          `HTTP ${res.statusCode}`,
        )}`,
        res.statusCode,
      );
    }
  }
}
