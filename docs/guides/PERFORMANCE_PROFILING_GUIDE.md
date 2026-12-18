# Performance Profiling Guide

This guide explains how to profile Next.js bundle size and Web Vitals regressions in Cryptara, how to interpret the budgets enforced by `docs/performance/budgets.json`, and how to keep heavy Web3 SDKs out of the critical path.

It is the companion to [`docs/PERFORMANCE_BUDGETS.md`](../PERFORMANCE_BUDGETS.md), which defines the policy. This guide is the operator playbook for when a budget check or Lighthouse run fails.

---

## 1. Where the budgets live

All enforced thresholds are declared in [`docs/performance/budgets.json`](../performance/budgets.json). The file is the single source of truth — the CI check script reads it directly, so changing a number there changes what CI enforces.

The schema has two top-level sections:

### `profiles`

Two device profiles are evaluated:

| Profile | Purpose |
| --- | --- |
| `desktop` | Fast network / desktop CPU. Used as the primary regression gate. |
| `constrainedMobile` | Slow 4G + throttled CPU. Used to catch regressions that only appear on low-end devices. |

Each profile carries the same set of thresholds:

| Key | Meaning |
| --- | --- |
| `bundles.initialJsKb` | Maximum total first-load JavaScript (KB, gzipped) for a route's initial payload. Budget: **220 KB**. |
| `bundles.routeChunkKb` | Maximum size of any single route-level chunk (KB, gzipped). Budget: **120 KB**. |
| `webVitals.lcpMs` | Largest Contentful Paint, milliseconds. |
| `webVitals.inpMs` | Interaction to Next Paint, milliseconds. |
| `webVitals.cls` | Cumulative Layout Shift (unitless). |
| `webVitals.ttfbMs` | Time to First Byte, milliseconds. |
| `apiLatencyMs` | Maximum acceptable API response latency, milliseconds. |
| `timeToFirstMeaningfulRiskResultMs` | End-to-end budget from navigation to the first rendered risk result. |

> **Note:** `constrainedMobile` thresholds are intentionally looser than `desktop`. A failure on `constrainedMobile` only is still a failure — do not "fix" it by editing the profile without a documented decision in `docs/PERFORMANCE_BUDGETS.md`.

### Reading a failure

When the check script fails it prints the offending metric, the observed value, the budget, and the profile. Example:

```
[perf-budget] FAIL constrainedMobile.bundles.routeChunkKb
  observed: 138.4 KB
  budget:   120 KB
  route:    /dashboard/risk
```

The `route` field tells you which chunk to attack first.

---

## 2. Running the checks locally

### 2.1 Production build

Bundle budgets are measured against a **production** build. Never profile `next dev` — development bundles are unminified and include HMR, so the numbers are meaningless.

```bash
cd frontend
npm run build
```

This produces `.next/` with the compiled route chunks and the build manifest used by the budget script.

### 2.2 Bundle budget check

```bash
cd frontend
npx tsx scripts/perf-budget-check.ts
```

The script:

1. Loads `docs/performance/budgets.json`.
2. Reads the `.next/` build output (route manifests + chunk sizes).
3. Compares each route's initial JS and largest route chunk against both profiles.
4. Exits non-zero if any threshold is exceeded.

Run it after every `npm run build` when you have touched dependencies, route structure, or anything imported at module scope.

### 2.3 The full performance test suite

```bash
cd frontend
npm run test:perf
```

`test:perf` wraps the budget check together with the Web Vitals assertions. Use this as the single command before opening a PR that could affect performance.

### 2.4 Bundle analyzer

When the budget check fails and you need to know *what* is in the chunk, run the analyzer:

```bash
cd frontend
ANALYZE=true npm run build
```

This writes an interactive treemap to `.next/analyze/`. Open the HTML report and look for:

- Duplicate copies of the same library (e.g. two `viem` versions).
- A Web3 SDK pulled into a route that does not need it.
- A large dependency imported at module scope in a shared layout.

---

## 3. Diagnosing Web Vitals spikes

### 3.1 LCP (Largest Contentful Paint)

**Symptom:** `webVitals.lcpMs` exceeds budget, usually on `constrainedMobile`.

**Common causes in Cryptara:**

1. **Hero content blocked by JS.** If the largest element is rendered only after a client-side data fetch, LCP tracks that fetch. Prefer server-rendered shells with skeleton placeholders.
2. **Web3 provider initialising before paint.** A wallet provider or RPC client constructed at module scope delays hydration. See §4.
3. **Unoptimised images.** Use `next/image` with explicit `width`/`height` and `priority` only on the true LCP element.
4. **Font loading.** A blocking `@font-face` without `font-display: swap` delays text LCP.

**How to confirm:** run Lighthouse in the Chrome DevTools Performance panel with 4x CPU throttling and Slow 4G, then inspect the LCP marker in the filmstrip. The "LCP breakdown" in the Lighthouse report splits the metric into TTFB, resource load delay, resource load duration, and element render delay — fix whichever segment dominates.

### 3.2 CLS (Cumulative Layout Shift)

**Symptom:** `webVitals.cls` exceeds budget.

**Common causes:**

1. **Async risk results shifting layout.** When a risk result arrives and replaces a placeholder of a different height, everything below it jumps. Reserve space with a fixed-height skeleton matching the final card.
2. **Wallet connection banners** injected above content after mount.
3. **Images and embeds without intrinsic dimensions.**
4. **Toast/notification containers** that push content instead of overlaying it.

**How to confirm:** in DevTools, enable "Layout Shift Regions" in the Rendering drawer and reload. Purple flashes mark every shift; click each in the Performance panel to see the offending node.

### 3.3 INP (Interaction to Next Paint)

**Symptom:** `webVitals.inpMs` exceeds budget.

**Common causes:**

1. **Long tasks on click.** Synchronous signature encoding, ABI decoding, or big-number math on the main thread. Move to a worker or chunk the work.
2. **Re-rendering large lists** on every keystroke in the risk input form. Memoise rows and debounce input.
3. **Hydration cost** from a large client component tree. Split into server components where possible.
4. **Third-party scripts** (analytics, wallet connectors) competing for the main thread.

**How to confirm:** record a Performance trace, interact with the page, and look for red-flagged long tasks (>50 ms) in the Interactions track. The INP breakdown attributes the delay to input delay, processing time, or presentation delay.

### 3.4 TTFB and API latency

`webVitals.ttfbMs` and `apiLatencyMs` are server-side budgets. If TTFB regresses:

- Check whether a route became dynamic (e.g. an accidental `cookies()` or `headers()` call at the top of a layout).
- Check for a blocking `await` in a server component that could be streamed with `<Suspense>`.
- For `apiLatencyMs`, profile the API route handler and any upstream RPC calls it makes.

`timeToFirstMeaningfulRiskResultMs` is the end-to-end budget covering navigation → data fetch → first rendered risk result. It is the metric most sensitive to regressions in the risk pipeline; if it fails while the individual metrics pass, look for added round-trips or serialised awaits in the risk fetch path.

---

## 4. Keeping heavy Web3 SDKs dynamically imported

The single largest source of bundle regressions is a Web3 SDK (`viem`, wallet connectors, Soroban client, contract ABIs) leaking into the initial bundle.

### Rules

1. **Never import a Web3 SDK at module scope in a shared layout or a server component that renders on every route.** Import it inside the client component that actually needs it.
2. **Use `next/dynamic` with `ssr: false`** for wallet-connection UI and anything that touches `window`:

   ```tsx
   import dynamic from 'next/dynamic';

   const WalletConnectButton = dynamic(
     () => import('@/components/wallet/WalletConnectButton'),
     { ssr: false, loading: () => <WalletButtonSkeleton /> }
   );
   ```

3. **Lazy-load contract ABIs and clients** at the point of use, not at the top of a module:

   ```ts
   async function getRiskContract() {
     const [{ createPublicClient }, { riskAbi }] = await Promise.all([
       import('viem'),
       import('@/lib/contracts/riskAbi'),
     ]);
     // ...
   }
   ```

4. **Prefer tree-shakeable imports.** Import named symbols from `viem/chains`, `viem/actions`, etc. rather than the barrel `viem` entrypoint where possible.
5. **Keep ABIs as `const` assertions** so TypeScript emits them as literals and bundlers can tree-shake unused entries.
6. **Do not re-export SDK types as values.** `export type { ... }` is erased; `export { ... }` is not.

### Verifying the split

After a change, run the analyzer (§2.4) and confirm the Web3 SDK appears only in the chunks for routes that genuinely need it. A quick sanity check:

```bash
cd frontend
npm run build
npx tsx scripts/perf-budget-check.ts
```

If `bundles.initialJsKb` jumps by more than ~20 KB after a dependency change, assume a Web3 SDK leaked into the initial bundle until proven otherwise.

---

## 5. Regression workflow

When CI fails a budget check:

1. Reproduce locally: `npm run build && npm run test:perf`.
2. Identify the failing metric and route from the script output.
3. Run the analyzer (`ANALYZE=true npm run build`) and find the largest new module in the offending chunk.
4. Apply the relevant fix from §3 or §4.
5. Re-run `npm run test:perf` and confirm all profiles pass.
6. If the budget genuinely must change, update `docs/performance/budgets.json` **and** document the rationale in `docs/PERFORMANCE_BUDGETS.md` in the same PR.

---

## 6. Related documents

- [`docs/PERFORMANCE_BUDGETS.md`](../PERFORMANCE_BUDGETS.md) — budget policy and rationale.
- [`docs/performance/budgets.json`](../performance/budgets.json) — enforced thresholds.
- [`docs/guides/SMART_CONTRACT_UPGRADE_CHECKLIST.md`](./SMART_CONTRACT_UPGRADE_CHECKLIST.md) — upgrade ceremony checklist.
- [`docs/README.md`](../README.md) — documentation index.