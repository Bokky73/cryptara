'use client';

import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';

export default function OfflineError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <RouteErrorBoundary
      error={error}
      reset={reset}
      title="Offline mode error"
      description="Something went wrong while loading the offline view. You can retry or return to the dashboard."
      fallbackHref="/"
      fallbackLabel="Back to dashboard"
    />
  );
}
