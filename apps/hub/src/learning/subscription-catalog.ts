import type {
  CustomEndpointRecord,
  MarketSubscriptionPlan,
  RunLogEntry,
  SubscriptionRecommendation,
} from '@cake/shared';

export const CATALOG_VERIFIED_AT = '2026-12-25';

export interface ActiveSubscriptionInput {
  readonly engineKey: string;
  readonly label?: string;
  readonly monthlyCostUsd?: number;
}

/**
 * Curated Dec 2026 coding & inference subscription catalog, ordered with
 * OpenCode Go (#1 flat-rate open coding & subagent pool) first.
 */
export const CURATED_SUBSCRIPTION_CATALOG: readonly MarketSubscriptionPlan[] = [
  {
    id: 'opencode-go',
    provider: 'OpenCode',
    planName: 'OpenCode Go',
    category: 'open-subagents',
    monthlyCostUsd: 10,
    annualMonthlyUsd: 9,
    integrationMode: 'both',
    acpCommand: 'opencode acp',
    openaiBaseUrl: 'https://opencode.ai/inference/openai/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'opencode-go',
    modelsSummary: 'DeepSeek V4.1 Flash, GLM-5.3, Kimi, Qwen, MiniMax (~30 curated open coding models)',
    quotaSummary:
      'Transparent per-model monthly dollar pool (~$100–$105/mo on DeepSeek V4.1 Flash, up to $200/mo on GLM-5.3); 20% per 5h, 50% per week; live opencode.allowance header',
    estimatedSubsidyMultiplier: '10×–20× (transparent)',
    privacyPosture:
      'Global region required for DeepSeek in OpenCode Privacy settings; use ZDR hosts for sensitive/red-team work',
    uncensoredFriendly: false,
    tosNote: 'Fully transparent allowance + Extra Usage PAYG fallback; Teams $20/seat adds +$5/model',
    bestRole: '#1 value flat-rate open coding & subagent pool',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://opencode.ai/docs/go',
  },
  {
    id: 'opencode-go-plus',
    provider: 'OpenCode',
    planName: 'OpenCode Go Plus',
    category: 'open-subagents',
    monthlyCostUsd: 40,
    annualMonthlyUsd: 36,
    integrationMode: 'both',
    acpCommand: 'opencode acp',
    openaiBaseUrl: 'https://opencode.ai/inference/openai/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'opencode-go-plus',
    modelsSummary: 'DeepSeek V4.1 Flash, GLM-5.3, Kimi, Qwen, MiniMax (~30 curated open coding models)',
    quotaSummary: '2×–4× Go limits (~$200+ DeepSeek V4.1 Flash pool) with live opencode.allowance header',
    estimatedSubsidyMultiplier: '5×–10×+ (transparent)',
    privacyPosture:
      'Global region required for DeepSeek in OpenCode Privacy settings; use ZDR hosts for sensitive/red-team work',
    uncensoredFriendly: false,
    tosNote: 'Fully transparent allowance + Extra Usage PAYG fallback',
    bestRole: 'Heavy daily open-model subagent & multi-thread coding pool',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://opencode.ai/docs/go',
  },
  {
    id: 'chutes-plus',
    provider: 'Chutes.ai',
    planName: 'Chutes.ai Plus',
    category: 'uncensored-zdr',
    monthlyCostUsd: 10,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://llm.chutes.ai/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:chutes',
    modelsSummary: 'Open-weight + abliterated DeepSeek/GLM/Qwen/Kimi',
    quotaSummary: '2,000 RPD (Base $3 / 300 RPD & Pro $20 / 5,000 RPD also available)',
    estimatedSubsidyMultiplier: 'High flat-rate RPD',
    privacyPosture: 'ZDR + hardware TEE confidential compute',
    uncensoredFriendly: true,
    tosNote: 'OpenAI-compatible endpoint designed for programmatic coding agents & research',
    bestRole: 'Affordable ZDR + TEE uncensored/abliterated open-weight subagents',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://chutes.ai',
  },
  {
    id: 'synthetic-standard',
    provider: 'Synthetic.new',
    planName: 'Synthetic.new Standard',
    category: 'open-subagents',
    monthlyCostUsd: 30,
    annualMonthlyUsd: null,
    integrationMode: 'both',
    acpCommand: null,
    openaiBaseUrl: 'https://api.synthetic.new/openai/v1',
    anthropicBaseUrl: 'https://api.synthetic.new/anthropic/v1',
    suggestedEngineKey: 'custom:synthetic',
    modelsSummary: 'Curated open-weight coding & reasoning models (OpenAI + Anthropic APIs)',
    quotaSummary:
      'Weekly pool w/ continuous 2% regen every 202 min + 1 free reset/mo (Go $9 / Big $90 also available)',
    estimatedSubsidyMultiplier: '4×–10×',
    privacyPosture: 'No training, 14-day auto-delete',
    uncensoredFriendly: false,
    tosNote: 'Dual OpenAI + Anthropic-compatible endpoints built for agent harnesses',
    bestRole: 'Regenerating weekly open-model pool with Anthropic-API drop-in',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://synthetic.new',
  },
  {
    id: 'nanogpt-pro',
    provider: 'NanoGPT',
    planName: 'NanoGPT Pro',
    category: 'uncensored-zdr',
    monthlyCostUsd: 12,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.nano-gpt.com/api/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:nanogpt',
    modelsSummary: 'Open-weight, uncensored & privacy-first models (+ PAYG $0.10 crypto min)',
    quotaSummary: '~60M weekly open-model input tokens; Subscription-only key pin',
    estimatedSubsidyMultiplier: '6×–15×',
    privacyPosture: 'Fail-closed zdr_policy: zdr_only (errors instead of leaking)',
    uncensoredFriendly: true,
    tosNote: 'Pin subscription-only key so automated loops never drain PAYG balance',
    bestRole: 'Fail-closed ZDR enforcement & uncensored open-model subagents',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://nano-gpt.com',
  },
  {
    id: 'venice-pro-plus',
    provider: 'Venice.ai',
    planName: 'Venice.ai Pro Plus / PAYG',
    category: 'uncensored-zdr',
    monthlyCostUsd: 68,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.venice.ai/api/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:venice',
    modelsSummary: 'Dolphin / Venice Uncensored, DeepSeek Unrestricted, abliterated Qwen/GLM',
    quotaSummary: '$68/mo w/ $75 credits + 2mo banking; PAYG available',
    estimatedSubsidyMultiplier: '1.1× + uncensored ZDR',
    privacyPosture: 'Private ZDR + TEE/E2EE',
    uncensoredFriendly: true,
    tosNote: 'API-first uncensored & privacy-hardened inference with TEE/E2EE',
    bestRole: 'Security-audit / red-team & unrestricted inference with TEE/E2EE',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://venice.ai',
  },
  {
    id: 'featherless-payg',
    provider: 'Featherless.ai',
    planName: 'Featherless.ai Developer PAYG',
    category: 'uncensored-zdr',
    monthlyCostUsd: 0,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.featherless.ai/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:featherless',
    modelsSummary: '50,000+ HuggingFace & abliterated models, up to 100 CUs, 256k ctx',
    quotaSummary: '$0/mo base, $5+ prepaid Developer PAYG',
    estimatedSubsidyMultiplier: '1.0× PAYG (50k+ models)',
    privacyPosture: 'ZDR by default',
    uncensoredFriendly: true,
    tosNote:
      'IMPORTANT: Use Developer PAYG ONLY — the $25/mo flat Chat plan explicitly prohibits automated agents/bots.',
    bestRole: 'Long-tail HuggingFace & abliterated model inference via Developer PAYG',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://featherless.ai',
  },
  {
    id: 'claude-max',
    provider: 'Anthropic',
    planName: 'Claude Max',
    category: 'frontier-acp',
    monthlyCostUsd: 100,
    annualMonthlyUsd: null,
    integrationMode: 'both',
    acpCommand: 'claude-agent-acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: 'https://api.anthropic.com',
    suggestedEngineKey: 'acp:claude-max',
    modelsSummary: 'Claude Opus / Sonnet / Haiku frontier coding models',
    quotaSummary: '5× Pro (5h + weekly) + $100/mo bundled Console API credits',
    estimatedSubsidyMultiplier: '6×–15×',
    privacyPosture: 'Anthropic plan terms (Console API credits follow API retention policy)',
    uncensoredFriendly: false,
    tosNote:
      'Use unmodified claude-agent-acp locally or bundled Console API credits; never scrape consumer OAuth tokens.',
    bestRole: 'Frontier architecture, hard debugging & bundled Console API credits',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://claude.com/pricing',
  },
  {
    id: 'claude-ultra',
    provider: 'Anthropic',
    planName: 'Claude Ultra',
    category: 'frontier-acp',
    monthlyCostUsd: 200,
    annualMonthlyUsd: null,
    integrationMode: 'both',
    acpCommand: 'claude-agent-acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: 'https://api.anthropic.com',
    suggestedEngineKey: 'acp:claude-ultra',
    modelsSummary: 'Claude Opus / Sonnet / Haiku frontier coding models',
    quotaSummary: '10× Pro weekly, NO 5-hour cap + $200/mo bundled Console API credits',
    estimatedSubsidyMultiplier: '10×–40×+',
    privacyPosture: 'Anthropic plan terms (Console API credits follow API retention policy)',
    uncensoredFriendly: false,
    tosNote:
      'Use unmodified claude-agent-acp locally or bundled Console API credits; never scrape consumer OAuth tokens.',
    bestRole: 'Sustained heavy frontier ACP sessions without 5-hour throttling',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://claude.com/pricing',
  },
  {
    id: 'chatgpt-plus',
    provider: 'OpenAI',
    planName: 'ChatGPT Plus (Codex)',
    category: 'frontier-acp',
    monthlyCostUsd: 20,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'codex-acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:codex-plus',
    modelsSummary: 'GPT / Codex frontier reasoning & coding models',
    quotaSummary: 'Shared 5h + weekly pool across ChatGPT & Codex',
    estimatedSubsidyMultiplier: '3×–10×',
    privacyPosture: 'ChatGPT account data-control / workspace retention settings',
    uncensoredFriendly: false,
    tosNote: 'OpenAI officially permits Sign in with ChatGPT OAuth in codex-acp.',
    bestRole: 'Entry frontier Codex ACP coding & second-opinion reviews at $20/mo',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://openai.com/chatgpt/pricing',
  },
  {
    id: 'chatgpt-pro',
    provider: 'OpenAI',
    planName: 'ChatGPT Pro 100 / 200',
    category: 'frontier-acp',
    monthlyCostUsd: 100,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'codex-acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:codex-pro',
    modelsSummary: 'GPT / Codex frontier reasoning models (Pro 200 $200/mo adds Ultrafast)',
    quotaSummary: 'No 5-hour cap; large weekly Codex/reasoning pool',
    estimatedSubsidyMultiplier: '5×–30×+',
    privacyPosture: 'ChatGPT Pro data-control / retention settings',
    uncensoredFriendly: false,
    tosNote: 'OpenAI officially permits Sign in with ChatGPT OAuth in codex-acp.',
    bestRole: 'High-volume Codex ACP sessions & Ultrafast reasoning without 5h cap',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://openai.com/chatgpt/pricing',
  },
  {
    id: 'google-ai-pro',
    provider: 'Google',
    planName: 'Google AI Pro (Antigravity)',
    category: 'frontier-acp',
    monthlyCostUsd: 19.99,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'agy acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:agy',
    modelsSummary: 'Gemini Pro / Flash 1M context via Antigravity (Free $0 & Ultra $99.99/$200 available)',
    quotaSummary: 'Rolling 5h + weekly Antigravity cap, 1M context',
    estimatedSubsidyMultiplier: '3×–10×',
    privacyPosture: 'Google AI Pro / Antigravity consumer plan terms',
    uncensoredFriendly: false,
    tosNote:
      'Legacy gemini-cli free consumer OAuth sunset June 2026; use agy acp for consumer plans or gemini --acp with paid API key (tracks both acp:agy and acp:gemini runs).',
    bestRole: '1M-context repo synthesis & Gemini ACP tasks',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://one.google.com/about/google-ai-plans/',
  },
  {
    id: 'copilot-pro-plus',
    provider: 'GitHub',
    planName: 'GitHub Copilot Pro+ (or Pro $10)',
    category: 'frontier-acp',
    monthlyCostUsd: 39,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'copilot --acp --stdio',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:copilot',
    modelsSummary: 'Claude, GPT, Gemini & Grok multi-model pool via AI Credits',
    quotaSummary:
      '7,000 AI Credits/mo ($70 value; Pro $10 gives $15, Max $100 gives $200) across Claude/GPT/Gemini/Grok',
    estimatedSubsidyMultiplier: '1.79× explicit (1.5×–2.0×)',
    privacyPosture: 'GitHub Copilot zero-data-retention / telemetry opt-out policies',
    uncensoredFriendly: false,
    tosNote: 'Official copilot --acp --stdio integration with explicit AI Credit metering',
    bestRole: 'Multi-model frontier fallback (Claude/GPT/Gemini/Grok) in one subscription',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://github.com/features/copilot/plans',
  },
  {
    id: 'grok-x-sub',
    provider: 'xAI / X',
    planName: 'The X Subscription (Grok Build)',
    category: 'frontier-acp',
    monthlyCostUsd: 30,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'grok agent stdio',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:grok',
    modelsSummary: 'Native Grok / Composer models + 3P models via credits (Plus $8 / Super $100 / Ultra $200)',
    quotaSummary:
      '4× weekly pool on native Grok/Composer models (3P models billed 1× API list via credits)',
    estimatedSubsidyMultiplier: 'High native / 1× 3P',
    privacyPosture: 'X / xAI subscription privacy settings',
    uncensoredFriendly: false,
    tosNote: 'Drive locally via official grok agent stdio CLI',
    bestRole: 'Native Grok / Composer coding agent runs over ACP stdio',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://x.ai',
  },
  {
    id: 'mistral-vibe-pro',
    provider: 'Mistral',
    planName: 'Mistral Vibe Pro',
    category: 'frontier-acp',
    monthlyCostUsd: 14.99,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'vibe-acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:vibe',
    modelsSummary: 'Mistral Devstral / Codestral coding models',
    quotaSummary: '~6× Free, all-day coding fair-use cap (API billed separately)',
    estimatedSubsidyMultiplier: 'Moderate',
    privacyPosture: 'EU/GDPR-aligned Mistral Pro privacy controls',
    uncensoredFriendly: false,
    tosNote: 'Vibe Pro fair-use coding plan; La Plateforme API usage is billed separately',
    bestRole: 'EU-hosted coding ACP companion for Devstral/Codestral',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://mistral.ai',
  },
  {
    id: 'kilo-code',
    provider: 'Kilo Code',
    planName: 'Kilo Code (Gateway / Pass)',
    category: 'aggregator',
    monthlyCostUsd: 0,
    annualMonthlyUsd: null,
    integrationMode: 'acp-cli',
    acpCommand: 'kilo acp',
    openaiBaseUrl: null,
    anthropicBaseUrl: null,
    suggestedEngineKey: 'acp:kilo',
    modelsSummary: '500+ models via BYOK ($0/mo) or optional Pass ($19–$199)',
    quotaSummary: '0% markup across 500+ models',
    estimatedSubsidyMultiplier: '1.0×',
    privacyPosture: 'Pass-through routing governed by BYOK / upstream provider policies',
    uncensoredFriendly: false,
    tosNote: '0%-markup gateway over kilo acp with optional Pass tiers',
    bestRole: '0%-markup 500+ model ACP gateway when mixing BYOK & Pass',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://kilocode.ai',
  },
  {
    id: 'zai-glm-lite',
    provider: 'Z.ai',
    planName: 'Z.ai GLM Coding Lite',
    category: 'open-subagents',
    monthlyCostUsd: 18,
    annualMonthlyUsd: 12.6,
    integrationMode: 'both',
    acpCommand: null,
    openaiBaseUrl: 'https://api.z.ai/api/coding/paas/v4',
    anthropicBaseUrl: 'https://api.z.ai/api/anthropic',
    suggestedEngineKey: 'custom:zai',
    modelsSummary: 'GLM-5.4 / GLM-5.3 + bundled web/vision MCPs (Pro $80 / Max $168 also available)',
    quotaSummary: '2,000 credits/5h, 10,000/wk hard-capped (GLM-5.4/5.3 + web/vision MCPs)',
    estimatedSubsidyMultiplier: '4×–8×',
    privacyPosture: 'Review Z.ai coding endpoint data retention terms for sensitive repos',
    uncensoredFriendly: false,
    tosNote: 'Hard-capped 5h/weekly coding plan supporting OpenAI & Anthropic protocols',
    bestRole: 'Dedicated GLM-5.4/5.3 coding + built-in web/vision MCP tools',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://z.ai',
  },
  {
    id: 'minimax-go',
    provider: 'MiniMax',
    planName: 'MiniMax M Plan Go',
    category: 'open-subagents',
    monthlyCostUsd: 22,
    annualMonthlyUsd: null,
    integrationMode: 'both',
    acpCommand: null,
    openaiBaseUrl: 'https://api.minimax.io/v1',
    anthropicBaseUrl: 'https://api.minimax.io/anthropic',
    suggestedEngineKey: 'custom:minimax',
    modelsSummary: 'MiniMax M4 (1M ctx) + DeepSeek V4.1 Flash (Explore $55 / Build $132 / Scale $200)',
    quotaSummary: '1M ctx M4 + DeepSeek V4.1 Flash bypass 5h cap; 0.5× off-peak',
    estimatedSubsidyMultiplier: '5×–12×',
    privacyPosture: 'MiniMax international API retention policy',
    uncensoredFriendly: false,
    tosNote: 'Off-peak 0.5× multiplier & 5h cap bypass on DeepSeek V4.1 Flash',
    bestRole: '1M-context M4 + off-peak open coding burst capacity',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://platform.minimax.io',
  },
  {
    id: 'kimi-code-plus',
    provider: 'Moonshot / Kimi',
    planName: 'Kimi Code Plus',
    category: 'open-subagents',
    monthlyCostUsd: 19,
    annualMonthlyUsd: 15,
    integrationMode: 'both',
    acpCommand: null,
    openaiBaseUrl: 'https://api.kimi.ai/coding/v1',
    anthropicBaseUrl: 'https://api.kimi.ai/coding',
    suggestedEngineKey: 'custom:kimi',
    modelsSummary: 'Kimi coding & long-context reasoning models',
    quotaSummary: 'Rolling 5h + 7d + monthly cap',
    estimatedSubsidyMultiplier: '4×–8×',
    privacyPosture:
      'Warning: OpenPlatform ToS allows training unless enterprise contract — non-sensitive repos only',
    uncensoredFriendly: false,
    tosNote: 'Restrict to non-sensitive repos unless covered by an enterprise ZDR contract',
    bestRole: 'Open-source & non-sensitive repos needing Kimi coding models',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://kimi.ai',
  },
  {
    id: 'openrouter-free-unlock',
    provider: 'OpenRouter',
    planName: 'OpenRouter ($10 Top-Up Unlock)',
    category: 'aggregator',
    monthlyCostUsd: 0,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://openrouter.ai/api/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'openrouter',
    modelsSummary: '500+ models + :free tier + Verified ZDR provider routing',
    quotaSummary:
      'Unlocks 1,000 :free RPD permanently + Verified ZDR (zdr: true) routing ($0/mo recurring, one-time $10 credit)',
    estimatedSubsidyMultiplier: '1,000 :free RPD + 1.0× PAYG',
    privacyPosture: 'Supports provider.zdr: true hard routing to Verified Zero Data Retention endpoints',
    uncensoredFriendly: true,
    tosNote: 'One-time $10 credit unlocks 1,000 :free requests/day permanently',
    bestRole: 'Universal fallback aggregator, 1,000 :free RPD & Verified ZDR routing',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://openrouter.ai',
  },
  {
    id: 'cerebras-payg',
    provider: 'Cerebras',
    planName: 'Cerebras Inference / Code Pro',
    category: 'lightspeed',
    monthlyCostUsd: 0,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.cerebras.ai/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:cerebras',
    modelsSummary: 'Wafer-scale ultra-fast Llama / Qwen / GLM coding models ($0/mo PAYG or $50/mo Code Pro)',
    quotaSummary: '1,800–4,000+ TPS wafer-scale speeds; default no-retention ZDR',
    estimatedSubsidyMultiplier: 'Lightspeed PAYG / $50 Code Pro',
    privacyPosture: 'Default no-retention ZDR',
    uncensoredFriendly: false,
    tosNote: 'Built for sub-second repo search, small edits & instant verification helpers',
    bestRole: '1,800–4,000+ TPS wafer-scale repo search & small-edit helper',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://cerebras.ai/inference',
  },
  {
    id: 'groq-free',
    provider: 'Groq',
    planName: 'Groq Free / PAYG',
    category: 'lightspeed',
    monthlyCostUsd: 0,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.groq.com/openai/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:groq',
    modelsSummary: 'LPU-accelerated Llama, Qwen, DeepSeek & Whisper models',
    quotaSummary:
      '300–800+ TPS; Free tier 10–30 RPM, 100–1,000 RPD, ~8K TPM; self-serve Console ZDR toggle',
    estimatedSubsidyMultiplier: 'Free tier / PAYG',
    privacyPosture: 'Self-serve Console ZDR toggle available',
    uncensoredFriendly: false,
    tosNote: 'Toggle ZDR on in Groq Console before routing sensitive codebases',
    bestRole: 'Zero-cost lightspeed helper for small edits, triage & fast checks',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://groq.com/pricing',
  },
  {
    id: 'deepinfra-zdr',
    provider: 'DeepInfra / Fireworks / Together',
    planName: 'DeepInfra / Fireworks / Together (Western ZDR)',
    category: 'uncensored-zdr',
    monthlyCostUsd: 0,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.deepinfra.com/v1/openai',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:deepinfra',
    modelsSummary: 'Western ZDR open-weight PAYG (DeepSeek Flash ~$0.09–$0.14/M)',
    quotaSummary: '$0/mo PAYG; low per-token Western-hosted open-weight inference',
    estimatedSubsidyMultiplier: '1.0× Western ZDR PAYG',
    privacyPosture:
      'Western ZDR open-weight PAYG (DeepSeek Flash ~$0.09–$0.14/M) — safer than api.deepseek.com which trains by default',
    uncensoredFriendly: true,
    tosNote: 'Safer Western ZDR alternative to api.deepseek.com default training terms',
    bestRole: 'Low-cost Western ZDR PAYG for DeepSeek/Qwen without default training',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://deepinfra.com',
  },
  {
    id: 'poe-api',
    provider: 'Poe',
    planName: 'Poe Developer API',
    category: 'aggregator',
    monthlyCostUsd: 4.99,
    annualMonthlyUsd: null,
    integrationMode: 'openai-api',
    acpCommand: null,
    openaiBaseUrl: 'https://api.poe.com/v1',
    anthropicBaseUrl: null,
    suggestedEngineKey: 'custom:poe',
    modelsSummary: 'Frontier & open models via Poe subscription compute points ($4.99–$249.99/mo)',
    quotaSummary:
      '500 RPM OpenAI-compatible API drawing directly from sub/compute points across frontier & open models',
    estimatedSubsidyMultiplier: 'Compute-point backed',
    privacyPosture: 'Follows Poe Developer API retention & bot-provider policies',
    uncensoredFriendly: false,
    tosNote: 'Draws directly from existing Poe subscription compute points at 500 RPM',
    bestRole: 'Using existing Poe compute points via OpenAI-compatible API',
    verifiedAt: CATALOG_VERIFIED_AT,
    sourceUrl: 'https://creator.poe.com/docs/external-applications/openai-compatible-api',
  },
];

const PLAN_BY_ID = new Map<string, MarketSubscriptionPlan>(
  CURATED_SUBSCRIPTION_CATALOG.map((plan) => [plan.id, plan]),
);

function findPlan(id: string): MarketSubscriptionPlan {
  const plan = PLAN_BY_ID.get(id);
  if (!plan) {
    throw new Error(`Missing curated subscription plan: ${id}`);
  }
  return plan;
}

function matchesEngineOrEndpoint(
  needles: readonly string[],
  activeSubscriptions: readonly ActiveSubscriptionInput[],
  customEndpoints: readonly CustomEndpointRecord[],
): boolean {
  for (const sub of activeSubscriptions) {
    const key = sub.engineKey.toLowerCase();
    const label = (sub.label ?? '').toLowerCase();
    if (needles.some((n) => key.includes(n) || label.includes(n))) {
      return true;
    }
  }
  for (const ep of customEndpoints) {
    const combined = `${ep.providerId} ${ep.baseUrl} ${ep.name}`.toLowerCase();
    if (needles.some((n) => combined.includes(n))) {
      return true;
    }
  }
  return false;
}

function hasZdrOrLocalEndpoint(
  activeSubscriptions: readonly ActiveSubscriptionInput[],
  customEndpoints: readonly CustomEndpointRecord[],
): boolean {
  if (customEndpoints.some((ep) => ep.isLocal)) {
    return true;
  }
  return matchesEngineOrEndpoint(
    ['chutes', 'venice', 'nano-gpt', 'nanogpt', 'featherless', 'deepinfra', 'openrouter', 'ollama'],
    activeSubscriptions,
    customEndpoints,
  );
}

function compute30DayDirectApiSpend(
  runs: readonly RunLogEntry[],
  activeSubscriptions: readonly ActiveSubscriptionInput[],
  now: Date,
): number {
  const nowMs = now.getTime();
  const cutoffMs = nowMs - 30 * 24 * 60 * 60 * 1000;
  const subKeys = new Set(activeSubscriptions.map((s) => s.engineKey));

  let total = 0;
  for (const run of runs) {
    const ts = Date.parse(run.timestamp);
    if (!Number.isFinite(ts) || ts < cutoffMs || ts > nowMs + 60_000) {
      continue;
    }
    const isSubRun =
      subKeys.has(run.agent) || (run.agent === 'local' && subKeys.has('local'));
    if (!isSubRun && Number.isFinite(run.costUsd) && run.costUsd > 0) {
      total += run.costUsd;
    }
  }
  return Number(total.toFixed(2));
}

/**
 * Generates up to 4 personalized, non-duplicate subscription recommendations
 * based on 30-day non-subscription API spend, configured endpoints, and task mix.
 */
export function computeSubscriptionRecommendations(input: {
  runs: readonly RunLogEntry[];
  activeSubscriptions: readonly ActiveSubscriptionInput[];
  customEndpoints: readonly CustomEndpointRecord[];
  requireZdrAdvisory?: boolean | undefined;
  now?: Date | undefined;
}): SubscriptionRecommendation[] {
  const now = input.now ?? new Date();
  const directSpendUsd = compute30DayDirectApiSpend(
    input.runs,
    input.activeSubscriptions,
    now,
  );

  const recommendations: SubscriptionRecommendation[] = [];
  const seenPlanIds = new Set<string>();

  const pushRec = (
    planId: string,
    reason: string,
    estimatedMonthlySavingsUsd: number | null,
  ): void => {
    if (seenPlanIds.has(planId) || recommendations.length >= 4) {
      return;
    }
    const plan = findPlan(planId);
    seenPlanIds.add(planId);
    recommendations.push({
      planId: plan.id,
      provider: plan.provider,
      planName: plan.planName,
      monthlyCostUsd: plan.monthlyCostUsd,
      category: plan.category,
      reason,
      estimatedMonthlySavingsUsd,
    });
  };

  const hasSecurityRuns = input.runs.some((r) => r.taskType === 'security-audit');
  const hasVenice = matchesEngineOrEndpoint(
    ['venice'],
    input.activeSubscriptions,
    input.customEndpoints,
  );

  if (input.requireZdrAdvisory === true) {
    const hasChutes = matchesEngineOrEndpoint(
      ['chutes'],
      input.activeSubscriptions,
      input.customEndpoints,
    );
    const hasNanoGpt = matchesEngineOrEndpoint(
      ['nanogpt', 'nano-gpt'],
      input.activeSubscriptions,
      input.customEndpoints,
    );
    const hasCopilot = matchesEngineOrEndpoint(
      ['acp:copilot', 'copilot'],
      input.activeSubscriptions,
      input.customEndpoints,
    );
    const hasClaude = matchesEngineOrEndpoint(
      ['acp:claude', 'claude-max', 'claude-ultra'],
      input.activeSubscriptions,
      input.customEndpoints,
    );
    const hasMistral = matchesEngineOrEndpoint(
      ['mistral', 'vibe'],
      input.activeSubscriptions,
      input.customEndpoints,
    );
    const hasDeepInfra = matchesEngineOrEndpoint(
      ['deepinfra', 'fireworks', 'together'],
      input.activeSubscriptions,
      input.customEndpoints,
    );

    if (hasSecurityRuns && !hasNanoGpt) {
      pushRec(
        'nanogpt-pro',
        'Business ZDR advisory: security-audit runs detected; NanoGPT Pro ($12/mo) enforces fail-closed zdr_only routing.',
        null,
      );
    }
    if (!hasChutes) {
      pushRec(
        'chutes-plus',
        'Business ZDR advisory: Chutes.ai Plus ($10/mo) provides hardware TEE + ZDR open-weight coding & subagent pools.',
        null,
      );
    }
    if (!hasNanoGpt) {
      pushRec(
        'nanogpt-pro',
        'Business ZDR advisory: NanoGPT Pro ($12/mo) enforces fail-closed zdr_only routing so client code never falls back to non-ZDR hosts.',
        null,
      );
    }

    if (directSpendUsd >= 110 && !hasClaude) {
      pushRec(
        'claude-max',
        `Business ZDR advisory: 30-day direct API spend is $${directSpendUsd.toFixed(2)}; Claude Max ($100/mo) bundles 5× Pro ACP capacity plus $100/mo Console API credits under API retention terms.`,
        Math.round(directSpendUsd - 100),
      );
    } else if (!hasCopilot) {
      const savings = directSpendUsd > 45 ? Math.round(directSpendUsd - 39) : null;
      pushRec(
        'copilot-pro-plus',
        'Business ZDR advisory: GitHub Copilot Pro+ ($39/mo) unlocks $70 of multi-model ACP credits with enterprise ZDR and telemetry opt-out controls.',
        savings,
      );
    }

    if (!hasMistral) {
      pushRec(
        'mistral-vibe-pro',
        'Business ZDR advisory: Mistral Vibe Pro ($14.99/mo) provides EU/GDPR-aligned Devstral/Codestral coding ACP coverage.',
        null,
      );
    }
    if (hasSecurityRuns && !hasVenice) {
      pushRec(
        'venice-pro-plus',
        'Business ZDR advisory: Venice.ai Pro Plus / PAYG provides private ZDR + TEE/E2EE inference for security audits.',
        null,
      );
    }
    if (!hasDeepInfra) {
      pushRec(
        'deepinfra-zdr',
        'Business ZDR advisory: Western ZDR open-weight PAYG avoids non-ZDR / training-by-default endpoints (such as kimi-code-plus or non-ZDR OpenCode regions).',
        null,
      );
    }
    return recommendations.slice(0, 4);
  }

  // 1. OpenCode Go (#1 flat-rate open coding & subagent pool)
  const hasOpenCode = matchesEngineOrEndpoint(
    ['opencode'],
    input.activeSubscriptions,
    input.customEndpoints,
  );
  if (!hasOpenCode) {
    const savings = directSpendUsd > 12 ? Math.round(directSpendUsd - 10) : null;
    const reason =
      directSpendUsd > 12
        ? `30-day direct API spend is $${directSpendUsd.toFixed(2)}; OpenCode Go ($10/mo) includes ~$100–$105/mo of DeepSeek V4.1 Flash + ~30 open coding models.`
        : 'Highest-value flat-rate coding & subagent pool ($10/mo for ~$100–$105/mo DeepSeek V4.1 Flash & GLM-5.3 via opencode acp or OpenAI API).';
    pushRec('opencode-go', reason, savings);
  }

  // 2. ZDR / uncensored coverage or security-audit runs
  const hasZdr = hasZdrOrLocalEndpoint(input.activeSubscriptions, input.customEndpoints);

  if (!hasZdr) {
    if (hasSecurityRuns) {
      pushRec(
        'nanogpt-pro',
        'Security-audit runs detected without a ZDR/local endpoint; NanoGPT Pro ($12/mo) enforces fail-closed zdr_only routing.',
        null,
      );
      if (!hasVenice) {
        pushRec(
          'venice-pro-plus',
          'Add Venice.ai Pro Plus / PAYG for TEE/E2EE private uncensored inference during red-team & security audits.',
          null,
        );
      }
    } else {
      pushRec(
        'chutes-plus',
        'No ZDR or local endpoint configured; Chutes.ai Plus ($10/mo) gives 2,000 RPD with hardware TEE + ZDR on open & abliterated models.',
        null,
      );
    }
  } else if (hasSecurityRuns && !hasVenice) {
    pushRec(
      'venice-pro-plus',
      'Security-audit runs detected; Venice.ai Pro Plus / PAYG provides private ZDR + TEE/E2EE uncensored models.',
      null,
    );
  }

  // 3. Higher-spend frontier ACP recommendation
  const hasFrontierSub = matchesEngineOrEndpoint(
    ['acp:claude', 'claude-max', 'claude-ultra', 'acp:copilot', 'copilot'],
    input.activeSubscriptions,
    input.customEndpoints,
  );
  if (directSpendUsd >= 45 && !hasFrontierSub) {
    if (directSpendUsd >= 110) {
      pushRec(
        'claude-max',
        `30-day direct API spend is $${directSpendUsd.toFixed(2)}; Claude Max ($100/mo) bundles 5× Pro ACP capacity plus $100/mo Console API credits.`,
        Math.round(directSpendUsd - 100),
      );
    } else {
      pushRec(
        'copilot-pro-plus',
        `30-day direct API spend is $${directSpendUsd.toFixed(2)}; GitHub Copilot Pro+ ($39/mo) unlocks $70 of multi-model Claude/GPT/Gemini/Grok ACP credits.`,
        Math.round(directSpendUsd - 39),
      );
    }
  }

  // 4. Lightspeed helper / free fallback
  const hasLightspeed = matchesEngineOrEndpoint(
    ['cerebras', 'groq'],
    input.activeSubscriptions,
    input.customEndpoints,
  );
  const isColdStart =
    input.activeSubscriptions.length === 0 && input.customEndpoints.length === 0;

  if (!hasLightspeed && (input.runs.length >= 5 || isColdStart)) {
    pushRec(
      'groq-free',
      'Add Groq Free ($0/mo, 300–800+ TPS with self-serve Console ZDR toggle) for instant small-edit and repo-search helper turns.',
      null,
    );
  } else {
    const hasOpenRouter = matchesEngineOrEndpoint(
      ['openrouter'],
      input.activeSubscriptions,
      input.customEndpoints,
    );
    if (!hasOpenRouter && (input.runs.length >= 5 || isColdStart)) {
      pushRec(
        'openrouter-free-unlock',
        'A one-time $10 OpenRouter top-up permanently unlocks 1,000 :free requests/day plus Verified ZDR (zdr: true) routing.',
        null,
      );
    }
  }

  return recommendations.slice(0, 4);
}
