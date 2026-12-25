## Summary

<!-- What changed and why? Keep it concise and factual. -->

## Sacred Zones Checklist

- [ ] **User Data:** `userId` isolation, `ChordStore` contracts, and shadow snapshots remain intact.
- [ ] **Secrets & Credentials:** Zero plaintext secrets in logs, transcripts, or client bundles.
- [ ] **Permissions & Approvals:** Approval gates, mode ceilings, and `callHash` checks are preserved.
- [ ] **Env Workers:** Outbound WSS framing, Ed25519 pinning, `policy.json`, and process-tree kill remain enforced.
- [ ] **Web Styling:** Zero hardcoded `#hex` colors added outside `apps/web/src/styles/tokens.css` and `apps/web/src/styles/app.css`.

## Verification

List exact commands run and observed results:

- `pnpm typecheck`:
- `pnpm build`:
- `pnpm test`:
