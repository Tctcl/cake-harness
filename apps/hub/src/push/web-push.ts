import fs from 'node:fs/promises';
import path from 'node:path';
import type { PushEventKind } from '@cake/shared';
import {
  generateVAPIDKeys,
  sendNotification,
  type PushSubscription,
  type RequestOptions,
} from 'web-push';
import type { HubStore } from '../db/store.js';

export const MAX_PUSH_PAYLOAD_BYTES = 3800; // Strictly under 4 KB W3C Web Push limit

const HIGH_SIGNAL_EVENTS = new Set<PushEventKind>([
  'approval_needed',
  'plan_ready',
  'run_completed',
  'run_failed',
]);

export interface VapidKeyPair {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

export type PushSender = (
  subscription: PushSubscription,
  payload: string,
  options: RequestOptions,
) => Promise<unknown>;

export interface WebPushServiceOptions {
  readonly store: HubStore;
  readonly dataDir: string;
  readonly ephemeral?: boolean | undefined;
  readonly sender?: PushSender | undefined;
}

export interface PushNotifyPayload {
  readonly threadId: string;
  readonly title: string;
  readonly body: string;
}

export interface PushNotifyResult {
  readonly sent: number;
  readonly pruned: number;
  readonly skipped: boolean;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text;
  }
  const suffix = '…';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const limit = Math.max(0, maxBytes - suffixBytes);
  let out = '';
  let used = 0;
  for (const ch of text) {
    const len = Buffer.byteLength(ch, 'utf8');
    if (used + len > limit) {
      break;
    }
    out += ch;
    used += len;
  }
  return `${out}${suffix}`;
}

function serializeBoundedPayload(
  kind: PushEventKind,
  payload: PushNotifyPayload,
): string {
  const ts = new Date().toISOString();
  let title = truncateUtf8(payload.title.trim() || 'Cake', 160);
  let body = payload.body.trim();

  const build = (t: string, b: string): string =>
    JSON.stringify({
      kind,
      threadId: payload.threadId,
      title: t,
      body: b,
      url: `/?screen=chat&thread=${encodeURIComponent(payload.threadId)}`,
      ts,
    });

  let serialized = build(title, body);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_PUSH_PAYLOAD_BYTES) {
    return serialized;
  }

  // Binary search / shrink body cleanly to stay strictly < 4 KB.
  const overhead = Buffer.byteLength(build(title, ''), 'utf8');
  const remainingForBody = Math.max(0, MAX_PUSH_PAYLOAD_BYTES - overhead);
  body = truncateUtf8(body, remainingForBody);
  serialized = build(title, body);

  if (Buffer.byteLength(serialized, 'utf8') > MAX_PUSH_PAYLOAD_BYTES) {
    title = truncateUtf8(title, 64);
    body = truncateUtf8(body, Math.max(0, MAX_PUSH_PAYLOAD_BYTES - Buffer.byteLength(build(title, ''), 'utf8')));
    serialized = build(title, body);
  }

  return serialized;
}

function extractStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') {
    return undefined;
  }
  const code = (err as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' ? code : undefined;
}

async function loadOrCreateVapidKeys(
  dataDir: string,
  ephemeral: boolean,
): Promise<VapidKeyPair> {
  const subject =
    process.env.CAKE_VAPID_SUBJECT?.trim() || 'mailto:cake@localhost';
  const envPublic = process.env.CAKE_VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.CAKE_VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    return { publicKey: envPublic, privateKey: envPrivate, subject };
  }

  if (ephemeral) {
    const generated = generateVAPIDKeys();
    return {
      publicKey: generated.publicKey,
      privateKey: generated.privateKey,
      subject,
    };
  }

  await fs.mkdir(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, '.vapid-keys.json');

  try {
    const raw = await fs.readFile(keyPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<VapidKeyPair>;
    if (
      typeof parsed.publicKey === 'string' &&
      parsed.publicKey.length > 0 &&
      typeof parsed.privateKey === 'string' &&
      parsed.privateKey.length > 0
    ) {
      return {
        publicKey: parsed.publicKey,
        privateKey: parsed.privateKey,
        subject:
          typeof parsed.subject === 'string' && parsed.subject.length > 0
            ? parsed.subject
            : subject,
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  const generated = generateVAPIDKeys();
  const created: VapidKeyPair = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
  };

  await fs
    .writeFile(keyPath, `${JSON.stringify(created, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    })
    .catch(async (err: NodeJS.ErrnoException) => {
      if (err.code === 'EEXIST') {
        return;
      }
      throw err;
    });
  await fs.chmod(keyPath, 0o600).catch(() => undefined);

  const persisted = JSON.parse(await fs.readFile(keyPath, 'utf8')) as VapidKeyPair;
  return persisted;
}

/**
 * Self-hosted W3C VAPID Web Push service.
 * Fires strictly on the 4 high-signal events (`approval_needed`, `plan_ready`,
 * `run_completed`, `run_failed`), bounds payloads under 4 KB, and auto-prunes
 * expired 404/410 push subscriptions.
 */
export class WebPushService {
  readonly #store: HubStore;
  readonly #vapid: VapidKeyPair;
  #sender: PushSender;

  private constructor(
    store: HubStore,
    vapid: VapidKeyPair,
    sender: PushSender,
  ) {
    this.#store = store;
    this.#vapid = vapid;
    this.#sender = sender;
  }

  static async open(options: WebPushServiceOptions): Promise<WebPushService> {
    const vapid = await loadOrCreateVapidKeys(
      options.dataDir,
      options.ephemeral === true,
    );
    const sender: PushSender =
      options.sender ??
      ((sub, payload, reqOpts) => sendNotification(sub, payload, reqOpts));
    return new WebPushService(options.store, vapid, sender);
  }

  get publicKey(): string {
    return this.#vapid.publicKey;
  }

  setSender(sender: PushSender): void {
    this.#sender = sender;
  }

  async notify(
    userId: string,
    kind: PushEventKind,
    payload: PushNotifyPayload,
  ): Promise<PushNotifyResult> {
    if (!HIGH_SIGNAL_EVENTS.has(kind)) {
      return { sent: 0, pruned: 0, skipped: true };
    }

    const subs = await this.#store.listPushSubscriptions(userId);
    if (subs.length === 0) {
      return { sent: 0, pruned: 0, skipped: false };
    }

    const jsonPayload = serializeBoundedPayload(kind, payload);
    const reqOptions: RequestOptions = {
      vapidDetails: {
        subject: this.#vapid.subject,
        publicKey: this.#vapid.publicKey,
        privateKey: this.#vapid.privateKey,
      },
      TTL: 60 * 60,
    };

    let sent = 0;
    let pruned = 0;

    await Promise.all(
      subs.map(async (sub) => {
        try {
          await this.#sender(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.keys.p256dh,
                auth: sub.keys.auth,
              },
            },
            jsonPayload,
            reqOptions,
          );
          sent += 1;
        } catch (err) {
          const status = extractStatusCode(err);
          if (status === 404 || status === 410) {
            await this.#store
              .deletePushSubscription(userId, sub.endpoint)
              .catch(() => undefined);
            pruned += 1;
          }
        }
      }),
    );

    return { sent, pruned, skipped: false };
  }
}
