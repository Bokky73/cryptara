# Adding an Insights Module End-to-End

This guide walks through adding a new research module (call it `<slug>`, in
kebab case, for example `fee-drift`) from server analyzer to page, tests,
docs, OpenAPI and CI. It follows the conventions the existing 64 Insights
API routes and 66 Insights pages use today.

`account-signers` is a complete, small module to copy from:

| Layer | Reference file(s) |
| --- | --- |
| Analyzer | `frontend/src/server/research/account-signers/{index,schema,service,evidenceReader,thresholds}.ts` |
| API route | `frontend/src/app/api/insights/account-signers/route.ts` |
| Page | `frontend/src/app/insights/account-signers/page.tsx` |
| Workbench UI | `frontend/src/components/research/account-signers/AccountSignersWorkbench.tsx` |
| Tests | `frontend/tests/features/account-signers/{domain,validation,route,component}.test.ts(x)`, `fixtures.ts`, `tsconfig.json` |
| E2E | `frontend/e2e/specs/account-signers.spec.ts` |
| Docs | `docs/features/account-signers.md` |

---

## 1. Server analyzer: `frontend/src/server/research/<slug>/`

| File | Contents |
| --- | --- |
| `schema.ts` | Zod request schema (`<camelSlug>RequestSchema`) and the result types |
| `service.ts` | The analyzer entry point, e.g. `inspect<Thing>(request)` |
| `evidenceReader.ts` (or similar) | All provider I/O, isolated so tests can replace it |
| pure helpers (`thresholds.ts`, `scoring.ts`, …) | Deterministic logic with no I/O |
| `index.ts` | Re-exports the schema, types and service, and nothing else |

Rules:

- **Bound every fetch.** Pass `signal: AbortSignal.timeout(<ms>)` (the
  reference uses 8 000 ms) or go through the provider adapter in
  `frontend/src/server/providers/adapter.ts`, which adds retries and a circuit
  breaker. No unbounded `fetch`.
- **Return an honest state, never a guess.** Results carry a `state`:
  - `complete`: all evidence read;
  - `partial`: some evidence missing or unusual, listed in `warnings`;
  - `unavailable`: the provider failed; say so in `coverageMessage`;
  - `unsupported`: this network or asset kind is out of scope.

  Do not fill missing fields with defaults that look like real data, and do
  not turn "unknown" into "safe".
- **Stamp freshness.** Include `generatedAt` (ISO time) so the page can show
  how old the data is.
- **No secrets, no signing.** Analyzers are read-only. They never accept a
  secret key and never build a transaction for the server to sign
  (ADR 0002).
- **Identity.** Key assets by chain and network as described in
  [CHAIN_AWARE_IDENTITY_MIGRATION.md](../CHAIN_AWARE_IDENTITY_MIGRATION.md);
  never by symbol alone.

## 2. API route: `frontend/src/app/api/insights/<slug>/route.ts`

All Insights routes follow this shape:

```ts
import { NextResponse } from "next/server";
import { fooRequestSchema, inspectFoo } from "@/server/research/<slug>";
import { checkRateLimit } from "@/server/security/rateLimit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  // 1. rate limit first, before reading the body
  const limited = checkRateLimit(request, { namespace: "<slug>:read", limit: 20, windowMs: 60_000 });
  if (limited) return limited;

  // 2. validate with the module's Zod schema
  const parsed = fooRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request", details: parsed.error.flatten() }, { status: 400 });
  }

  // 3. run the analyzer and map `unavailable` to 503
  const result = await inspectFoo(parsed.data);
  return NextResponse.json(result, {
    status: result.state === "unavailable" ? 503 : 200,
    headers: result.state === "unavailable" ? { "Retry-After": "15" } : undefined,
  });
}
```

If the module reads **wallet-scoped** data, add the session and capability
check between steps 2 and 3, as `account-signers` does:

```ts
import { resolveWalletSession } from "@/server/security/walletSession";
import { evaluateCapability } from "@/server/security/authz";

const session = resolveWalletSession(request, { suppliedWallet: parsed.data.walletAddress });
if (session.response) return session.response;
const walletAddress = session.wallet!;
const authz = evaluateCapability(
  { kind: "wallet", walletAddress, walletHash: "<slug>", chainFamily: "stellar", network: parsed.data.network },
  "portfolio:read",
  { walletAddress, network: parsed.data.network },
);
if (!authz.allowed) return NextResponse.json({ error: "auth_error" }, { status: 403 });
```

The wallet always comes from the session; a `walletAddress` in the body is
only checked against it.

`withApiHandler` (`frontend/src/server/api/withApiHandler.ts`) wraps the same
steps (`schema`, `rateLimit`, `auth`, `maxBodyBytes`) and is used by core
routes. You may use it for a new module, but keep the error body
`{ error: "invalid_request", details }` and the `503` + `Retry-After` mapping
so clients see the same contract as the other Insights routes.

## 3. Page: `frontend/src/app/insights/<slug>/page.tsx`

```tsx
import { InsightPageShell } from "@/components/research/shared/InsightPageShell";
import { FooWorkbench } from "@/components/research/<slug>/FooWorkbench";

export const metadata = { title: "Foo | Cryptara" };

export default function Page() {
  return (
    <InsightPageShell id="<slug>">
      <FooWorkbench />
    </InsightPageShell>
  );
}
```

In the workbench (`frontend/src/components/research/<slug>/`):

- **URL state.** Use `useInsightParam` / `useInsightQueryParams` instead of
  `useState` for shareable inputs (`asset`, `compare`, `network`,
  `chainFamily`, `window`). Never put wallet addresses or keys in the URL.
  See [features/insight-page-shell.md](../features/insight-page-shell.md).
- **Freshness and empty states.** Call
  `useInsightPageStatus({ capturedAt, empty })` so the shell shows the
  staleness stamp and the no-data state.
- **Honest states.** Render `partial`, `unavailable` and `unsupported` as
  visibly different states, with the analyzer's `warnings` and
  `coverageMessage` shown verbatim.
- **Accessibility.** Label every section (`aria-labelledby`) and table
  (`aria-label`); announce async results in an `aria-live="polite"` region;
  keep everything keyboard-reachable. `npm run test:a11y` and
  `e2e/specs/a11y-budget.spec.ts` cover the shared budget.
- **i18n.** Insights workbenches currently render English strings inline. If
  you add keys to `frontend/src/i18n/messages.ts`, add them for every locale
  and run `node scripts/check-i18n-parity.mjs`.

## 4. Register the module

| Where | What to add |
| --- | --- |
| `frontend/src/lib/commandPalette/insights.ts` | `["<slug>", "<Page title>", "<Tags>", "<search keywords>"]` in `INSIGHTS`. Tags come from `InsightTag` in `src/lib/commandPalette/schema.ts`: `EVM`, `Stellar`, `Governance`, `Liquidity`, `Security`. `tests/features/command-palette/domain.test.ts` keeps this list in sync with `src/app/insights`. |
| `frontend/src/app/insights/page.tsx` | Optional: a `MODULES` entry (`slug`, `title`, `description`, `domain`, `chains`) to feature it on the Insights index. |
| `.github/workflows/feature-<slug>.yml` | Copy `feature-account-data-entries.yml` and replace the slug. It runs the focused vitest suite, typecheck and lint on changes to the module's paths. |

## 5. Tests: `frontend/tests/features/<slug>/`

| File | Covers |
| --- | --- |
| `fixtures.ts` | Deterministic provider responses; no live network |
| `domain.test.ts` | Pure helpers and the analyzer with the evidence reader mocked: every `state`, including `unavailable` and `unsupported` |
| `validation.test.ts` | The Zod schema rejects bad input (wrong network, malformed address, oversized fields) |
| `route.test.ts` | The route with `vi.mock` for the analyzer, `rateLimit`, `walletSession` and `authz`: 400, 403, 429, 503 + `Retry-After`, 200 |
| `component.test.tsx` | The workbench renders each state and its warnings |
| `tsconfig.json` | Extends `../../../tsconfig.json` and includes the module's pure files, for the focused typecheck |

**Missing-data honesty tests are required:** at least one test per provider
failure that asserts the result is `unavailable` or `partial` with a warning,
and never a clean verdict.

Add a Playwright spec `frontend/e2e/specs/<slug>.spec.ts` that loads the page
with intercepted provider calls and checks the main state renders on
`chromium-desktop` and `chromium-mobile`.

## 6. Docs and OpenAPI

- `docs/features/<slug>.md`: what the module reads, what it never claims,
  and the exact commands to run its tests (copy the layout of
  `docs/features/account-signers.md`).
- `docs/openapi/v1/openapi.json`: add `POST /insights/<slug>` (paths are
  relative to `servers[0].url` `/api`) with an `operationId`
  (`postInsights<PascalSlug>`), the request schema, the `200` result, and
  `400`/`403`/`429`/`503` responses referencing the shared `Error`
  component. Then run `node scripts/check-openapi-coverage.mjs`.
- `docs/README.md`: no per-module entry is needed; the `features/` catalog
  link covers it.

## 7. PR verification checklist

From `frontend/`, replacing `<slug>`:

```bash
npx vitest run tests/features/<slug>
npx tsc --noEmit --project tests/features/<slug>/tsconfig.json
npx eslint src/server/research/<slug> src/components/research/<slug> src/app/api/insights/<slug> src/app/insights/<slug> tests/features/<slug> e2e/specs/<slug>.spec.ts
npx vitest run tests/features/command-palette tests/features/insight-page-shell
npx playwright test e2e/specs/<slug>.spec.ts --project=chromium-desktop --project=chromium-mobile
```

From the repo root:

```bash
node scripts/check-api-guards.mjs
node scripts/check-openapi-coverage.mjs
node scripts/check-i18n-parity.mjs
```

- [ ] Analyzer under `src/server/research/<slug>/`, all I/O time-bounded, no secrets or signing.
- [ ] Every result has `state`, `generatedAt`, and `warnings`/`coverageMessage` where relevant.
- [ ] Route rate-limits first, validates with Zod, maps `unavailable` to `503` + `Retry-After`.
- [ ] Wallet-scoped routes use `resolveWalletSession` and `evaluateCapability`.
- [ ] Page uses `InsightPageShell`; shareable inputs use `useInsightParam`; no wallet in the URL.
- [ ] Labelled sections and tables, `aria-live` for async results.
- [ ] Command palette entry added; feature workflow added.
- [ ] Domain, validation, route and component tests, including missing-data honesty tests; Playwright spec.
- [ ] `docs/features/<slug>.md` and the OpenAPI entry added.
