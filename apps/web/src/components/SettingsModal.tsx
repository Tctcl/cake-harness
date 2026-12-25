import { useEffect, useRef, useState, type RefObject } from 'react';
import type {
  ApiKeySummary,
  BridgedMcpTool,
  CustomEndpointRecord,
  InstanceInfo,
  InvitePublic,
  ProjectMemberRecord,
  ProjectRecord,
  PushSubscriptionSummary,
  RemoteMcpServerRecord,
  ShareLinkRecord,
  UserPublic,
  WorkerRecord,
} from '@cake/shared';
import {
  addCustomEndpoint,
  addKey,
  addProjectMember,
  addRemoteMcpServer,
  createInvite,
  deleteCustomEndpoint,
  deleteInvite,
  deleteKey,
  deleteRemoteMcpServer,
  getVapidPublicKey,
  listCustomEndpoints,
  listInvites,
  listKeys,
  listOwnerShares,
  listProjectMembers,
  listPushSubscriptions,
  listRemoteMcpServers,
  listWorkerMcpTools,
  removeProjectMember,
  revokeShareLink,
  subscribePush,
  testRemoteMcpServer,
  unsubscribePush,
  updateRemoteMcpServer,
} from '../api/client.ts';
import { formatRelativeDate, getAcpAgentLabel } from '../lib/format.ts';
import { applyTheme, type ThemePreference } from '../lib/theme.ts';
import { AGENT_MODEL_OPTIONS, buildCustomEndpointOptions } from './Composer.tsx';
import { CloseIcon } from './NavIcons.tsx';

function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) {
    return '';
  }
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return window
    .btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function formatEndpointLabel(endpoint: string): string {
  try {
    const parsed = new URL(endpoint);
    const suffix = endpoint.slice(-8);
    return `${parsed.host} (…${suffix})`;
  } catch {
    return endpoint.length > 36 ? `${endpoint.slice(0, 24)}…${endpoint.slice(-8)}` : endpoint;
  }
}

function slugifyProviderId(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 64);
  return cleaned || 'custom';
}

function normalizeMcpUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export type SettingsTab = 'account' | 'keys' | 'agents' | 'mcp' | 'alerts';

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab | undefined;
  instanceInfo?: InstanceInfo | null | undefined;
  user: UserPublic;
  workers: WorkerRecord[];
  projects?: ProjectRecord[] | undefined;
  customEndpoints?: CustomEndpointRecord[] | undefined;
  onCustomEndpointsChange?: ((endpoints: CustomEndpointRecord[]) => void) | undefined;
  onKeysChanged?: ((hasKeys: boolean) => void) | undefined;
  onShareRevoked?: ((token: string) => void) | undefined;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  defaultModelId: string;
  onDefaultModelChange: (modelId: string) => void;
  onLogout: () => Promise<void>;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  fallbackReturnFocusRef?: RefObject<HTMLButtonElement | null> | undefined;
}

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'keys', label: 'API keys' },
  { id: 'agents', label: 'Agents' },
  { id: 'mcp', label: 'MCP' },
  { id: 'alerts', label: 'Alerts & look' },
];

const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'google', label: 'Google' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'opencode-go', label: 'OpenCode Go' },
];

const ENDPOINT_PRESETS = [
  { label: 'Ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: 'qwen3-coder', isLocal: true },
  { label: 'llama.cpp', name: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1', models: 'local-model', isLocal: true },
  { label: 'vLLM', name: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1', models: 'qwen3-32b', isLocal: true },
  { label: 'OpenRouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: 'anthropic/claude-sonnet-4.5', isLocal: false },
];

export function SettingsModal({
  open,
  initialTab,
  instanceInfo = null,
  user,
  workers,
  projects = [],
  customEndpoints: propEndpoints,
  onCustomEndpointsChange,
  onKeysChanged,
  onShareRevoked,
  theme,
  onThemeChange,
  defaultModelId,
  onDefaultModelChange,
  onLogout,
  onClose,
  returnFocusRef,
  fallbackReturnFocusRef,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'account');
  const [invites, setInvites] = useState<InvitePublic[]>([]);
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [localEndpoints, setLocalEndpoints] = useState<CustomEndpointRecord[]>([]);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [creatingInvite, setCreatingInvite] = useState(false);

  const [addingProvider, setAddingProvider] = useState<string | null>(null);
  const [keyLabel, setKeyLabel] = useState('');
  const [keySecret, setKeySecret] = useState('');
  const [savingKey, setSavingKey] = useState(false);

  const [addingEndpoint, setAddingEndpoint] = useState(false);
  const [epName, setEpName] = useState('');
  const [epBaseUrl, setEpBaseUrl] = useState('');
  const [epModels, setEpModels] = useState('');
  const [epApiKey, setEpApiKey] = useState('');
  const [epIsLocal, setEpIsLocal] = useState(true);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [deletingEndpointId, setDeletingEndpointId] = useState<string | null>(null);

  const [remoteMcpServers, setRemoteMcpServers] = useState<RemoteMcpServerRecord[]>([]);
  const [loadingRemoteMcp, setLoadingRemoteMcp] = useState(false);
  const [addingRemoteMcp, setAddingRemoteMcp] = useState(false);
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpToken, setMcpToken] = useState('');
  const [savingRemoteMcp, setSavingRemoteMcp] = useState(false);
  const [testingRemoteMcpId, setTestingRemoteMcpId] = useState<string | null>(null);
  const [togglingRemoteMcpId, setTogglingRemoteMcpId] = useState<string | null>(null);
  const [deletingRemoteMcpId, setDeletingRemoteMcpId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [copiedAcpSnippet, setCopiedAcpSnippet] = useState(false);
  const [expandedMcpKey, setExpandedMcpKey] = useState<string | null>(null);
  const [mcpToolsByWorker, setMcpToolsByWorker] = useState<Record<string, BridgedMcpTool[]>>({});
  const [loadingMcpWorkerId, setLoadingMcpWorkerId] = useState<string | null>(null);

  const pushSupported = isWebPushSupported();
  const [vapidState, setVapidState] = useState<{ publicKey: string; enabled: boolean } | null>(
    null,
  );
  const [pushSubscriptions, setPushSubscriptions] = useState<PushSubscriptionSummary[]>([]);
  const [currentPushEndpoint, setCurrentPushEndpoint] = useState<string | null>(null);
  const [loadingPush, setLoadingPush] = useState(false);
  const [togglingPush, setTogglingPush] = useState(false);
  const [removingPushId, setRemovingPushId] = useState<string | null>(null);

  const ownedProjects = projects.filter((p) => p.userId === user.id);
  const [memberProjectId, setMemberProjectId] = useState<string>('');
  const [projectMembers, setProjectMembers] = useState<ProjectMemberRecord[]>([]);
  const [memberUsername, setMemberUsername] = useState('');
  const [savingMember, setSavingMember] = useState(false);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);

  const [ownerShares, setOwnerShares] = useState<ShareLinkRecord[]>([]);
  const [revokingShareToken, setRevokingShareToken] = useState<string | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const mcpTokenInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  const isBusy =
    savingKey ||
    savingEndpoint ||
    deletingEndpointId !== null ||
    creatingInvite ||
    savingMember ||
    removingMemberId !== null ||
    revokingShareToken !== null ||
    togglingPush ||
    removingPushId !== null ||
    savingRemoteMcp ||
    testingRemoteMcpId !== null ||
    togglingRemoteMcpId !== null ||
    deletingRemoteMcpId !== null;

  useEffect(() => {
    if (open) {
      if (!wasOpenRef.current && initialTab) {
        setTab(initialTab);
      }
      wasOpenRef.current = true;
      closeBtnRef.current?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const primary = returnFocusRef.current;
      if (primary && primary.offsetParent !== null) {
        primary.focus();
      } else {
        fallbackReturnFocusRef?.current?.focus();
      }
    }
  }, [open, initialTab, returnFocusRef, fallbackReturnFocusRef]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isBusy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isBusy, onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setError(null);
    if (tab === 'account' && user.isAdmin) {
      void listInvites()
        .then(setInvites)
        .catch(() => {});
    }
    if (tab === 'account') {
      const targetProjId =
        memberProjectId && ownedProjects.some((p) => p.id === memberProjectId)
          ? memberProjectId
          : (ownedProjects[0]?.id ?? '');
      if (targetProjId && targetProjId !== memberProjectId) {
        setMemberProjectId(targetProjId);
      }
      if (targetProjId) {
        void listProjectMembers(targetProjId)
          .then(setProjectMembers)
          .catch(() => setProjectMembers([]));
      } else {
        setProjectMembers([]);
      }
    }
    if (tab === 'keys') {
      void listKeys()
        .then((nextKeys) => {
          setKeys(nextKeys);
          onKeysChanged?.(nextKeys.length > 0);
        })
        .catch(() => {});
      void listCustomEndpoints()
        .then((endpoints) => {
          setLocalEndpoints(endpoints);
          onCustomEndpointsChange?.(endpoints);
        })
        .catch(() => {});
    }
    if (tab === 'mcp') {
      setLoadingRemoteMcp(true);
      void listRemoteMcpServers()
        .then(setRemoteMcpServers)
        .catch(() => {})
        .finally(() => setLoadingRemoteMcp(false));
    }
    if (tab === 'alerts') {
      setLoadingPush(true);
      void listOwnerShares()
        .then((list) => setOwnerShares(list.filter((s) => !s.revokedAt)))
        .catch(() => {});
      void Promise.allSettled([
        getVapidPublicKey(),
        listPushSubscriptions(),
        pushSupported
          ? navigator.serviceWorker
              .getRegistration('/sw.js')
              .then((reg) => reg?.pushManager.getSubscription() ?? null)
          : Promise.resolve(null),
      ])
        .then(([vapidRes, subsRes, browserSubRes]) => {
          if (vapidRes.status === 'fulfilled') {
            setVapidState(vapidRes.value);
          }
          if (subsRes.status === 'fulfilled') {
            setPushSubscriptions(subsRes.value);
          }
          if (browserSubRes.status === 'fulfilled') {
            setCurrentPushEndpoint(browserSubRes.value?.endpoint ?? null);
          }
        })
        .finally(() => {
          setLoadingPush(false);
        });
    }
  }, [open, tab, user.isAdmin, pushSupported]);

  if (!open) {
    return null;
  }

  const handleCreateInvite = async (): Promise<void> => {
    if (creatingInvite) {
      return;
    }
    setCreatingInvite(true);
    setError(null);
    try {
      const invite = await createInvite({ expiresInDays: 7 });
      setInvites((prev) => [invite, ...prev]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create invite.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleCopyInvite = async (token: string): Promise<void> => {
    const inviteUrl = `${window.location.origin}/?invite=${encodeURIComponent(token)}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedToken(token);
      window.setTimeout(() => setCopiedToken((curr) => (curr === token ? null : curr)), 2000);
    } catch {
      setError(`Copy this invite link: ${inviteUrl}`);
    }
  };

  const handleRevokeInvite = async (token: string): Promise<void> => {
    try {
      await deleteInvite(token);
      setInvites((prev) => prev.filter((inv) => inv.token !== token));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke invite.');
    }
  };

  const handleSaveKey = async (providerId: string): Promise<void> => {
    const trimmedKey = keySecret.trim();
    if (!trimmedKey || savingKey) {
      return;
    }
    setSavingKey(true);
    setError(null);
    try {
      const providerLabel = PROVIDERS.find((p) => p.id === providerId)?.label ?? providerId;
      const saved = await addKey({
        provider: providerId,
        label: keyLabel.trim() || providerLabel,
        apiKey: trimmedKey,
      });
      setKeys((prev) => {
        const next = [saved, ...prev.filter((k) => k.id !== saved.id)];
        onKeysChanged?.(next.length > 0);
        return next;
      });
      setAddingProvider(null);
      setKeyLabel('');
      setKeySecret('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save key.');
    } finally {
      setSavingKey(false);
    }
  };

  const handleDeleteKey = async (id: string): Promise<void> => {
    try {
      await deleteKey(id);
      setKeys((prev) => {
        const next = prev.filter((k) => k.id !== id);
        onKeysChanged?.(next.length > 0);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete key.');
    }
  };

  const customEndpoints = propEndpoints ?? localEndpoints;
  const customEndpointModelOptions = buildCustomEndpointOptions(customEndpoints);

  const updateEndpointsState = (next: CustomEndpointRecord[]): void => {
    setLocalEndpoints(next);
    onCustomEndpointsChange?.(next);
  };

  const handleSaveEndpoint = async (): Promise<void> => {
    const name = epName.trim();
    const baseUrl = epBaseUrl.trim();
    const models = epModels
      .split(',')
      .map((m) => m.trim())
      .filter((m) => m.length > 0);
    if (!name || !baseUrl || models.length === 0 || savingEndpoint) {
      return;
    }
    setSavingEndpoint(true);
    setError(null);
    try {
      const created = await addCustomEndpoint({
        name,
        providerId: slugifyProviderId(name),
        baseUrl,
        models,
        ...(epApiKey.trim() ? { apiKey: epApiKey.trim() } : {}),
        isLocal: epIsLocal,
      });
      updateEndpointsState([
        created,
        ...customEndpoints.filter((ep) => ep.id !== created.id),
      ]);
      setAddingEndpoint(false);
      setEpName('');
      setEpBaseUrl('');
      setEpModels('');
      setEpApiKey('');
      setEpIsLocal(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save endpoint.');
    } finally {
      setSavingEndpoint(false);
    }
  };

  const handleDeleteEndpoint = async (id: string): Promise<void> => {
    if (deletingEndpointId) {
      return;
    }
    setDeletingEndpointId(id);
    setError(null);
    try {
      await deleteCustomEndpoint(id);
      updateEndpointsState(customEndpoints.filter((ep) => ep.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete endpoint.');
    } finally {
      setDeletingEndpointId(null);
    }
  };

  const activeWorkers = workers.filter((w) => w.status !== 'revoked');
  const detectedAcpRows = activeWorkers.flatMap((worker) =>
    worker.acpAgents.map((agent) => ({ worker, agent })),
  );
  const bridgedMcpRows = activeWorkers.flatMap((worker) =>
    worker.mcpServers.map((server) => ({ worker, server })),
  );
  const cakeAgentAcpCommand = `cake-agent --acp --hub ${window.location.origin}`;

  const handleCopyAcpSnippet = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(cakeAgentAcpCommand);
      setCopiedAcpSnippet(true);
      window.setTimeout(() => setCopiedAcpSnippet(false), 2000);
    } catch {
      setError(`Copy this command: ${cakeAgentAcpCommand}`);
    }
  };

  const handleTogglePush = async (): Promise<void> => {
    if (!pushSupported || togglingPush) {
      return;
    }
    setTogglingPush(true);
    setError(null);
    try {
      if (currentPushEndpoint) {
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          await sub.unsubscribe();
        }
        await unsubscribePush(currentPushEndpoint);
        setPushSubscriptions((prev) =>
          prev.filter((s) => s.endpoint !== currentPushEndpoint),
        );
        setCurrentPushEndpoint(null);
        return;
      }

      if (!vapidState?.enabled || !vapidState.publicKey) {
        setError('Web push notifications are not enabled on this Hub.');
        return;
      }

      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (permission !== 'granted') {
        setError('Browser notification permission was denied. Allow notifications in site settings to enable alerts.');
        return;
      }

      const registration = await navigator.serviceWorker.register('/sw.js', {
        scope: '/',
      });
      await navigator.serviceWorker.ready;

      const existing = await registration.pushManager.getSubscription();
      const subscription =
        existing ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidState.publicKey),
        }));

      const json = subscription.toJSON();
      const p256dh =
        json.keys?.p256dh ||
        arrayBufferToBase64Url(subscription.getKey('p256dh'));
      const auth =
        json.keys?.auth || arrayBufferToBase64Url(subscription.getKey('auth'));
      if (!p256dh || !auth) {
        throw new Error('Browser did not return push encryption keys.');
      }

      const saved = await subscribePush({
        endpoint: subscription.endpoint,
        keys: { p256dh, auth },
      });
      setCurrentPushEndpoint(saved.endpoint);
      setPushSubscriptions((prev) => [
        saved,
        ...prev.filter((s) => s.endpoint !== saved.endpoint),
      ]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not update browser push notification settings.',
      );
    } finally {
      setTogglingPush(false);
    }
  };

  const handleRemovePushSubscription = async (
    sub: PushSubscriptionSummary,
  ): Promise<void> => {
    if (removingPushId) {
      return;
    }
    setRemovingPushId(sub.id);
    setError(null);
    try {
      if (pushSupported && sub.endpoint === currentPushEndpoint) {
        const reg = await navigator.serviceWorker.getRegistration('/sw.js');
        const browserSub = await reg?.pushManager.getSubscription();
        if (browserSub) {
          await browserSub.unsubscribe();
        }
        setCurrentPushEndpoint(null);
      }
      await unsubscribePush(sub.endpoint);
      setPushSubscriptions((prev) => prev.filter((item) => item.id !== sub.id));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not remove push subscription.',
      );
    } finally {
      setRemovingPushId(null);
    }
  };

  const handleSelectMemberProject = (projectId: string): void => {
    setMemberProjectId(projectId);
    setError(null);
    if (!projectId) {
      setProjectMembers([]);
      return;
    }
    void listProjectMembers(projectId)
      .then(setProjectMembers)
      .catch(() => setProjectMembers([]));
  };

  const handleAddProjectMember = async (): Promise<void> => {
    const trimmed = memberUsername.trim();
    if (!memberProjectId || !trimmed || savingMember) {
      return;
    }
    setSavingMember(true);
    setError(null);
    try {
      const member = await addProjectMember(memberProjectId, trimmed);
      setProjectMembers((prev) => [
        ...prev.filter((m) => m.userId !== member.userId),
        member,
      ]);
      setMemberUsername('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add member.');
    } finally {
      setSavingMember(false);
    }
  };

  const handleRemoveProjectMember = async (memberUserId: string): Promise<void> => {
    if (!memberProjectId || removingMemberId) {
      return;
    }
    setRemovingMemberId(memberUserId);
    setError(null);
    try {
      await removeProjectMember(memberProjectId, memberUserId);
      setProjectMembers((prev) => prev.filter((m) => m.userId !== memberUserId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove member.');
    } finally {
      setRemovingMemberId(null);
    }
  };

  const handleRevokeOwnerShare = async (token: string): Promise<void> => {
    if (revokingShareToken) {
      return;
    }
    setRevokingShareToken(token);
    setError(null);
    try {
      await revokeShareLink(token);
      setOwnerShares((prev) => prev.filter((s) => s.token !== token));
      onShareRevoked?.(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke share link.');
    } finally {
      setRevokingShareToken(null);
    }
  };

  const handleToggleMcpTools = async (workerId: string, serverId: string): Promise<void> => {
    const key = `${workerId}:${serverId}`;
    if (expandedMcpKey === key) {
      setExpandedMcpKey(null);
      return;
    }
    setExpandedMcpKey(key);
    setLoadingMcpWorkerId(workerId);
    setError(null);
    try {
      const tools = await listWorkerMcpTools(workerId);
      setMcpToolsByWorker((prev) => ({ ...prev, [workerId]: tools }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load bridged MCP tools.');
    } finally {
      setLoadingMcpWorkerId((curr) => (curr === workerId ? null : curr));
    }
  };

  const recommendedMcpPresets: Array<{
    id: string;
    name: string;
    url: string;
    subtitle: string;
  }> = [
    {
      id: 'dash',
      name:
        instanceInfo?.defaultDashMcpName ??
        (instanceInfo?.profile === 'business' ? 'Business Dash' : 'Personal Dash'),
      url: instanceInfo?.defaultDashMcpUrl ?? 'https://dash.tctcl.de/mcp',
      subtitle: 'Brands, projects, commitments & Compose deploys',
    },
    {
      id: 'context7',
      name: 'Context7',
      url: 'https://mcp.context7.com/mcp',
      subtitle: 'Always up-to-date framework & library documentation',
    },
    {
      id: 'github',
      name: 'GitHub',
      url: 'https://api.githubcopilot.com/mcp/',
      subtitle: 'Repositories, pull requests, issues & CI checks',
    },
  ];

  const handleUseMcpPreset = (preset: { name: string; url: string }): void => {
    setAddingRemoteMcp(true);
    setMcpName(preset.name);
    setMcpUrl(preset.url);
    setMcpToken('');
    setError(null);
    window.requestAnimationFrame(() => {
      mcpTokenInputRef.current?.focus();
    });
  };

  const handleAddRemoteMcp = async (): Promise<void> => {
    const name = mcpName.trim();
    const url = mcpUrl.trim();
    const authToken = mcpToken.trim();
    if (!name || !url || savingRemoteMcp) {
      return;
    }
    setSavingRemoteMcp(true);
    setError(null);
    try {
      const created = await addRemoteMcpServer({
        name,
        url,
        ...(authToken ? { authToken } : {}),
        enabled: true,
      });
      setRemoteMcpServers((prev) => [
        created,
        ...prev.filter((s) => s.id !== created.id),
      ]);
      setAddingRemoteMcp(false);
      setMcpName('');
      setMcpUrl('');
      setMcpToken('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add remote MCP server.');
    } finally {
      setSavingRemoteMcp(false);
    }
  };

  const handleTestRemoteMcp = async (serverId: string): Promise<void> => {
    if (testingRemoteMcpId) {
      return;
    }
    setTestingRemoteMcpId(serverId);
    setError(null);
    try {
      const res = await testRemoteMcpServer(serverId);
      if (res.server) {
        const updatedServer = res.server;
        setRemoteMcpServers((prev) =>
          prev.map((s) => (s.id === updatedServer.id ? updatedServer : s)),
        );
      } else {
        setRemoteMcpServers((prev) =>
          prev.map((s) =>
            s.id === serverId
              ? {
                  ...s,
                  lastStatus: res.ok ? 'online' : 'error',
                  lastError: res.ok ? null : (res.error ?? 'Connection failed'),
                  toolCount: res.toolCount ?? s.toolCount,
                }
              : s,
          ),
        );
      }
      if (!res.ok && res.error) {
        setError(res.error);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Remote MCP test failed.';
      setRemoteMcpServers((prev) =>
        prev.map((s) =>
          s.id === serverId ? { ...s, lastStatus: 'error', lastError: msg } : s,
        ),
      );
      setError(msg);
    } finally {
      setTestingRemoteMcpId(null);
    }
  };

  const handleToggleRemoteMcp = async (server: RemoteMcpServerRecord): Promise<void> => {
    if (togglingRemoteMcpId) {
      return;
    }
    setTogglingRemoteMcpId(server.id);
    setError(null);
    try {
      const updated = await updateRemoteMcpServer(server.id, {
        enabled: !server.enabled,
      });
      setRemoteMcpServers((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update remote MCP server.');
    } finally {
      setTogglingRemoteMcpId(null);
    }
  };

  const handleDeleteRemoteMcp = async (serverId: string): Promise<void> => {
    if (deletingRemoteMcpId) {
      return;
    }
    setDeletingRemoteMcpId(serverId);
    setError(null);
    try {
      await deleteRemoteMcpServer(serverId);
      setRemoteMcpServers((prev) => prev.filter((s) => s.id !== serverId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete remote MCP server.');
    } finally {
      setDeletingRemoteMcpId(null);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!isBusy) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="modal-card modal-card--settings"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-card__header">
          <h2 className="modal-card__title">Settings</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="cake-btn cake-btn--icon"
            aria-label="Close"
            style={{ marginLeft: 'auto' }}
            disabled={isBusy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="settings-body">
          <nav className="settings-nav" aria-label="Settings">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-current={tab === item.id ? 'page' : undefined}
                className={
                  tab === item.id
                    ? 'settings-nav__item settings-nav__item--active'
                    : 'settings-nav__item'
                }
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="settings-pane">
            {error && (
              <div className="auth-error" role="alert" style={{ marginBottom: '12px' }}>
                {error}
              </div>
            )}

            {tab === 'account' && (
              <div>
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Account</div>
                    <div className="settings-row__desc">
                      {user.isAdmin ? 'Admin on this Hub' : 'Invited member'}
                    </div>
                  </div>
                  <div className="settings-row__right">
                    <span>{user.username}</span>
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      onClick={() => {
                        void onLogout();
                      }}
                    >
                      Sign out
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Server</div>
                    <div className="settings-row__desc">Where this app connects</div>
                  </div>
                  <div className="settings-row__right">
                    <code className="cake-mono">{window.location.host}</code>
                  </div>
                </div>

                <div className="settings-members-section">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Shared project members</div>
                      <div className="settings-row__desc">
                        Add or remove Hub friends on your projects
                      </div>
                    </div>
                    {ownedProjects.length > 0 && (
                      <div className="settings-row__right">
                        <select
                          aria-label="Project for shared members"
                          className="cake-select"
                          style={{ width: 'auto', minWidth: '160px' }}
                          value={memberProjectId}
                          onChange={(e) => handleSelectMemberProject(e.target.value)}
                        >
                          {ownedProjects.map((proj) => (
                            <option key={proj.id} value={proj.id}>
                              {proj.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {ownedProjects.length === 0 ? (
                    <p className="settings-row__desc" style={{ margin: '4px 0 12px' }}>
                      Create a project first to share it with other Hub members.
                    </p>
                  ) : (
                    <div className="settings-members-box">
                      <form
                        className="settings-members-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleAddProjectMember();
                        }}
                      >
                        <input
                          type="text"
                          className="cake-input"
                          aria-label="Hub username to add"
                          placeholder="Username (e.g. mia)"
                          value={memberUsername}
                          onChange={(e) => setMemberUsername(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={savingMember || !memberUsername.trim()}
                        >
                          {savingMember ? 'Adding…' : 'Add'}
                        </button>
                      </form>

                      {projectMembers.length === 0 ? (
                        <div className="settings-row__desc">
                          Only you have access to this project.
                        </div>
                      ) : (
                        projectMembers.map((member) => (
                          <div key={member.id} className="settings-member-row">
                            <span>{member.username}</span>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm cake-btn--danger"
                              disabled={removingMemberId === member.userId}
                              onClick={() => {
                                void handleRemoveProjectMember(member.userId);
                              }}
                            >
                              {removingMemberId === member.userId ? 'Removing…' : 'Remove'}
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {user.isAdmin && (
                  <>
                    <div className="settings-row">
                      <div>
                        <div className="settings-row__label">Invite links</div>
                        <div className="settings-row__desc">
                          One-time links for friends and family
                        </div>
                      </div>
                      <div className="settings-row__right">
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={creatingInvite}
                          onClick={() => {
                            void handleCreateInvite();
                          }}
                        >
                          {creatingInvite ? 'Creating…' : 'Create invite link'}
                        </button>
                      </div>
                    </div>

                    {invites.map((inv) => {
                      const inviteUrl = `${window.location.origin}/?invite=${encodeURIComponent(inv.token)}`;
                      return (
                        <div key={inv.token} className="settings-row">
                          <div style={{ minWidth: 0 }}>
                            <div className="settings-row__label cake-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {inviteUrl}
                            </div>
                            <div className="settings-row__desc">
                              {inv.usedBy
                                ? `Used by ${inv.usedBy}`
                                : `Expires ${new Date(inv.expiresAt).toLocaleDateString()}`}
                            </div>
                          </div>
                          <div className="settings-row__right">
                            {!inv.usedBy && (
                              <button
                                type="button"
                                className="cake-btn cake-btn--sm"
                                onClick={() => {
                                  void handleCopyInvite(inv.token);
                                }}
                              >
                                {copiedToken === inv.token ? 'Copied' : 'Copy link'}
                              </button>
                            )}
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm cake-btn--danger"
                              onClick={() => {
                                void handleRevokeInvite(inv.token);
                              }}
                            >
                              Revoke
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            )}

            {tab === 'keys' && (
              <div>
                {PROVIDERS.map((provider) => {
                  const providerKeys = keys.filter(
                    (k) => k.provider.toLowerCase() === provider.id,
                  );
                  const isAdding = addingProvider === provider.id;

                  return (
                    <div key={provider.id} style={{ borderTop: '1px solid var(--cake-line)' }}>
                      <div className="settings-row" style={{ borderTop: 0 }}>
                        <div>
                          <div className="settings-row__label">{provider.label}</div>
                          <div className="settings-row__desc">
                            {providerKeys.length === 0
                              ? 'No key'
                              : providerKeys
                                  .map((k) => `${k.label} ••••${k.last4}`)
                                  .join(', ')}
                          </div>
                        </div>
                        <div className="settings-row__right">
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            onClick={() => {
                              setAddingProvider(isAdding ? null : provider.id);
                              setKeyLabel(provider.label);
                              setKeySecret('');
                            }}
                          >
                            {isAdding ? 'Cancel' : 'Add key'}
                          </button>
                        </div>
                      </div>

                      {providerKeys.map((k) => (
                        <div
                          key={k.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '0 0 10px',
                            fontSize: '13.5px',
                            color: 'var(--cake-ink-muted)',
                          }}
                        >
                          <span>
                            {k.label} · <code className="cake-mono">••••{k.last4}</code>
                          </span>
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm cake-btn--danger"
                            onClick={() => {
                              void handleDeleteKey(k.id);
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      ))}

                      {isAdding && (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                            paddingBottom: '14px',
                          }}
                        >
                          <input
                            type="text"
                            className="cake-input"
                            aria-label={`${provider.label} key label`}
                            placeholder="Label (optional)"
                            value={keyLabel}
                            onChange={(e) => setKeyLabel(e.target.value)}
                          />
                          <input
                            type="password"
                            className="cake-input cake-mono"
                            aria-label={`${provider.label} API key`}
                            placeholder="Paste API key"
                            value={keySecret}
                            onChange={(e) => setKeySecret(e.target.value)}
                          />
                          <div>
                            <button
                              type="button"
                              className="cake-btn cake-btn--primary cake-btn--sm"
                              disabled={savingKey || !keySecret.trim()}
                              onClick={() => {
                                void handleSaveKey(provider.id);
                              }}
                            >
                              {savingKey ? 'Saving…' : 'Save key'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                <p className="settings-note">
                  Keys are encrypted on your server, separately for each person. After you save one,
                  Cake only shows its last four characters.
                </p>

                <div className="settings-endpoints-section">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Local &amp; custom endpoints</div>
                      <div className="settings-row__desc">
                        Ollama, llama.cpp, vLLM, or self-hosted OpenAI-compatible servers
                      </div>
                    </div>
                    <div className="settings-row__right">
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        onClick={() => {
                          setAddingEndpoint((prev) => !prev);
                          setError(null);
                        }}
                      >
                        {addingEndpoint ? 'Cancel' : 'Add endpoint'}
                      </button>
                    </div>
                  </div>

                  {addingEndpoint && (
                    <div className="settings-endpoint-form">
                      <div className="settings-endpoint-presets">
                        {ENDPOINT_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className="cake-btn cake-btn--sm"
                            onClick={() => {
                              setEpName(preset.name);
                              setEpBaseUrl(preset.baseUrl);
                              setEpModels(preset.models);
                              setEpIsLocal(preset.isLocal);
                            }}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>

                      <div className="settings-endpoint-grid">
                        <div className="auth-field">
                          <label htmlFor="ep-name-input" className="auth-field__label">
                            Name
                          </label>
                          <input
                            id="ep-name-input"
                            type="text"
                            className="cake-input"
                            placeholder="Ollama"
                            value={epName}
                            onChange={(e) => setEpName(e.target.value)}
                          />
                        </div>
                        <div className="auth-field">
                          <label htmlFor="ep-url-input" className="auth-field__label">
                            Base URL
                          </label>
                          <input
                            id="ep-url-input"
                            type="url"
                            className="cake-input cake-mono"
                            placeholder="http://127.0.0.1:11434/v1"
                            value={epBaseUrl}
                            onChange={(e) => setEpBaseUrl(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="auth-field">
                        <label htmlFor="ep-models-input" className="auth-field__label">
                          Model IDs (comma-separated)
                        </label>
                        <input
                          id="ep-models-input"
                          type="text"
                          className="cake-input cake-mono"
                          placeholder="qwen3-coder, llama3.3"
                          value={epModels}
                          onChange={(e) => setEpModels(e.target.value)}
                        />
                      </div>

                      <div className="auth-field">
                        <label htmlFor="ep-key-input" className="auth-field__label">
                          API key (optional)
                        </label>
                        <input
                          id="ep-key-input"
                          type="password"
                          className="cake-input cake-mono"
                          placeholder="Leave blank for local endpoints"
                          value={epApiKey}
                          onChange={(e) => setEpApiKey(e.target.value)}
                        />
                      </div>

                      <div className="settings-endpoint-actions">
                        <label className="settings-endpoint-toggle">
                          <input
                            type="checkbox"
                            checked={epIsLocal}
                            onChange={(e) => setEpIsLocal(e.target.checked)}
                          />
                          <span>Local ($0)</span>
                        </label>
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={
                            savingEndpoint ||
                            !epName.trim() ||
                            !epBaseUrl.trim() ||
                            !epModels.trim()
                          }
                          onClick={() => {
                            void handleSaveEndpoint();
                          }}
                        >
                          {savingEndpoint ? 'Saving…' : 'Save endpoint'}
                        </button>
                      </div>
                    </div>
                  )}

                  {customEndpoints.length === 0 && !addingEndpoint ? (
                    <p className="settings-row__desc" style={{ margin: '6px 0 0' }}>
                      No custom or local endpoints configured yet.
                    </p>
                  ) : (
                    customEndpoints.map((ep) => (
                      <div key={ep.id} className="settings-row">
                        <div style={{ minWidth: 0 }}>
                          <div className="settings-row__label">
                            {ep.name} ·{' '}
                            <span className="settings-row__desc">
                              {ep.isLocal ? 'Local ($0)' : 'Custom'}
                              {ep.hasApiKey && ep.last4 ? ` · ••••${ep.last4}` : ''}
                            </span>
                          </div>
                          <div className="settings-row__desc cake-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {ep.baseUrl}
                          </div>
                          <div className="settings-row__desc">
                            Models: <code className="cake-mono">{ep.models.join(', ')}</code>
                          </div>
                        </div>
                        <div className="settings-row__right">
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm cake-btn--danger"
                            disabled={deletingEndpointId === ep.id}
                            onClick={() => {
                              void handleDeleteEndpoint(ep.id);
                            }}
                          >
                            {deletingEndpointId === ep.id ? 'Removing…' : 'Delete'}
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {tab === 'agents' && (
              <div>
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Pi default model</div>
                    <div className="settings-row__desc">
                      Used for new No-environment chats on the Hub
                    </div>
                  </div>
                  <div className="settings-row__right">
                    <select
                      aria-label="Pi default model"
                      className="cake-select"
                      style={{ width: 'auto', minWidth: '180px' }}
                      value={defaultModelId}
                      onChange={(e) => onDefaultModelChange(e.target.value)}
                    >
                      {AGENT_MODEL_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                      {customEndpointModelOptions.length > 0 && (
                        <optgroup label="Local & custom endpoints">
                          {customEndpointModelOptions.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                </div>

                {detectedAcpRows.length === 0 ? (
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Local coding CLIs</div>
                      <div className="settings-row__desc">
                        Pair a worker in Environments to detect Claude Code, OpenCode, and Gemini
                        CLI on your machine.
                      </div>
                    </div>
                    <div className="settings-row__right">
                      <span className="settings-row__desc">None detected</span>
                    </div>
                  </div>
                ) : (
                  detectedAcpRows.map(({ worker, agent }) => {
                    const brokerCaps = [
                      agent.clientBrokerFs ? 'fs' : null,
                      agent.clientBrokerTerminal ? 'terminal' : null,
                      agent.clientBrokerPermission ? 'permission' : null,
                    ].filter((c): c is string => c !== null);

                    const statusText = !agent.available
                      ? 'Not found'
                      : worker.status === 'online'
                        ? 'Ready'
                        : 'Worker offline';

                    return (
                      <div key={`${worker.id}:${agent.id}`} className="settings-row">
                        <div style={{ minWidth: 0 }}>
                          <div className="settings-row__label">
                            {getAcpAgentLabel(agent.id, agent.label)}
                          </div>
                          <div className="settings-row__desc">
                            Found on {worker.name}
                            {agent.binaryPath ? (
                              <>
                                {' · '}
                                <code className="cake-mono">{agent.binaryPath}</code>
                              </>
                            ) : null}
                          </div>
                          <div className="settings-badges">
                            <span>
                              Client broker:{' '}
                              {brokerCaps.length > 0 ? brokerCaps.join(', ') : 'none'}
                            </span>
                            <span>
                              {agent.supportsMidTurnSteer ? 'Mid-turn steer' : 'No mid-turn steer'}
                            </span>
                            {agent.note && <span>{agent.note}</span>}
                          </div>
                        </div>
                        <div className="settings-row__right">
                          <span
                            className={
                              agent.available && worker.status === 'online'
                                ? 'settings-status-ready'
                                : 'settings-row__desc'
                            }
                          >
                            {statusText}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}

                <div className="settings-row" style={{ alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="settings-row__label">Cake&apos;s own agent for other apps</div>
                    <div className="settings-row__desc">
                      Ghosthands can start Cake&apos;s Pi agent over ACP stdio:
                    </div>
                    <div className="settings-snippet">
                      <code className="cake-mono">{cakeAgentAcpCommand}</code>
                    </div>
                  </div>
                  <div className="settings-row__right">
                    <button
                      type="button"
                      className="cake-btn cake-btn--sm"
                      onClick={() => {
                        void handleCopyAcpSnippet();
                      }}
                    >
                      {copiedAcpSnippet ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                <p className="settings-note">
                  External agents use their own logins on your PC. Cake never copies or proxies them.
                </p>
              </div>
            )}

            {tab === 'mcp' && (
              <div>
                {bridgedMcpRows.length === 0 ? (
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Bridged MCP servers</div>
                      <div className="settings-row__desc">
                        No local MCP servers bridged from paired workers yet. Connect Ghosthands or
                        local MCP servers on a paired worker to view their tools here.
                      </div>
                    </div>
                  </div>
                ) : (
                  bridgedMcpRows.map(({ worker, server }, idx) => {
                    const rowKey = `${worker.id}:${server.id}`;
                    const isExpanded = expandedMcpKey === rowKey;
                    const tools = (mcpToolsByWorker[worker.id] ?? []).filter(
                      (t) => t.serverId === server.id || t.serverName === server.name,
                    );
                    const mcpPerm = !worker.localPolicy.allowLocalMcpBridge
                      ? 'Locked off'
                      : worker.permissions.mcp === 'allow'
                        ? 'Allowed'
                        : worker.permissions.mcp === 'ask'
                          ? 'Asks'
                          : 'Off';

                    return (
                      <div
                        key={rowKey}
                        style={
                          idx === 0 ? undefined : { borderTop: '1px solid var(--cake-line)' }
                        }
                      >
                        <div className="settings-row" style={{ borderTop: 0 }}>
                          <div style={{ minWidth: 0 }}>
                            <div className="settings-row__label">{server.name}</div>
                            <div className="settings-row__desc">
                              Through {worker.name} · {server.transport} · {server.toolCount}{' '}
                              {server.toolCount === 1 ? 'tool' : 'tools'} ·{' '}
                              {server.online && worker.status === 'online' ? 'Online' : 'Offline'}
                            </div>
                          </div>
                          <div className="settings-row__right">
                            <span className="settings-row__desc">{mcpPerm}</span>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              aria-expanded={isExpanded}
                              disabled={worker.status !== 'online'}
                              onClick={() => {
                                void handleToggleMcpTools(worker.id, server.id);
                              }}
                            >
                              {isExpanded ? 'Hide tools' : 'Tools'}
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="settings-tool-list">
                            {loadingMcpWorkerId === worker.id && tools.length === 0 ? (
                              <div className="settings-row__desc">Loading bridged tools…</div>
                            ) : tools.length === 0 ? (
                              <div className="settings-row__desc">
                                No tools reported for {server.name}.
                              </div>
                            ) : (
                              tools.map((tool) => (
                                <div key={`${tool.serverId}:${tool.name}`} className="settings-tool-item">
                                  <code className="cake-mono">{tool.name}</code>
                                  {tool.description && (
                                    <span className="settings-row__desc">{tool.description}</span>
                                  )}
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}

                <p className="settings-note">
                  Local MCP servers stay on your machine and only bridge through your outbound worker
                  when MCP permission is enabled in Environments.
                </p>

                <div className="settings-remote-mcp-section">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Remote HTTP MCP servers</div>
                      <div className="settings-row__desc">
                        Connect external HTTP/SSE MCP endpoints (such as Ghosthands or personal
                        dashboards)
                      </div>
                    </div>
                    <div className="settings-row__right">
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        onClick={() => {
                          setAddingRemoteMcp((prev) => !prev);
                          setError(null);
                        }}
                      >
                        {addingRemoteMcp ? 'Cancel' : 'Add server'}
                      </button>
                    </div>
                  </div>

                  <div className="settings-mcp-presets">
                    <div className="settings-mcp-presets__heading">Recommended MCP servers</div>
                    <div className="settings-mcp-presets__grid">
                      {recommendedMcpPresets.map((preset) => {
                        const isConnected = remoteMcpServers.some(
                          (s) => normalizeMcpUrl(s.url) === normalizeMcpUrl(preset.url),
                        );
                        return (
                          <div key={preset.id} className="settings-mcp-preset-card">
                            <div className="settings-mcp-preset-card__body">
                              <div className="settings-mcp-preset-card__title">{preset.name}</div>
                              <div className="settings-mcp-preset-card__sub">{preset.subtitle}</div>
                              <div className="settings-mcp-preset-card__url cake-mono">
                                {preset.url}
                              </div>
                            </div>
                            <div className="settings-mcp-preset-card__action">
                              {isConnected ? (
                                <span className="settings-mcp-preset-card__connected">
                                  Connected
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="cake-btn cake-btn--sm"
                                  onClick={() => handleUseMcpPreset(preset)}
                                >
                                  Use preset
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {addingRemoteMcp && (
                    <div className="settings-endpoint-form">
                      <div className="settings-endpoint-grid">
                        <div className="auth-field">
                          <label htmlFor="remote-mcp-name" className="auth-field__label">
                            Name
                          </label>
                          <input
                            id="remote-mcp-name"
                            type="text"
                            className="cake-input"
                            placeholder="Personal Dashboard"
                            value={mcpName}
                            onChange={(e) => setMcpName(e.target.value)}
                          />
                        </div>
                        <div className="auth-field">
                          <label htmlFor="remote-mcp-url" className="auth-field__label">
                            Endpoint URL
                          </label>
                          <input
                            id="remote-mcp-url"
                            type="url"
                            className="cake-input cake-mono"
                            placeholder="https://dash.tctcl.de/mcp"
                            value={mcpUrl}
                            onChange={(e) => setMcpUrl(e.target.value)}
                          />
                        </div>
                      </div>

                      <div className="auth-field">
                        <label htmlFor="remote-mcp-token" className="auth-field__label">
                          Bearer token (optional)
                        </label>
                        <input
                          ref={mcpTokenInputRef}
                          id="remote-mcp-token"
                          type="password"
                          className="cake-input cake-mono"
                          placeholder="Leave blank if unauthenticated"
                          value={mcpToken}
                          onChange={(e) => setMcpToken(e.target.value)}
                        />
                      </div>

                      <div className="settings-endpoint-actions">
                        <button
                          type="button"
                          className="cake-btn cake-btn--primary cake-btn--sm"
                          disabled={savingRemoteMcp || !mcpName.trim() || !mcpUrl.trim()}
                          onClick={() => {
                            void handleAddRemoteMcp();
                          }}
                        >
                          {savingRemoteMcp ? 'Adding…' : 'Add'}
                        </button>
                      </div>
                    </div>
                  )}

                  {loadingRemoteMcp && remoteMcpServers.length === 0 ? (
                    <p className="settings-row__desc" style={{ margin: '6px 0 0' }}>
                      Loading remote MCP servers…
                    </p>
                  ) : remoteMcpServers.length === 0 && !addingRemoteMcp ? (
                    <p className="settings-row__desc" style={{ margin: '6px 0 0' }}>
                      No remote HTTP MCP servers added yet.
                    </p>
                  ) : (
                    remoteMcpServers.map((server) => {
                      const isTesting = testingRemoteMcpId === server.id;
                      const isToggling = togglingRemoteMcpId === server.id;
                      const isDeleting = deletingRemoteMcpId === server.id;
                      return (
                        <div key={server.id} className="settings-row">
                          <div style={{ minWidth: 0 }}>
                            <div className="settings-row__label">
                              {server.name}
                              {server.hasAuthToken && server.last4 ? (
                                <span className="settings-row__desc">
                                  {' · '}
                                  <code className="cake-mono">••••{server.last4}</code>
                                </span>
                              ) : null}
                            </div>
                            <div
                              className="settings-row__desc cake-mono"
                              style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
                            >
                              {server.url}
                            </div>
                            <div
                              className={
                                server.lastStatus === 'online'
                                  ? 'settings-mcp-status--online'
                                  : server.lastStatus === 'error'
                                    ? 'settings-mcp-status--error'
                                    : 'settings-row__desc'
                              }
                            >
                              {server.lastStatus === 'online'
                                ? `Online · ${server.toolCount} ${server.toolCount === 1 ? 'tool' : 'tools'}`
                                : server.lastStatus === 'error'
                                  ? server.lastError || 'Connection error'
                                  : 'No verified runs yet'}
                            </div>
                          </div>
                          <div className="settings-row__right">
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              disabled={isTesting || isDeleting}
                              onClick={() => {
                                void handleTestRemoteMcp(server.id);
                              }}
                            >
                              {isTesting ? 'Testing…' : 'Test'}
                            </button>
                            <button
                              type="button"
                              aria-pressed={server.enabled}
                              className="cake-btn cake-btn--sm"
                              disabled={isToggling || isDeleting}
                              onClick={() => {
                                void handleToggleRemoteMcp(server);
                              }}
                            >
                              {isToggling
                                ? 'Saving…'
                                : server.enabled
                                  ? 'Enabled'
                                  : 'Disabled'}
                            </button>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm cake-btn--danger"
                              disabled={isDeleting || isTesting}
                              onClick={() => {
                                void handleDeleteRemoteMcp(server.id);
                              }}
                            >
                              {isDeleting ? 'Deleting…' : 'Delete'}
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            {tab === 'alerts' && (
              <div>
                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Theme</div>
                    <div className="settings-row__desc">
                      Matches your device or pins light or dark
                    </div>
                  </div>
                  <div className="settings-row__right">
                    <div className="seg-control" role="group" aria-label="Theme">
                      {(
                        [
                          { id: 'system', label: 'System' },
                          { id: 'light', label: 'Light' },
                          { id: 'dark', label: 'Dark' },
                        ] as { id: ThemePreference; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={theme === opt.id}
                          className={
                            theme === opt.id
                              ? 'seg-control__btn seg-control__btn--active'
                              : 'seg-control__btn'
                          }
                          onClick={() => {
                            applyTheme(opt.id);
                            onThemeChange(opt.id);
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="settings-row">
                  <div>
                    <div className="settings-row__label">Browser push notifications</div>
                    <div className="settings-row__desc">
                      Approvals, ready plans, finished runs, and errors.
                    </div>
                  </div>
                  <div className="settings-row__right">
                    {!pushSupported ? (
                      <span className="settings-row__desc">Unsupported browser</span>
                    ) : loadingPush && !vapidState ? (
                      <span className="settings-row__desc">Checking…</span>
                    ) : vapidState && !vapidState.enabled ? (
                      <span className="settings-row__desc">Disabled on Hub</span>
                    ) : (
                      <button
                        type="button"
                        className={
                          currentPushEndpoint
                            ? 'cake-btn cake-btn--sm'
                            : 'cake-btn cake-btn--primary cake-btn--sm'
                        }
                        disabled={togglingPush}
                        onClick={() => {
                          void handleTogglePush();
                        }}
                      >
                        {togglingPush
                          ? 'Updating…'
                          : currentPushEndpoint
                            ? 'Disable on this device'
                            : 'Enable on this device'}
                      </button>
                    )}
                  </div>
                </div>

                {!pushSupported && (
                  <p className="settings-note">
                    This browser does not support Web Push notifications. On iOS, install Cake to
                    your Home Screen first; on desktop, use a browser with Service Worker and Push
                    API support.
                  </p>
                )}

                {pushSubscriptions.length > 0 && (
                  <div>
                    {pushSubscriptions.map((sub) => {
                      const isThisDevice = sub.endpoint === currentPushEndpoint;
                      return (
                        <div key={sub.id} className="settings-row">
                          <div style={{ minWidth: 0 }}>
                            <div className="settings-row__label cake-mono">
                              {formatEndpointLabel(sub.endpoint)}
                            </div>
                            <div className="settings-row__desc">
                              {isThisDevice ? 'This device · ' : ''}
                              Added {formatRelativeDate(sub.createdAt) || 'earlier'}
                            </div>
                          </div>
                          <div className="settings-row__right">
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm cake-btn--danger"
                              disabled={removingPushId === sub.id}
                              onClick={() => {
                                void handleRemovePushSubscription(sub);
                              }}
                            >
                              {removingPushId === sub.id ? 'Removing…' : 'Remove'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {pushSupported && (
                  <p className="settings-note">
                    Push notifications stay quiet during normal tool calls and streaming — Cake only
                    wakes your phone or desktop when a run needs approval, has a plan ready,
                    completes, or fails.
                  </p>
                )}

                <div className="settings-shares-section">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Active shared links</div>
                      <div className="settings-row__desc">
                        Threads or artifacts currently accessible via <code className="cake-mono">/s/…</code>
                      </div>
                    </div>
                  </div>

                  {ownerShares.length === 0 ? (
                    <p className="settings-row__desc" style={{ margin: '4px 0 0' }}>
                      No active share links.
                    </p>
                  ) : (
                    ownerShares.map((share) => (
                      <div key={share.token} className="settings-row">
                        <div style={{ minWidth: 0 }}>
                          <div
                            className="settings-row__label cake-mono"
                            style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
                          >
                            /s/{share.token}
                          </div>
                          <div className="settings-row__desc">
                            {share.mode === 'collaborate' ? 'Collaborate' : 'View only'} ·{' '}
                            {share.participants.length}{' '}
                            {share.participants.length === 1 ? 'guest' : 'guests'}
                          </div>
                        </div>
                        <div className="settings-row__right">
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm cake-btn--danger"
                            disabled={revokingShareToken === share.token}
                            onClick={() => {
                              void handleRevokeOwnerShare(share.token);
                            }}
                          >
                            {revokingShareToken === share.token ? 'Revoking…' : 'Revoke'}
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
