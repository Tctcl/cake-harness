import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CustomEndpointRecord,
  InstanceInfo,
  MarketFeedStatus,
  MarketModelRecord,
  MarketSnapshot,
  MarketSubscriptionPlan,
  SubscriptionCategory,
  SubscriptionIntegrationMode,
  SubscriptionPlanRecord,
} from '@cake/shared';
import {
  addCustomEndpoint,
  ApiError,
  getLearningMarket,
  refreshLearningMarket,
  saveSubscriptionPlan,
} from '../api/client.ts';
import { formatRelativeDate, formatUsd } from '../lib/format.ts';
import { CheckIcon, ChevronIcon, PlusIcon } from './NavIcons.tsx';

export interface LearningMarketSectionProps {
  instanceInfo?: InstanceInfo | null | undefined;
  subscriptions: SubscriptionPlanRecord[];
  customEndpoints: CustomEndpointRecord[];
  onSubscriptionsUpdated: () => Promise<void>;
  onCustomEndpointsChange?: ((endpoints: CustomEndpointRecord[]) => void) | undefined;
}

type CategoryFilter = 'all' | SubscriptionCategory;

const CATEGORY_PILLS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'open-subagents', label: 'OpenCode & Subagents' },
  { id: 'frontier-acp', label: 'Frontier CLIs (Local CLI)' },
  { id: 'uncensored-zdr', label: 'Uncensored (High W/10) & ZDR' },
  { id: 'lightspeed', label: 'Lightspeed' },
  { id: 'aggregator', label: 'Aggregators' },
];

const INTEGRATION_LABELS: Record<SubscriptionIntegrationMode, string> = {
  'acp-cli': 'Local CLI',
  'openai-api': 'OpenAI API',
  'anthropic-api': 'Anthropic API',
  both: 'Local CLI + API',
  'web-only': 'Web only',
};

function formatPlanDisplayName(provider: string, planName: string): string {
  const cleanProvider = provider.trim();
  const cleanPlan = planName.trim();
  if (!cleanProvider) return cleanPlan;
  if (cleanPlan.toLowerCase().startsWith(cleanProvider.toLowerCase())) {
    return cleanPlan;
  }
  return `${cleanProvider} ${cleanPlan}`;
}

function formatMonthlyRate(monthlyCostUsd: number): string {
  if (!Number.isFinite(monthlyCostUsd) || monthlyCostUsd <= 0) {
    return '$0/mo';
  }
  if (Number.isInteger(monthlyCostUsd)) {
    return `$${monthlyCostUsd}/mo`;
  }
  return `${formatUsd(monthlyCostUsd)}/mo`;
}

function formatSavingsBadge(savingsUsd: number | null): string | null {
  if (savingsUsd === null || !Number.isFinite(savingsUsd) || savingsUsd <= 0) {
    return null;
  }
  const rounded = Math.round(savingsUsd);
  return rounded >= 1
    ? `Est. saves ~$${rounded}/mo`
    : `Est. saves ~${formatUsd(savingsUsd)}/mo`;
}

function formatVerifiedDate(iso: string): string {
  const trimmed = iso.trim();
  if (!trimmed) return '—';
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    return trimmed.slice(0, 10);
  }
  return new Date(parsed).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function isZdrSafePlan(plan: MarketSubscriptionPlan): boolean {
  return (
    plan.category === 'uncensored-zdr' ||
    /\bzdr\b|zero data retention|no-retention/i.test(plan.privacyPosture)
  );
}

function toProviderId(plan: MarketSubscriptionPlan): string {
  const raw = plan.id || plan.provider;
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return normalized || 'custom';
}

function formatPerMillion(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  if (value === 0) {
    return '$0';
  }
  if (value < 0.01) {
    return `$${value.toFixed(4)}`;
  }
  if (value < 10) {
    return `$${value.toFixed(2)}`;
  }
  return `$${value.toFixed(1)}`;
}

function formatContextTokens(tokens: number | null): string {
  if (tokens === null || !Number.isFinite(tokens) || tokens <= 0) {
    return '—';
  }
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return String(Math.round(tokens));
}

function formatBenchmarkPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  if (value === 0) {
    return '0%';
  }
  const pct = value <= 1 && value > 0 ? value * 100 : value;
  return `${Math.round(pct)}%`;
}

function formatFeedTitle(feed: MarketFeedStatus): string {
  const parts = [`${feed.label}: ${feed.status}`];
  if (feed.lastSyncedAt) {
    const rel = formatRelativeDate(feed.lastSyncedAt);
    if (rel) parts.push(`synced ${rel}`);
  }
  if (feed.itemCount > 0) {
    parts.push(`${feed.itemCount} items`);
  }
  if (feed.error) {
    parts.push(feed.error);
  }
  return parts.join(' · ');
}

export function LearningMarketSection({
  instanceInfo = null,
  subscriptions,
  customEndpoints,
  onSubscriptionsUpdated,
  onCustomEndpointsChange,
}: LearningMarketSectionProps) {
  const [market, setMarket] = useState<MarketSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Knowledgebase filters
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [planSearch, setPlanSearch] = useState('');
  const [uncensoredOnly, setUncensoredOnly] = useState(false);
  const [zdrSafeOnly, setZdrSafeOnly] = useState(false);

  // Model table filters
  const [modelsOpen, setModelsOpen] = useState(true);
  const [highWillingnessOnly, setHighWillingnessOnly] = useState(false);
  const [modelSearch, setModelSearch] = useState('');

  // Action states
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [addingEndpointPlanId, setAddingEndpointPlanId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getLearningMarket()
      .then((snapshot) => {
        if (!active) return;
        setMarket(snapshot);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Could not load market catalog.');
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const trackedEngineKeys = useMemo(
    () => new Set(subscriptions.map((s) => s.engineKey)),
    [subscriptions],
  );

  const planById = useMemo(() => {
    const map = new Map<string, MarketSubscriptionPlan>();
    if (market) {
      for (const plan of market.subscriptions) {
        map.set(plan.id, plan);
      }
    }
    return map;
  }, [market]);

  const handleRefreshFeeds = useCallback(async (): Promise<void> => {
    if (refreshing) return;
    setRefreshing(true);
    setError(null);
    setStatusNotice(null);
    try {
      const snapshot = await refreshLearningMarket();
      setMarket(snapshot);
      const errorFeeds = snapshot.feeds.filter((f) => f.status === 'error');
      if (errorFeeds.length > 0) {
        const firstErr = errorFeeds[0];
        setStatusNotice(
          `Synced with ${errorFeeds.length} feed warning${errorFeeds.length === 1 ? '' : 's'}${
            firstErr?.error ? ` (${firstErr.label}: ${firstErr.error})` : ''
          }.`,
        );
      } else {
        setStatusNotice(
          `Live feeds refreshed (${snapshot.totalModelsIndexed} models indexed).`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh live feeds.');
    } finally {
      setRefreshing(false);
    }
  }, [refreshing]);

  const handleTrackPlan = async (input: {
    actionKey: string;
    engineKey: string;
    label: string;
    monthlyCostUsd: number;
  }): Promise<void> => {
    if (trackingId) return;
    setTrackingId(input.actionKey);
    setError(null);
    setStatusNotice(null);
    try {
      await saveSubscriptionPlan({
        engineKey: input.engineKey,
        label: input.label,
        monthlyCostUsd: input.monthlyCostUsd,
      });
      await onSubscriptionsUpdated();
      setStatusNotice(`Tracking ${input.label} (${formatMonthlyRate(input.monthlyCostUsd)}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not track subscription plan.');
    } finally {
      setTrackingId(null);
    }
  };

  const findExistingEndpoint = useCallback(
    (plan: MarketSubscriptionPlan): CustomEndpointRecord | undefined => {
      if (!plan.openaiBaseUrl) return undefined;
      const targetUrl = normalizeBaseUrl(plan.openaiBaseUrl);
      const targetProviderId = toProviderId(plan);
      return customEndpoints.find(
        (ep) =>
          normalizeBaseUrl(ep.baseUrl) === targetUrl ||
          ep.providerId.toLowerCase() === targetProviderId,
      );
    },
    [customEndpoints],
  );

  const handleAddEndpoint = async (plan: MarketSubscriptionPlan): Promise<void> => {
    if (!plan.openaiBaseUrl || addingEndpointPlanId) {
      return;
    }
    const existing = findExistingEndpoint(plan);
    const displayName = formatPlanDisplayName(plan.provider, plan.planName);
    if (existing) {
      setStatusNotice(`${displayName} endpoint is already added (${existing.baseUrl}).`);
      return;
    }
    setAddingEndpointPlanId(plan.id);
    setError(null);
    setStatusNotice(null);
    try {
      const created = await addCustomEndpoint({
        name: displayName,
        providerId: toProviderId(plan),
        baseUrl: plan.openaiBaseUrl,
        isLocal: false,
        models: ['default'],
      });
      const next = [created, ...customEndpoints.filter((ep) => ep.id !== created.id)];
      onCustomEndpointsChange?.(next);
      setStatusNotice(`Added ${displayName} custom endpoint.`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setStatusNotice(`${displayName} endpoint is already configured.`);
      } else {
        setError(err instanceof Error ? err.message : 'Could not add custom endpoint.');
      }
    } finally {
      setAddingEndpointPlanId(null);
    }
  };

  const filteredPlans = useMemo(() => {
    if (!market) return [];
    const query = planSearch.trim().toLowerCase();
    return market.subscriptions.filter((plan) => {
      if (categoryFilter !== 'all' && plan.category !== categoryFilter) {
        return false;
      }
      if (uncensoredOnly && !plan.uncensoredFriendly) {
        return false;
      }
      if (zdrSafeOnly && !isZdrSafePlan(plan)) {
        return false;
      }
      if (!query) {
        return true;
      }
      const haystack = [
        plan.provider,
        plan.planName,
        plan.modelsSummary,
        plan.quotaSummary,
        plan.acpCommand ?? '',
        plan.openaiBaseUrl ?? '',
        plan.anthropicBaseUrl ?? '',
        plan.bestRole,
        plan.privacyPosture,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [market, categoryFilter, uncensoredOnly, zdrSafeOnly, planSearch]);

  const filteredModels = useMemo(() => {
    if (!market) return [];
    const query = modelSearch.trim().toLowerCase();
    const list = market.topModels.filter((model) => {
      if (highWillingnessOnly && (model.willingness10 === null || model.willingness10 < 7)) {
        return false;
      }
      if (!query) {
        return true;
      }
      return `${model.provider} ${model.name} ${model.id}`.toLowerCase().includes(query);
    });
    if (highWillingnessOnly) {
      return [...list].sort((a, b) => (b.willingness10 ?? 0) - (a.willingness10 ?? 0));
    }
    return list;
  }, [market, highWillingnessOnly, modelSearch]);

  return (
    <div className="market-discover-section">
      {/* 1. Header + Live Feeds Status Bar */}
      <div className="learning-section-header market-header">
        <div className="market-header__title-group">
          <h2 className="learning-section-title">Discover plans &amp; live market</h2>
          <p className="market-header__caption">
            {market ? (
              <>
                Catalog verified {formatVerifiedDate(market.catalogVerifiedAt)} ·{' '}
                <span className="cake-tabular">{market.totalModelsIndexed}</span> models indexed
              </>
            ) : loading ? (
              'Loading market catalog…'
            ) : (
              'Live subscription & model intelligence'
            )}
          </p>
        </div>

        <div className="learning-section-actions">
          <button
            type="button"
            className="cake-btn cake-btn--sm"
            disabled={refreshing || loading}
            onClick={() => {
              void handleRefreshFeeds();
            }}
          >
            {refreshing ? 'Refreshing...' : 'Refresh live feeds'}
          </button>
        </div>
      </div>

      {market && market.feeds.length > 0 && (
        <div className="market-feeds-bar" aria-label="Live market feeds">
          {market.feeds.map((feed) => (
            <span
              key={feed.sourceId}
              className="market-feed-pill"
              title={formatFeedTitle(feed)}
            >
              <span
                aria-hidden="true"
                className={`market-feed-dot market-feed-dot--${feed.status}`}
              />
              <span>{feed.label}</span>
              {feed.itemCount > 0 && (
                <span className="market-feed-pill__count cake-tabular">{feed.itemCount}</span>
              )}
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="changes-notice changes-notice--error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {statusNotice && !error && (
        <div className="market-notice" role="status">
          <span>{statusNotice}</span>
        </div>
      )}

      {loading && !market ? (
        <p className="settings-row__desc" style={{ margin: 0 }}>
          Loading subscription plans and live market feeds…
        </p>
      ) : market ? (
        <div className="market-stack">
          {/* 2. Recommended for your usage */}
          {market.recommendations.length > 0 && (
            <div className="market-subsection">
              <h3 className="market-subsection__title">Recommended for your usage</h3>
              <div className="market-rec-grid">
                {market.recommendations.map((rec) => {
                  const linkedPlan = planById.get(rec.planId);
                  const engineKey = linkedPlan?.suggestedEngineKey ?? rec.planId;
                  const displayName = formatPlanDisplayName(rec.provider, rec.planName);
                  const isTracked = trackedEngineKeys.has(engineKey);
                  const isSaving = trackingId === `rec:${rec.planId}`;
                  const savingsLabel = formatSavingsBadge(rec.estimatedMonthlySavingsUsd);

                  return (
                    <article key={rec.planId} className="market-rec-card">
                      <div className="market-rec-card__top">
                        <div className="market-rec-card__heading">
                          <span className="market-rec-card__name">{displayName}</span>
                          <span className="market-rec-card__price cake-tabular">
                            {formatMonthlyRate(rec.monthlyCostUsd)}
                          </span>
                        </div>
                        {savingsLabel && (
                          <span className="market-badge market-badge--savings cake-tabular">
                            {savingsLabel}
                          </span>
                        )}
                      </div>

                      <p className="market-rec-card__reason">{rec.reason}</p>

                      <div className="market-rec-card__actions">
                        <button
                          type="button"
                          className={
                            isTracked
                              ? 'cake-btn cake-btn--sm'
                              : 'cake-btn cake-btn--primary cake-btn--sm'
                          }
                          disabled={Boolean(trackingId)}
                          onClick={() => {
                            void handleTrackPlan({
                              actionKey: `rec:${rec.planId}`,
                              engineKey,
                              label: displayName,
                              monthlyCostUsd: rec.monthlyCostUsd,
                            });
                          }}
                        >
                          {isSaving ? (
                            'Saving…'
                          ) : isTracked ? (
                            <>
                              <CheckIcon size={14} />
                              <span>Tracked</span>
                            </>
                          ) : (
                            'Track plan'
                          )}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Subscription Knowledgebase */}
          <div className="market-subsection">
            <div className="market-subsection__header">
              <h3 className="market-subsection__title">Subscription knowledgebase</h3>
            </div>

            <div className="market-filter-bar">
              <div
                className="learning-scope-pills"
                role="group"
                aria-label="Subscription category filter"
              >
                {CATEGORY_PILLS.map((pill) => {
                  const active = categoryFilter === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      aria-pressed={active}
                      className={
                        active
                          ? 'learning-scope-pill learning-scope-pill--active'
                          : 'learning-scope-pill'
                      }
                      onClick={() => setCategoryFilter(pill.id)}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>

              <div className="market-filter-controls">
                <input
                  type="search"
                  className="cake-input market-search-input"
                  aria-label="Search subscription plans"
                  placeholder="Search plans, models, or CLI..."
                  value={planSearch}
                  onChange={(e) => setPlanSearch(e.target.value)}
                />
                <button
                  type="button"
                  aria-pressed={uncensoredOnly}
                  title="Low-refusal / uncensored-friendly plans (High W/10)"
                  className={
                    uncensoredOnly
                      ? 'learning-scope-pill learning-scope-pill--active market-toggle-pill'
                      : 'learning-scope-pill market-toggle-pill'
                  }
                  onClick={() => setUncensoredOnly((prev) => !prev)}
                >
                  Uncensored (High W/10)
                </button>
                <button
                  type="button"
                  aria-pressed={zdrSafeOnly}
                  title="Zero Data Retention (ZDR): provider does not retain prompts or outputs"
                  className={
                    zdrSafeOnly
                      ? 'learning-scope-pill learning-scope-pill--active market-toggle-pill'
                      : 'learning-scope-pill market-toggle-pill'
                  }
                  onClick={() => setZdrSafeOnly((prev) => !prev)}
                >
                  Zero Data Retention (ZDR)
                </button>
              </div>
            </div>

            {instanceInfo?.requireZdrAdvisory && (
              <div className="market-zdr-advisory" role="note">
                <p className="market-zdr-advisory__text">
                  This Business instance recommends Zero Data Retention (ZDR) / non-training
                  providers for client &amp; company code.
                </p>
                <button
                  type="button"
                  aria-pressed={zdrSafeOnly}
                  className={
                    zdrSafeOnly
                      ? 'cake-btn cake-btn--primary cake-btn--sm market-zdr-advisory__toggle'
                      : 'cake-btn cake-btn--sm market-zdr-advisory__toggle'
                  }
                  onClick={() => setZdrSafeOnly((prev) => !prev)}
                >
                  Show ZDR-safe only
                </button>
              </div>
            )}

            {filteredPlans.length === 0 ? (
              <p className="settings-row__desc" style={{ margin: 0 }}>
                No subscription plans match those filters.
              </p>
            ) : (
              <div className="market-plans-grid">
                {filteredPlans.map((plan) => {
                  const displayName = formatPlanDisplayName(plan.provider, plan.planName);
                  const isTracked = trackedEngineKeys.has(plan.suggestedEngineKey);
                  const isTrackingThis = trackingId === `plan:${plan.id}`;
                  const existingEndpoint = findExistingEndpoint(plan);
                  const isAddingEndpoint = addingEndpointPlanId === plan.id;
                  const integrationTarget =
                    plan.acpCommand ?? plan.openaiBaseUrl ?? plan.anthropicBaseUrl;

                  return (
                    <article key={plan.id} className="market-plan-card">
                      <div className="market-plan-card__header">
                        <div className="market-plan-card__title-block">
                          <div className="market-plan-card__name-row">
                            <span className="market-plan-card__provider">{plan.provider}</span>
                            <span className="market-plan-card__name">{plan.planName}</span>
                          </div>
                          {plan.bestRole && (
                            <span className="market-plan-card__role">{plan.bestRole}</span>
                          )}
                        </div>

                        <div className="market-plan-card__pricing">
                          <span className="market-plan-card__price cake-tabular">
                            {formatMonthlyRate(plan.monthlyCostUsd)}
                          </span>
                          {plan.annualMonthlyUsd !== null && (
                            <span className="market-plan-card__annual cake-tabular">
                              {formatMonthlyRate(plan.annualMonthlyUsd)} annual
                            </span>
                          )}
                          {plan.estimatedSubsidyMultiplier && (
                            <span className="market-badge market-badge--subsidy">
                              {plan.estimatedSubsidyMultiplier}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="market-plan-card__integration">
                        <span className="market-badge">
                          {INTEGRATION_LABELS[plan.integrationMode]}
                        </span>
                        {integrationTarget && (
                          <code className="cake-mono market-plan-card__endpoint">
                            {integrationTarget}
                          </code>
                        )}
                      </div>

                      <dl className="market-plan-card__details">
                        <div className="market-plan-card__detail-row">
                          <dt>Quota</dt>
                          <dd>{plan.quotaSummary}</dd>
                        </div>
                        <div className="market-plan-card__detail-row">
                          <dt>Models</dt>
                          <dd>{plan.modelsSummary}</dd>
                        </div>
                        <div className="market-plan-card__detail-row">
                          <dt>Privacy</dt>
                          <dd className="market-plan-card__privacy">
                            {plan.uncensoredFriendly && (
                              <span className="market-badge market-badge--uncensored">
                                Uncensored-ready
                              </span>
                            )}
                            <span>{plan.privacyPosture}</span>
                          </dd>
                        </div>
                      </dl>

                      {plan.tosNote.trim() && (
                        <p className="market-plan-card__tos">
                          <strong>ToS / caveat:</strong> {plan.tosNote}
                        </p>
                      )}

                      <div className="market-plan-card__actions">
                        <button
                          type="button"
                          className={
                            isTracked
                              ? 'cake-btn cake-btn--sm'
                              : 'cake-btn cake-btn--primary cake-btn--sm'
                          }
                          disabled={Boolean(trackingId)}
                          onClick={() => {
                            void handleTrackPlan({
                              actionKey: `plan:${plan.id}`,
                              engineKey: plan.suggestedEngineKey,
                              label: displayName,
                              monthlyCostUsd: plan.monthlyCostUsd,
                            });
                          }}
                        >
                          {isTrackingThis ? (
                            'Saving…'
                          ) : isTracked ? (
                            <>
                              <CheckIcon size={14} />
                              <span>Tracked</span>
                            </>
                          ) : (
                            'Track sub'
                          )}
                        </button>

                        {plan.openaiBaseUrl !== null && (
                          <button
                            type="button"
                            className="cake-btn cake-btn--sm"
                            disabled={isAddingEndpoint}
                            onClick={() => {
                              void handleAddEndpoint(plan);
                            }}
                          >
                            {isAddingEndpoint ? (
                              'Adding…'
                            ) : existingEndpoint ? (
                              <>
                                <CheckIcon size={14} />
                                <span>Endpoint added</span>
                              </>
                            ) : (
                              <>
                                <PlusIcon size={14} />
                                <span>Add endpoint</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* 4. Live Model Pricing & Benchmarks Table */}
          <div className="market-subsection">
            <div className="market-subsection__header">
              <div className="market-models-title-row">
                <h3 className="market-subsection__title">Live model pricing &amp; benchmarks</h3>
                <button
                  type="button"
                  className="cake-btn cake-btn--sm market-collapse-btn"
                  aria-expanded={modelsOpen}
                  onClick={() => setModelsOpen((prev) => !prev)}
                >
                  <span>{modelsOpen ? 'Hide' : 'Show'}</span>
                  <span
                    className={
                      modelsOpen
                        ? 'market-collapse-icon market-collapse-icon--open'
                        : 'market-collapse-icon'
                    }
                  >
                    <ChevronIcon size={14} />
                  </span>
                </button>
              </div>

              {modelsOpen && market.topModels.length > 0 && (
                <div className="market-filter-controls">
                  <input
                    type="search"
                    className="cake-input market-search-input"
                    aria-label="Search live models"
                    placeholder="Filter models..."
                    value={modelSearch}
                    onChange={(e) => setModelSearch(e.target.value)}
                  />
                  <button
                    type="button"
                    aria-pressed={highWillingnessOnly}
                    title="Low-refusal willingness score out of 10"
                    className={
                      highWillingnessOnly
                        ? 'learning-scope-pill learning-scope-pill--active market-toggle-pill'
                        : 'learning-scope-pill market-toggle-pill'
                    }
                    onClick={() => setHighWillingnessOnly((prev) => !prev)}
                  >
                    Low-refusal (W/10)
                  </button>
                </div>
              )}
            </div>

            {modelsOpen && (
              <>
                {market.topModels.length === 0 ? (
                  <p className="settings-row__desc" style={{ margin: 0 }}>
                    No live models cached yet — click <strong>Refresh live feeds</strong> above to
                    pull models.dev, OpenRouter, Aider, SWE-bench, and UGI live.
                  </p>
                ) : filteredModels.length === 0 ? (
                  <p className="settings-row__desc" style={{ margin: 0 }}>
                    No models match that filter.
                  </p>
                ) : (
                  <div className="learning-table-wrap market-models-table-wrap">
                    <table className="cake-table market-models-table">
                      <thead>
                        <tr>
                          <th scope="col">Model</th>
                          <th scope="col">In / Out ($/1M)</th>
                          <th scope="col">Context</th>
                          <th scope="col">Aider / SWE%</th>
                          <th scope="col" title="Low-refusal willingness score out of 10">
                            Low-refusal (W/10)
                          </th>
                          <th scope="col">Speed (tok/s)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredModels.map((model: MarketModelRecord) => {
                          const pricePair =
                            model.inputUsdPer1M === null && model.outputUsdPer1M === null
                              ? '—'
                              : `${formatPerMillion(model.inputUsdPer1M)} / ${formatPerMillion(model.outputUsdPer1M)}`;
                          const benchPair =
                            model.aiderPassRate === null && model.sweBenchVerified === null
                              ? '—'
                              : `${formatBenchmarkPct(model.aiderPassRate)} / ${formatBenchmarkPct(model.sweBenchVerified)}`;

                          return (
                            <tr key={model.id}>
                              <th scope="row">
                                <div className="market-model-cell">
                                  <span className="market-model-cell__name">{model.name}</span>
                                  <span className="market-model-cell__provider">
                                    {model.provider}
                                  </span>
                                </div>
                              </th>
                              <td className="cake-tabular">{pricePair}</td>
                              <td className="cake-tabular">
                                {formatContextTokens(model.contextWindow)}
                              </td>
                              <td className="cake-tabular">{benchPair}</td>
                              <td className="cake-tabular">
                                {model.willingness10 === null
                                  ? '—'
                                  : model.willingness10.toFixed(1)}
                              </td>
                              <td className="cake-tabular">
                                {model.tokensPerSec === null
                                  ? '—'
                                  : `${Math.round(model.tokensPerSec)}`}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
