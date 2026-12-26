import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type {
  AdminAssistState,
  AdminAuditEntry,
  AdminUserOverview,
  ApiKeySummary,
  BridgedMcpTool,
  CustomEndpointRecord,
  HubSharedKeySummary,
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
  addAdminSharedKey,
  addCustomEndpoint,
  addKey,
  addProjectMember,
  addRemoteMcpServer,
  changePassword,
  connectDashSso,
  createAdminPasswordResetLink,
  createInvite,
  deleteAdminSharedKey,
  deleteAdminUser,
  deleteCustomEndpoint,
  deleteInvite,
  deleteKey,
  deleteRemoteMcpServer,
  getMyAdminAudit,
  getVapidPublicKey,
  listAdminAudit,
  listAdminSharedKeys,
  listAdminUsers,
  listAdminWorkers,
  listCustomEndpoints,
  listInvites,
  listKeys,
  listOwnerShares,
  listProjectMembers,
  listPushSubscriptions,
  listRemoteMcpServers,
  listWorkerMcpTools,
  pauseAllHub,
  removeProjectMember,
  revokeAdminUserSessions,
  revokeAdminWorker,
  revokeAllSessions,
  revokeShareLink,
  startAdminAssist,
  subscribePush,
  testApiKey,
  testRemoteMcpServer,
  unsubscribePush,
  updateAdminUser,
  updateRemoteMcpServer,
  type AdminWorkerOverview,
} from '../api/client.ts';
import { formatRelativeDate, formatUsd, getAcpAgentLabel } from '../lib/format.ts';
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

export type SettingsTab = 'account' | 'keys' | 'agents' | 'mcp' | 'alerts' | 'admin';

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab | undefined;
  instanceInfo?: InstanceInfo | null | undefined;
  user: UserPublic;
  assistState?: AdminAssistState | null | undefined;
  workers: WorkerRecord[];
  projects?: ProjectRecord[] | undefined;
  customEndpoints?: CustomEndpointRecord[] | undefined;
  onCustomEndpointsChange?: ((endpoints: CustomEndpointRecord[]) => void) | undefined;
  onKeysChanged?: ((hasKeys: boolean) => void) | undefined;
  onHubSharedKeysChanged?: ((hasSharedKey: boolean) => void) | undefined;
  onShareRevoked?: ((token: string) => void) | undefined;
  onStartAssist?: ((assist: AdminAssistState) => Promise<void> | void) | undefined;
  onExitAssist?: (() => Promise<void>) | undefined;
  onPauseAllHub?: (() => Promise<void>) | undefined;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  defaultModelId: string;
  onDefaultModelChange: (modelId: string) => void;
  onLogout: () => Promise<void>;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  fallbackReturnFocusRef?: RefObject<HTMLButtonElement | null> | undefined;
}

const BASE_TABS: { id: SettingsTab; label: string }[] = [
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
  assistState = null,
  workers,
  projects = [],
  customEndpoints: propEndpoints,
  onCustomEndpointsChange,
  onKeysChanged,
  onHubSharedKeysChanged,
  onShareRevoked,
  onStartAssist,
  onExitAssist,
  onPauseAllHub,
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
  const [inviteNote, setInviteNote] = useState('');
  const [inviteCanUseHubDocker, setInviteCanUseHubDocker] = useState(false);
  const [inviteBudgetUsd, setInviteBudgetUsd] = useState('');
  const [inviteExpiryDays, setInviteExpiryDays] = useState<1 | 7 | 30>(7);

  const [addingProvider, setAddingProvider] = useState<string | null>(null);
  const [keyLabel, setKeyLabel] = useState('');
  const [keySecret, setKeySecret] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyTestFeedback, setKeyTestFeedback] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  // Account security & audit state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showChangePasswords, setShowChangePasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);
  const [revokingAllSessions, setRevokingAllSessions] = useState(false);
  const [myAdminAudit, setMyAdminAudit] = useState<AdminAuditEntry[]>([]);

  // Admin control plane state
  const [adminUsers, setAdminUsers] = useState<AdminUserOverview[]>([]);
  const [adminSharedKeys, setAdminSharedKeys] = useState<HubSharedKeySummary[]>([]);
  const [adminWorkers, setAdminWorkers] = useState<AdminWorkerOverview[]>([]);
  const [adminAudit, setAdminAudit] = useState<AdminAuditEntry[]>([]);
  const [loadingAdmin, setLoadingAdmin] = useState(false);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [budgetDrafts, setBudgetDrafts] = useState<Record<string, string>>({});
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [resetLinkOutput, setResetLinkOutput] = useState<{
    userId: string;
    username: string;
    url: string;
  } | null>(null);
  const [startingAssistUserId, setStartingAssistUserId] = useState<string | null>(null);

  const [sharedKeyProvider, setSharedKeyProvider] = useState('opencode-go');
  const [sharedKeyLabel, setSharedKeyLabel] = useState('');
  const [sharedKeySecret, setSharedKeySecret] = useState('');
  const [sharedKeyCapUsd, setSharedKeyCapUsd] = useState('5');
  const [savingSharedKey, setSavingSharedKey] = useState(false);
  const [deletingSharedKeyId, setDeletingSharedKeyId] = useState<string | null>(null);

  const [revokingAdminWorkerId, setRevokingAdminWorkerId] = useState<string | null>(null);
  const [pausingHub, setPausingHub] = useState(false);
  const [connectingDashSso, setConnectingDashSso] = useState(false);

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

  const canSeeAdminTab = user.isAdmin || Boolean(assistState?.active);
  const tabs = useMemo(
    () =>
      canSeeAdminTab
        ? [...BASE_TABS, { id: 'admin' as SettingsTab, label: 'Admin' }]
        : BASE_TABS,
    [canSeeAdminTab],
  );

  const dashOrigin = useMemo(() => {
    const raw = instanceInfo?.defaultDashMcpUrl;
    if (!raw) return null;
    try {
      return new URL(raw).origin;
    } catch {
      return null;
    }
  }, [instanceInfo?.defaultDashMcpUrl]);

  const isBusy =
    savingKey ||
    testingKey ||
    savingEndpoint ||
    deletingEndpointId !== null ||
    creatingInvite ||
    changingPassword ||
    revokingAllSessions ||
    updatingUserId !== null ||
    deletingUserId !== null ||
    startingAssistUserId !== null ||
    savingSharedKey ||
    deletingSharedKeyId !== null ||
    revokingAdminWorkerId !== null ||
    pausingHub ||
    connectingDashSso ||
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
    if (tab === 'account') {
      if (user.isAdmin) {
        void listInvites()
          .then(setInvites)
          .catch(() => {});
      }
      void listOwnerShares()
        .then((list) => setOwnerShares(list.filter((s) => !s.revokedAt)))
        .catch(() => {});
      void getMyAdminAudit()
        .then(setMyAdminAudit)
        .catch(() => setMyAdminAudit([]));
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
    if (tab === 'admin' && canSeeAdminTab) {
      setLoadingAdmin(true);
      void Promise.allSettled([
        listAdminUsers(),
        listAdminSharedKeys(),
        listAdminWorkers(),
        listAdminAudit(),
        listInvites(),
      ])
        .then(([usersRes, sharedKeysRes, workersRes, auditRes, invitesRes]) => {
          if (usersRes.status === 'fulfilled') {
            setAdminUsers(usersRes.value);
            const drafts: Record<string, string> = {};
            for (const u of usersRes.value) {
              drafts[u.id] = u.monthlyBudgetUsd !== null ? String(u.monthlyBudgetUsd) : '';
            }
            setBudgetDrafts(drafts);
          }
          if (sharedKeysRes.status === 'fulfilled') {
            setAdminSharedKeys(sharedKeysRes.value);
            onHubSharedKeysChanged?.(sharedKeysRes.value.some((k) => k.enabled));
          }
          if (workersRes.status === 'fulfilled') {
            setAdminWorkers(workersRes.value);
          }
          if (auditRes.status === 'fulfilled') {
            setAdminAudit(auditRes.value);
          }
          if (invitesRes.status === 'fulfilled') {
            setInvites(invitesRes.value);
          }
        })
        .finally(() => {
          setLoadingAdmin(false);
        });
    }
  }, [open, tab, user.isAdmin, canSeeAdminTab, pushSupported]);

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
      const parsedBudget = inviteBudgetUsd.trim() ? Number(inviteBudgetUsd.trim()) : null;
      if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget < 0)) {
        setError('Monthly budget cap must be a non-negative number.');
        return;
      }
      const trimmedNote = inviteNote.trim();
      const invite = await createInvite({
        expiresInDays: inviteExpiryDays,
        canUseHubDocker: inviteCanUseHubDocker,
        ...(parsedBudget !== null ? { monthlyBudgetUsd: parsedBudget } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
      });
      setInvites((prev) => [invite, ...prev]);
      setInviteNote('');
      setInviteBudgetUsd('');
      setInviteCanUseHubDocker(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create invite.');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleChangePassword = async (): Promise<void> => {
    if (changingPassword) return;
    if (!currentPassword || !newPassword) {
      setError('Enter your current password and a new password.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    setChangingPassword(true);
    setError(null);
    setPasswordNotice(null);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setPasswordNotice('Password updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change password.');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleRevokeAllSessions = async (): Promise<void> => {
    if (revokingAllSessions) return;
    setRevokingAllSessions(true);
    setError(null);
    try {
      await revokeAllSessions();
      await onLogout();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign out all devices.');
    } finally {
      setRevokingAllSessions(false);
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
      setKeyTestFeedback(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save key.');
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestKey = async (providerId: string): Promise<void> => {
    const trimmedKey = keySecret.trim();
    if (!trimmedKey || testingKey) {
      return;
    }
    setTestingKey(true);
    setKeyTestFeedback(null);
    setError(null);
    try {
      const res = await testApiKey(providerId, trimmedKey);
      setKeyTestFeedback({
        ok: res.ok,
        text: res.ok
          ? res.message || 'Key verified and ready.'
          : res.error || res.message || 'Key verification failed.',
      });
    } catch (err) {
      setKeyTestFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Could not test key.',
      });
    } finally {
      setTestingKey(false);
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
    // Only when this server has its own dashboard. There is no default one to connect to.
    ...(instanceInfo?.defaultDashMcpUrl
      ? [
          {
            id: 'dash',
            name:
              instanceInfo.defaultDashMcpName ??
              (instanceInfo.profile === 'business' ? 'Business Dash' : 'Personal Dash'),
            url: instanceInfo.defaultDashMcpUrl,
            subtitle: 'Brands, projects, commitments & Compose deploys',
          },
        ]
      : []),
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

  const handleConnectDashSso = async (presetUrl: string): Promise<void> => {
    if (connectingDashSso) {
      return;
    }
    setConnectingDashSso(true);
    setError(null);
    try {
      const res = await connectDashSso(presetUrl);
      if (res.authorizeUrl && res.authorizeUrl.startsWith('/')) {
        window.location.assign(res.authorizeUrl);
        return;
      }
      if (res.authorizeUrl) {
        try {
          const parsed = new URL(res.authorizeUrl);
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            window.location.assign(parsed.toString());
            return;
          }
        } catch {
          // Ignore invalid URL.
        }
      }
      if (res.server) {
        const connectedServer = res.server;
        setRemoteMcpServers((prev) => [
          connectedServer,
          ...prev.filter((s) => s.id !== connectedServer.id),
        ]);
      } else {
        const refreshed = await listRemoteMcpServers();
        setRemoteMcpServers(refreshed);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect Dash via Cake SSO.');
    } finally {
      setConnectingDashSso(false);
    }
  };

  const refreshAdminAudit = (): void => {
    void listAdminAudit().then(setAdminAudit).catch(() => {});
  };

  const handleToggleAdminUserField = async (
    targetUser: AdminUserOverview,
    patch: { isAdmin?: boolean; canUseHubDocker?: boolean; disabled?: boolean },
  ): Promise<void> => {
    if (updatingUserId) return;
    setUpdatingUserId(targetUser.id);
    setError(null);
    setAdminNotice(null);
    try {
      const updated = await updateAdminUser(targetUser.id, patch);
      setAdminUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update user.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleSaveUserBudget = async (targetUser: AdminUserOverview): Promise<void> => {
    if (updatingUserId) return;
    const raw = (budgetDrafts[targetUser.id] ?? '').trim();
    const monthlyBudgetUsd = raw === '' ? null : Number(raw);
    if (monthlyBudgetUsd !== null && (!Number.isFinite(monthlyBudgetUsd) || monthlyBudgetUsd < 0)) {
      setError('Monthly budget cap must be a non-negative number or blank.');
      return;
    }
    setUpdatingUserId(targetUser.id);
    setError(null);
    setAdminNotice(null);
    try {
      const updated = await updateAdminUser(targetUser.id, { monthlyBudgetUsd });
      setAdminUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setAdminNotice(`Saved budget cap for ${updated.username}.`);
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save monthly budget.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleDeleteAdminUser = async (targetUser: AdminUserOverview): Promise<void> => {
    if (deletingUserId) return;
    setDeletingUserId(targetUser.id);
    setError(null);
    setAdminNotice(null);
    try {
      await deleteAdminUser(targetUser.id);
      setAdminUsers((prev) => prev.filter((u) => u.id !== targetUser.id));
      setConfirmDeleteUserId(null);
      setAdminNotice(`Deleted ${targetUser.username}.`);
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete user.');
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleCreateResetLink = async (targetUser: AdminUserOverview): Promise<void> => {
    if (updatingUserId) return;
    setUpdatingUserId(targetUser.id);
    setError(null);
    setAdminNotice(null);
    try {
      const res = await createAdminPasswordResetLink(targetUser.id);
      const url = res.resetUrl
        ? res.resetUrl
        : `${window.location.origin}/?reset=${encodeURIComponent(res.token)}`;
      setResetLinkOutput({ userId: targetUser.id, username: targetUser.username, url });
      try {
        await navigator.clipboard.writeText(url);
        setAdminNotice(`Copied password reset link for ${targetUser.username}.`);
      } catch {
        setAdminNotice(`Password reset link ready for ${targetUser.username}.`);
      }
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create password reset link.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleRevokeUserSessions = async (targetUser: AdminUserOverview): Promise<void> => {
    if (updatingUserId) return;
    setUpdatingUserId(targetUser.id);
    setError(null);
    setAdminNotice(null);
    try {
      await revokeAdminUserSessions(targetUser.id);
      setAdminNotice(`Signed out all sessions for ${targetUser.username}.`);
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke user sessions.');
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleStartAdminAssist = async (targetUser: AdminUserOverview): Promise<void> => {
    if (startingAssistUserId) return;
    setStartingAssistUserId(targetUser.id);
    setError(null);
    try {
      const assist = await startAdminAssist(targetUser.id);
      onClose();
      await onStartAssist?.(assist);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start admin assist.');
    } finally {
      setStartingAssistUserId(null);
    }
  };

  const handleAddSharedKey = async (): Promise<void> => {
    const trimmedKey = sharedKeySecret.trim();
    if (!trimmedKey || savingSharedKey) return;
    const cap = sharedKeyCapUsd.trim() ? Number(sharedKeyCapUsd.trim()) : null;
    if (cap !== null && (!Number.isFinite(cap) || cap < 0)) {
      setError('Default monthly cap must be a non-negative number.');
      return;
    }
    setSavingSharedKey(true);
    setError(null);
    setAdminNotice(null);
    try {
      const providerLabel =
        PROVIDERS.find((p) => p.id === sharedKeyProvider)?.label ?? sharedKeyProvider;
      const saved = await addAdminSharedKey({
        provider: sharedKeyProvider,
        label: sharedKeyLabel.trim() || `${providerLabel} Shared`,
        apiKey: trimmedKey,
        defaultMonthlyCapUsd: cap,
        enabled: true,
      });
      setAdminSharedKeys((prev) => {
        const next = [saved, ...prev.filter((k) => k.id !== saved.id)];
        onHubSharedKeysChanged?.(next.some((k) => k.enabled));
        return next;
      });
      setSharedKeyLabel('');
      setSharedKeySecret('');
      setSharedKeyCapUsd('5');
      setAdminNotice('Added Hub shared AI key.');
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add shared AI key.');
    } finally {
      setSavingSharedKey(false);
    }
  };

  const handleDeleteSharedKey = async (id: string): Promise<void> => {
    if (deletingSharedKeyId) return;
    setDeletingSharedKeyId(id);
    setError(null);
    try {
      await deleteAdminSharedKey(id);
      setAdminSharedKeys((prev) => {
        const next = prev.filter((k) => k.id !== id);
        onHubSharedKeysChanged?.(next.some((k) => k.enabled));
        return next;
      });
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete shared AI key.');
    } finally {
      setDeletingSharedKeyId(null);
    }
  };

  const handleRevokeAdminWorker = async (workerId: string): Promise<void> => {
    if (revokingAdminWorkerId) return;
    setRevokingAdminWorkerId(workerId);
    setError(null);
    try {
      await revokeAdminWorker(workerId);
      setAdminWorkers((prev) =>
        prev.map((w) => (w.id === workerId ? { ...w, status: 'revoked' } : w)),
      );
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke worker.');
    } finally {
      setRevokingAdminWorkerId(null);
    }
  };

  const handlePauseAllHub = async (): Promise<void> => {
    if (pausingHub) return;
    setPausingHub(true);
    setError(null);
    setAdminNotice(null);
    try {
      await pauseAllHub();
      await onPauseAllHub?.();
      setAdminNotice('Paused all active runs across the entire Hub.');
      refreshAdminAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pause Hub runs.');
    } finally {
      setPausingHub(false);
    }
  };

  const renderInviteSection = () => (
    <div className="settings-section-block">
      <div className="settings-row">
        <div>
          <div className="settings-row__label">Invite links</div>
          <div className="settings-row__desc">
            One-time links for friends, family, or teammates
          </div>
        </div>
      </div>

      <div className="settings-invite-form">
        <div className="settings-invite-form__row">
          <input
            type="text"
            className="cake-input"
            aria-label="Invite note"
            placeholder="Note (e.g. For Mia)"
            value={inviteNote}
            onChange={(e) => setInviteNote(e.target.value)}
          />
          <input
            type="number"
            min={0}
            step="1"
            className="cake-input settings-invite-budget-input"
            aria-label="Monthly budget cap ($)"
            placeholder="Budget $/mo"
            value={inviteBudgetUsd}
            onChange={(e) => setInviteBudgetUsd(e.target.value)}
          />
          <select
            aria-label="Invite expiry"
            className="cake-select settings-invite-expiry-select"
            value={inviteExpiryDays}
            onChange={(e) => setInviteExpiryDays(Number(e.target.value) as 1 | 7 | 30)}
          >
            <option value={1}>Expires 1d</option>
            <option value={7}>Expires 7d</option>
            <option value={30}>Expires 30d</option>
          </select>
        </div>

        <div className="settings-invite-form__footer">
          <label className="settings-endpoint-toggle">
            <input
              type="checkbox"
              checked={inviteCanUseHubDocker}
              onChange={(e) => setInviteCanUseHubDocker(e.target.checked)}
            />
            <span>Allow Cloud Envs</span>
          </label>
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
        const metaParts = [
          inv.note ? inv.note : null,
          inv.canUseHubDocker ? 'Cloud Envs' : null,
          inv.monthlyBudgetUsd !== undefined && inv.monthlyBudgetUsd !== null
            ? `${formatUsd(inv.monthlyBudgetUsd)}/mo cap`
            : null,
          inv.usedBy
            ? `Used by ${inv.usedBy}`
            : `Expires ${new Date(inv.expiresAt).toLocaleDateString()}`,
        ].filter((part): part is string => Boolean(part));

        return (
          <div key={inv.token} className="settings-row">
            <div style={{ minWidth: 0 }}>
              <div
                className="settings-row__label cake-mono"
                style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {inviteUrl}
              </div>
              <div className="settings-row__desc">{metaParts.join(' · ')}</div>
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
    </div>
  );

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
            {tabs.map((item) => (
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
                      {user.monthlyBudgetUsd !== undefined && user.monthlyBudgetUsd !== null
                        ? ` · ${formatUsd(user.monthlyBudgetUsd)}/mo budget`
                        : ''}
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
                    {dashOrigin && (
                      <a
                        href={dashOrigin}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cake-btn cake-btn--sm"
                      >
                        Open Dash ↗
                      </a>
                    )}
                  </div>
                </div>

                <div className="settings-section-block">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Password &amp; devices</div>
                      <div className="settings-row__desc">
                        Update your password or sign out across all browsers and phones
                      </div>
                    </div>
                    <div className="settings-row__right">
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm cake-btn--danger"
                        disabled={revokingAllSessions}
                        onClick={() => {
                          void handleRevokeAllSessions();
                        }}
                      >
                        {revokingAllSessions ? 'Signing out…' : 'Sign out all devices'}
                      </button>
                    </div>
                  </div>

                  <form
                    className="settings-password-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleChangePassword();
                    }}
                  >
                    <div className="settings-password-grid">
                      <input
                        type={showChangePasswords ? 'text' : 'password'}
                        className="cake-input"
                        aria-label="Current password"
                        autoComplete="current-password"
                        placeholder="Current password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                      />
                      <input
                        type={showChangePasswords ? 'text' : 'password'}
                        className="cake-input"
                        aria-label="New password"
                        autoComplete="new-password"
                        placeholder="New password (min 8 chars)"
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                      />
                    </div>
                    <div className="settings-password-actions">
                      <label className="settings-endpoint-toggle">
                        <input
                          type="checkbox"
                          checked={showChangePasswords}
                          onChange={(e) => setShowChangePasswords(e.target.checked)}
                        />
                        <span>Show passwords</span>
                      </label>
                      <button
                        type="submit"
                        className="cake-btn cake-btn--primary cake-btn--sm"
                        disabled={changingPassword || !currentPassword || newPassword.length < 8}
                      >
                        {changingPassword ? 'Updating…' : 'Change password'}
                      </button>
                    </div>
                    {passwordNotice && (
                      <div className="settings-inline-success" role="status">
                        {passwordNotice}
                      </div>
                    )}
                  </form>
                </div>

                <div className="settings-shares-section">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Active shared links</div>
                      <div className="settings-row__desc">
                        Threads or artifacts currently accessible via{' '}
                        <code className="cake-mono">/s/…</code>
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

                <div className="settings-section-block">
                  <div className="settings-row">
                    <div>
                      <div className="settings-row__label">Admin activity on my account</div>
                      <div className="settings-row__desc">
                        Transparent log of any Hub admin actions affecting your account
                      </div>
                    </div>
                  </div>
                  {myAdminAudit.length === 0 ? (
                    <p className="settings-row__desc" style={{ margin: '4px 0 0' }}>
                      No admin activity recorded on your account.
                    </p>
                  ) : (
                    <div className="settings-audit-list">
                      {myAdminAudit.slice(0, 10).map((entry) => (
                        <div key={entry.id} className="settings-audit-row">
                          <div className="settings-audit-row__main">
                            <span className="settings-audit-row__action">{entry.action}</span>
                            {entry.detail && (
                              <span className="settings-row__desc"> · {entry.detail}</span>
                            )}
                          </div>
                          <div className="settings-row__desc">
                            By {entry.actorUsername} · {formatRelativeDate(entry.createdAt)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {user.isAdmin && renderInviteSection()}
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
                              setKeyTestFeedback(null);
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
                            onChange={(e) => {
                              setKeySecret(e.target.value);
                              setKeyTestFeedback(null);
                            }}
                          />
                          <div className="settings-key-form__actions">
                            <button
                              type="button"
                              className="cake-btn cake-btn--primary cake-btn--sm"
                              disabled={savingKey || testingKey || !keySecret.trim()}
                              onClick={() => {
                                void handleSaveKey(provider.id);
                              }}
                            >
                              {savingKey ? 'Saving…' : 'Save key'}
                            </button>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              disabled={testingKey || savingKey || !keySecret.trim()}
                              onClick={() => {
                                void handleTestKey(provider.id);
                              }}
                            >
                              {testingKey ? 'Testing…' : 'Test key'}
                            </button>
                          </div>
                          {keyTestFeedback && (
                            <div
                              role="status"
                              className={
                                keyTestFeedback.ok
                                  ? 'settings-inline-success'
                                  : 'settings-mcp-status--error'
                              }
                            >
                              {keyTestFeedback.text}
                            </div>
                          )}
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
                                <>
                                  {preset.id === 'dash' && (
                                    <button
                                      type="button"
                                      className="cake-btn cake-btn--primary cake-btn--sm"
                                      disabled={connectingDashSso}
                                      onClick={() => {
                                        void handleConnectDashSso(preset.url);
                                      }}
                                    >
                                      {connectingDashSso ? 'Connecting…' : 'Connect with Cake SSO'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    onClick={() => handleUseMcpPreset(preset)}
                                  >
                                    Use preset
                                  </button>
                                </>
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
                            placeholder="https://dash.example.com/mcp"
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
              </div>
            )}

            {tab === 'admin' && canSeeAdminTab && (
              <div className="settings-admin-pane">
                {assistState?.active && (
                  <div className="settings-admin-assist-bar" role="status">
                    <span>
                      Viewing as <strong>{assistState.targetUsername}</strong> (Admin assist)
                    </span>
                    {onExitAssist && (
                      <button
                        type="button"
                        className="cake-btn cake-btn--sm"
                        onClick={() => {
                          onClose();
                          void onExitAssist();
                        }}
                      >
                        Exit assist
                      </button>
                    )}
                  </div>
                )}

                {adminNotice && (
                  <div className="settings-inline-success" role="status">
                    {adminNotice}
                  </div>
                )}

                {loadingAdmin && adminUsers.length === 0 ? (
                  <p className="settings-row__desc">Loading Hub administration…</p>
                ) : (
                  <>
                    <div className="settings-admin-section">
                      <div className="settings-row">
                        <div>
                          <div className="settings-row__label">Users &amp; Access</div>
                          <div className="settings-row__desc">
                            Manage budgets, Cloud Envs, admin privileges, sessions, or open as user
                          </div>
                        </div>
                      </div>

                      {resetLinkOutput && (
                        <div className="settings-reset-link-box" role="status">
                          <div className="settings-row__desc">
                            One-time password reset link for{' '}
                            <strong>{resetLinkOutput.username}</strong>:
                          </div>
                          <div className="settings-reset-link-box__row">
                            <code className="cake-mono settings-reset-link-box__url">
                              {resetLinkOutput.url}
                            </code>
                            <button
                              type="button"
                              className="cake-btn cake-btn--sm"
                              onClick={() => setResetLinkOutput(null)}
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="settings-admin-users-list">
                        {adminUsers.map((u) => {
                          const isCurrentViewing = u.id === user.id;
                          const isUpdating = updatingUserId === u.id;
                          const isDeleting = deletingUserId === u.id;
                          const isStartingAssist = startingAssistUserId === u.id;
                          const isConfirmDelete = confirmDeleteUserId === u.id;
                          const budgetChanged =
                            (budgetDrafts[u.id] ?? '') !==
                            (u.monthlyBudgetUsd !== null ? String(u.monthlyBudgetUsd) : '');

                          return (
                            <article
                              key={u.id}
                              className={
                                u.disabled
                                  ? 'settings-admin-user-card settings-admin-user-card--disabled'
                                  : 'settings-admin-user-card'
                              }
                            >
                              <div className="settings-admin-user-card__top">
                                <div className="settings-admin-user-card__identity">
                                  <span className="settings-admin-user-card__name">
                                    {u.username}
                                  </span>
                                  {u.isAdmin && (
                                    <span className="settings-admin-badge">Admin</span>
                                  )}
                                  {u.canUseHubDocker && (
                                    <span className="settings-admin-badge">Cloud Envs</span>
                                  )}
                                  {u.disabled && (
                                    <span className="settings-admin-badge settings-admin-badge--danger">
                                      Disabled
                                    </span>
                                  )}
                                </div>
                                <div className="settings-row__desc">
                                  {u.onlineWorkerCount}/{u.workerCount} workers · {u.keyCount}{' '}
                                  {u.keyCount === 1 ? 'key' : 'keys'} ·{' '}
                                  {formatUsd(u.monthSpendUsd)} this mo
                                  {u.lastActiveAt
                                    ? ` · Active ${formatRelativeDate(u.lastActiveAt)}`
                                    : ''}
                                </div>
                              </div>

                              <div className="settings-admin-user-card__controls">
                                <div className="settings-admin-budget-group">
                                  <label
                                    htmlFor={`budget-${u.id}`}
                                    className="settings-row__desc"
                                  >
                                    Cap $/mo:
                                  </label>
                                  <input
                                    id={`budget-${u.id}`}
                                    type="number"
                                    min={0}
                                    step="1"
                                    placeholder="∞"
                                    className="cake-input settings-admin-budget-input"
                                    value={budgetDrafts[u.id] ?? ''}
                                    onChange={(e) =>
                                      setBudgetDrafts((prev) => ({
                                        ...prev,
                                        [u.id]: e.target.value,
                                      }))
                                    }
                                  />
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isUpdating || !budgetChanged}
                                    onClick={() => {
                                      void handleSaveUserBudget(u);
                                    }}
                                  >
                                    Save
                                  </button>
                                </div>

                                <div className="settings-admin-user-card__actions">
                                  <button
                                    type="button"
                                    aria-pressed={u.canUseHubDocker}
                                    className="cake-btn cake-btn--sm"
                                    disabled={isUpdating}
                                    onClick={() => {
                                      void handleToggleAdminUserField(u, {
                                        canUseHubDocker: !u.canUseHubDocker,
                                      });
                                    }}
                                  >
                                    Cloud Envs: {u.canUseHubDocker ? 'On' : 'Off'}
                                  </button>
                                  <button
                                    type="button"
                                    aria-pressed={u.isAdmin}
                                    className="cake-btn cake-btn--sm"
                                    disabled={isUpdating}
                                    onClick={() => {
                                      void handleToggleAdminUserField(u, {
                                        isAdmin: !u.isAdmin,
                                      });
                                    }}
                                  >
                                    Admin: {u.isAdmin ? 'On' : 'Off'}
                                  </button>
                                  {!isCurrentViewing && (
                                    <button
                                      type="button"
                                      className="cake-btn cake-btn--primary cake-btn--sm"
                                      disabled={isStartingAssist || u.disabled}
                                      onClick={() => {
                                        void handleStartAdminAssist(u);
                                      }}
                                    >
                                      {isStartingAssist ? 'Opening…' : 'Open as user'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isUpdating}
                                    onClick={() => {
                                      void handleCreateResetLink(u);
                                    }}
                                  >
                                    Reset link
                                  </button>
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isUpdating}
                                    onClick={() => {
                                      void handleRevokeUserSessions(u);
                                    }}
                                  >
                                    Sign out
                                  </button>
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm"
                                    disabled={isUpdating}
                                    onClick={() => {
                                      void handleToggleAdminUserField(u, {
                                        disabled: !u.disabled,
                                      });
                                    }}
                                  >
                                    {u.disabled ? 'Enable' : 'Disable'}
                                  </button>
                                  {isConfirmDelete ? (
                                    <>
                                      <button
                                        type="button"
                                        className="cake-btn cake-btn--sm cake-btn--danger"
                                        disabled={isDeleting}
                                        onClick={() => {
                                          void handleDeleteAdminUser(u);
                                        }}
                                      >
                                        {isDeleting ? 'Deleting…' : 'Confirm delete'}
                                      </button>
                                      <button
                                        type="button"
                                        className="cake-btn cake-btn--sm"
                                        disabled={isDeleting}
                                        onClick={() => setConfirmDeleteUserId(null)}
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      className="cake-btn cake-btn--sm cake-btn--danger"
                                      disabled={isDeleting || isCurrentViewing}
                                      onClick={() => setConfirmDeleteUserId(u.id)}
                                    >
                                      Delete
                                    </button>
                                  )}
                                </div>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>

                    {renderInviteSection()}

                    <div className="settings-section-block">
                      <div className="settings-row">
                        <div>
                          <div className="settings-row__label">
                            Hub Shared AI Keys (Family / Company Allowance)
                          </div>
                          <div className="settings-row__desc">
                            Let invited members chat immediately without personal API keys
                          </div>
                        </div>
                      </div>

                      <div className="settings-endpoint-form">
                        <div className="settings-shared-key-grid">
                          <select
                            aria-label="Shared key provider"
                            className="cake-select"
                            value={sharedKeyProvider}
                            onChange={(e) => setSharedKeyProvider(e.target.value)}
                          >
                            {PROVIDERS.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            className="cake-input"
                            aria-label="Shared key label"
                            placeholder="Label (e.g. Family OpenCode Go)"
                            value={sharedKeyLabel}
                            onChange={(e) => setSharedKeyLabel(e.target.value)}
                          />
                          <input
                            type="number"
                            min={0}
                            step="1"
                            className="cake-input"
                            aria-label="Default monthly cap ($)"
                            placeholder="Cap $/mo (5)"
                            value={sharedKeyCapUsd}
                            onChange={(e) => setSharedKeyCapUsd(e.target.value)}
                          />
                        </div>
                        <div className="settings-shared-key-submit-row">
                          <input
                            type="password"
                            className="cake-input cake-mono"
                            aria-label="Shared API key"
                            placeholder="Paste API key"
                            value={sharedKeySecret}
                            onChange={(e) => setSharedKeySecret(e.target.value)}
                          />
                          <button
                            type="button"
                            className="cake-btn cake-btn--primary cake-btn--sm"
                            disabled={savingSharedKey || !sharedKeySecret.trim()}
                            onClick={() => {
                              void handleAddSharedKey();
                            }}
                          >
                            {savingSharedKey ? 'Saving…' : 'Add shared key'}
                          </button>
                        </div>
                      </div>

                      {adminSharedKeys.length === 0 ? (
                        <p className="settings-row__desc" style={{ margin: '4px 0 0' }}>
                          No Hub shared AI keys configured yet.
                        </p>
                      ) : (
                        adminSharedKeys.map((sk) => (
                          <div key={sk.id} className="settings-row">
                            <div style={{ minWidth: 0 }}>
                              <div className="settings-row__label">
                                {sk.label} ·{' '}
                                <code className="cake-mono">••••{sk.last4}</code>
                              </div>
                              <div className="settings-row__desc">
                                {sk.provider} ·{' '}
                                {sk.defaultMonthlyCapUsd !== null
                                  ? `Default cap ${formatUsd(sk.defaultMonthlyCapUsd)}/mo`
                                  : 'Unlimited cap'}
                                {!sk.enabled ? ' · Disabled' : ''}
                              </div>
                            </div>
                            <div className="settings-row__right">
                              <button
                                type="button"
                                className="cake-btn cake-btn--sm cake-btn--danger"
                                disabled={deletingSharedKeyId === sk.id}
                                onClick={() => {
                                  void handleDeleteSharedKey(sk.id);
                                }}
                              >
                                {deletingSharedKeyId === sk.id ? 'Deleting…' : 'Delete'}
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-row">
                        <div>
                          <div className="settings-row__label">
                            Hub-Wide Workers &amp; Cloud Envs
                          </div>
                          <div className="settings-row__desc">
                            All paired devices and Docker environments across the Hub
                          </div>
                        </div>
                        <div className="settings-row__right">
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm cake-btn--danger"
                            disabled={pausingHub}
                            onClick={() => {
                              void handlePauseAllHub();
                            }}
                          >
                            {pausingHub ? 'Pausing…' : 'Pause All (Entire Hub)'}
                          </button>
                        </div>
                      </div>

                      {adminWorkers.length === 0 ? (
                        <p className="settings-row__desc" style={{ margin: '4px 0 0' }}>
                          No workers registered on this Hub.
                        </p>
                      ) : (
                        adminWorkers.map((w) => {
                          const ownerName =
                            w.username ??
                            adminUsers.find((u) => u.id === w.userId)?.username ??
                            w.userId;
                          return (
                            <div key={w.id} className="settings-row">
                              <div style={{ minWidth: 0 }}>
                                <div className="settings-row__label">
                                  {w.name}{' '}
                                  <span className="settings-row__desc">
                                    ({w.status} · {w.kind}
                                    {w.dockerContainerState
                                      ? ` · ${w.dockerContainerState}`
                                      : ''}
                                    )
                                  </span>
                                </div>
                                <div className="settings-row__desc">
                                  Owner: {ownerName} · {w.platform}
                                </div>
                              </div>
                              <div className="settings-row__right">
                                {w.status !== 'revoked' && (
                                  <button
                                    type="button"
                                    className="cake-btn cake-btn--sm cake-btn--danger"
                                    disabled={revokingAdminWorkerId === w.id}
                                    onClick={() => {
                                      void handleRevokeAdminWorker(w.id);
                                    }}
                                  >
                                    {revokingAdminWorkerId === w.id ? 'Revoking…' : 'Revoke'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    <div className="settings-section-block">
                      <div className="settings-row">
                        <div>
                          <div className="settings-row__label">Admin Audit Log</div>
                          <div className="settings-row__desc">
                            Recent administrative actions on this Hub
                          </div>
                        </div>
                      </div>

                      {adminAudit.length === 0 ? (
                        <p className="settings-row__desc" style={{ margin: '4px 0 0' }}>
                          No admin actions logged yet.
                        </p>
                      ) : (
                        <div className="settings-audit-list">
                          {adminAudit.slice(0, 30).map((entry) => (
                            <div key={entry.id} className="settings-audit-row">
                              <div className="settings-audit-row__main">
                                <span className="settings-audit-row__action">
                                  {entry.actorUsername}
                                </span>{' '}
                                · {entry.action}
                                {entry.targetUsername ? ` → ${entry.targetUsername}` : ''}
                                {entry.detail && (
                                  <span className="settings-row__desc"> · {entry.detail}</span>
                                )}
                              </div>
                              <div className="settings-row__desc">
                                {formatRelativeDate(entry.createdAt)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
