# ADR 0008: Offline-First Service Worker and Mutation Guards

## Status
Accepted

## Context
Cryptara is installable and should still open without a network, showing the
last captured scan and portfolio summaries. But a cached risk verdict, quote,
payment response or execution preview is dangerous: acting on stale data can
approve a transaction against a price or verdict that is no longer true, and
caching an authenticated response can leak one wallet's data to the next user
of the device.

## Decision
1. **Cache only the app shell and static assets.** On install the worker
   pre-caches `APP_SHELL_URLS` (`/`, `/dashboard`, `/scan`, `/strategy`,
   `/offline`, the manifest, logo and icons). `/_next/static/`, `/icons/` and
   `/brand/` are served cache-first.
2. **Network-only for every API call.** `isNetworkOnlyApi()` matches every
   `/api/` path (the explicit `NETWORK_ONLY_API_PREFIXES` list, `/api/execute`,
   `/api/auto-mode`, `/api/wallet`, `/api/session`, `/api/x402`, documents the
   most sensitive ones). These go through `networkOnly()`, which fetches with
   `cache: "no-store"` and never writes to Cache Storage.
3. **Never cache non-GET requests.** `isNeverCached()` lets every non-GET
   request pass through untouched.
4. **Offline navigation falls back to `/offline`**, which reads last-known
   summaries from `localStorage`, stamped with capture time and staleness.
5. **Mutations stay locked after offline.** Once the UI has seen an offline
   state it sets a session refresh lock: scan, execute, approve, pay and
   rule-change controls stay disabled until the user presses the explicit
   refresh action.
6. **Versioned caches.** `CACHE_VERSION` (`gr-shell-v1`) is defined in
   `frontend/src/sw/cacheVersion.ts` and in `frontend/public/sw.js`; activation
   deletes every other cache name and tells open windows
   (`SW_CACHE_UPDATED`).

## Implementing files
- `frontend/src/sw/strategies.ts`: `APP_SHELL_URLS`, `NETWORK_ONLY_API_PREFIXES`, `isNetworkOnlyApi`, `isNeverCached`, `networkOnly`, `cacheFirst`, `shellNavigation`
- `frontend/src/sw/serviceWorker.ts`: install, activate, message and fetch handlers
- `frontend/src/sw/cacheVersion.ts`: `CACHE_VERSION`
- `frontend/public/sw.js`: the worker the browser actually loads
- `frontend/src/components/ServiceWorkerRegister.tsx`: registers `/sw.js`

## Invariants
- The service worker MUST NEVER cache `/api/*` responses, non-GET requests, or anything carrying auth cookies.
- Offline data MUST be read-only and labelled with its capture time.
- State-changing controls MUST stay disabled after an offline period until an explicit refresh.
- `CACHE_VERSION` MUST be bumped in both `cacheVersion.ts` and `public/sw.js` whenever the shell or the strategy changes.

## Consequences
- **Positive**: the app opens offline without ever presenting a stale verdict, quote or payment as live, and private API data never reaches Cache Storage.
- **Trade-off**: no offline reads of live API data beyond what the app saved to `localStorage`.
- **Known gaps**: `public/sw.js` is a hand-kept copy of `src/sw/*` and can drift; generating it from the TypeScript source would remove that risk. `shellNavigation()` caches successful same-origin navigations, so page HTML for routes outside `APP_SHELL_URLS` can be stored; it must stay free of wallet-specific data (wallet data is loaded from `/api/*` after load). `frontend/src/serviceWorker.ts` is an older, unused worker with a different cache name.

## Related
- [OFFLINE_MODE.md](../OFFLINE_MODE.md)
