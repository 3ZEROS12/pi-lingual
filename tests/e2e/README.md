# pi-lingual E2E Acceptance Testbed (`tests/e2e/`)

This directory houses the real-model end-to-end acceptance tests for `pi-lingual`.
It validates real LLM output quality, compiled mode prompts, clipboard redirection,
terminal card geometry, and cold-boot config hygiene.

## Why `*.e2e.ts`?

These files end in `*.e2e.ts` (not `*.test.ts`) so they are **completely decoupled from `npm test`** and will **never break offline CI or GitHub Actions runners**.

## How to Run

1. Build the extension (`npm run build`) so `dist/extension.js` exists.
2. Ensure `pi` CLI is installed and configured with a working model provider (`pi --version`).
3. Run the acceptance suite:

```bash
PI_LINGUAL_E2E=1 npm run e2e
```

When `PI_LINGUAL_E2E` is not set or when `pi` is offline, all real-model lanes skip gracefully without failing.

## Acceptance Lanes

| Lane | Target | File | Assertions Checked |
| :--- | :--- | :--- | :--- |
| **L1** | **Direct Rewrite** | `quality.e2e.ts` | Imperative verb start, 0 kill-list buzzwords, 0 Chinese residue |
| **L2** | **Spec Compiler** | `quality.e2e.ts` | Structured spec quality, imperative start, 0 kill-list buzzwords |
| **L3** | **Companion** | `quality.e2e.ts` | Dual-register differentiation (Jaccard similarity $\le 0.6$ between spoken and written) |
| **L5** | **Clipboard** | `clipboard.e2e.ts` | Windows PowerShell clipboard pipeline, Conventional Commits format, $\le 72$ chars first line |
| **L6** | **Visuals** | `visual.e2e.ts` | Tree card $\le 9$ lines, preview $\le 2$ lines, no border tears, graceful ultra-narrow degradation |
| **L7** | **Cold Boot** | `coldboot.e2e.ts` | 9-language zero-prompt boot, status badge, no HUD card, 0-write disk hygiene |
| **L8** | **Config Adherence** | `coldboot.e2e.ts` | Persisted pair/mode honored on boot and never rewritten |
| **L9** | **Config Degradation** | `coldboot.e2e.ts` | Legacy `english` alias resolves to Direct, corrupt config falls back without crashing |
