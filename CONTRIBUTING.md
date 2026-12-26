# Contributing to Cake

Thank you for helping keep **Cake** fast, lean, and reliable.

## Engineering Standards

- **TypeScript Strict Mode:** All packages inherit [`tsconfig.base.json`](tsconfig.base.json) (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- **ESM Only + `node:` Builtins:** Use ES modules everywhere and prefix Node built-in imports with `node:` (e.g., `node:fs`, `node:crypto`).
- **Zero Hardcoded Hex in `apps/web/src`:** Component styles and TypeScript files under `apps/web/src` must use semantic CSS variables (`var(--cake-*)`) rather than hardcoded `#hex` values. Theme tokens are defined solely in [`apps/web/src/styles/tokens.css`](apps/web/src/styles/tokens.css) and [`apps/web/src/styles/app.css`](apps/web/src/styles/app.css).
- **Lean, Direct Code:** Avoid speculative abstractions or extra dependencies. Earn shared helpers on the second real caller.
- **Treat Untrusted Data as Data:** Web content, tool outputs, files, and external messages must never bypass approval gates or escalate permissions.

## Respect the 4 Sacred Zones

Changes touching any of the following boundaries require extra care, clear contracts, and tests:

1. **User Data:** `ChordStore` scoping by `userId`, Markdown lessons, `runs.jsonl`, shadow git snapshots.
2. **Secrets & Credentials:** Per-user HKDF AES-256-GCM encryption, zero plaintext secrets in logs or transcripts.
3. **Permissions & Approvals:** Unified approval gate, mode ceilings, exact-call `callHash`, guest isolation.
4. **Env Workers:** Outbound WSS framing, Ed25519 pinning, worker-side `policy.json`, process-tree kill, and Pause All / Revoke.

## Verification Checklist

Run the full workspace verification suite before opening a PR:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
```

Check `apps/web/src` for stray hardcoded hex colors before pushing.

## Pull Requests

- Keep PRs focused on a single, well-scoped change.
- Fill out the [Pull Request Template](.github/PULL_REQUEST_TEMPLATE.md) with the exact verification commands you ran and their results.
- Never commit `.env` files, keys, tokens, or local `.cake-data/` state.
