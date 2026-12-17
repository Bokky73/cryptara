'use client';

import { RouteErrorBoundary } from '@/components/RouteErrorBoundary';

export default function SnapshotsError({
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
      title="Failed to load snapshots"
      description="An unexpected error occurred while loading snapshot data. You can retry or return to the dashboard."
      fallbackHref="/"
      fallbackLabel="Back to dashboard"
    />
  );
}
