"use client";

import { useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { z } from "zod";

export type UrlFilterSchema<T extends z.ZodRawShape> = z.ZodObject<T>;

export type UrlFilterState<S extends z.ZodTypeAny> = {
  values: z.infer<S>;
  setFilter: <K extends keyof z.infer<S>>(key: K, value: z.infer<S>[K]) => void;
  setFilters: (patch: Partial<z.infer<S>>) => void;
  clearFilters: () => void;
  buildShareUrl: () => string;
};

/**
 * Persists filter state in URL query params so reloads and shared links
 * restore the exact filter selection. Uses router.replace to avoid
 * polluting browser history.
 */
export function useUrlFilterState<S extends z.ZodTypeAny>(
  schema: S,
  defaults: z.infer<S>
): UrlFilterState<S> {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const values = useMemo(() => {
    const raw: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      raw[key] = value;
    });
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : defaults;
  }, [schema, defaults, searchParams]);

  const writeParams = useCallback(
    (next: z.infer<S>) => {
      const params = new URLSearchParams();
      const parsed = schema.safeParse(next);
      const safe = parsed.success ? parsed.data : defaults;
      Object.entries(safe as Record<string, unknown>).forEach(([key, value]) => {
        if (value === undefined || value === null || value === "") return;
        if (value === (defaults as Record<string, unknown>)[key]) return;
        params.set(key, String(value));
      });
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, {
        scroll: false,
      });
    },
    [schema, defaults, pathname, router]
  );

  const setFilter = useCallback(
    <K extends keyof z.infer<S>>(key: K, value: z.infer<S>[K]) => {
      writeParams({ ...values, [key]: value } as z.infer<S>);
    },
    [values, writeParams]
  );

  const setFilters = useCallback(
    (patch: Partial<z.infer<S>>) => {
      writeParams({ ...values, ...patch } as z.infer<S>);
    },
    [values, writeParams]
  );

  const clearFilters = useCallback(() => {
    router.replace(pathname, { scroll: false });
  }, [pathname, router]);

  const buildShareUrl = useCallback(() => {
    const params = new URLSearchParams();
    Object.entries(values as Record<string, unknown>).forEach(([key, value]) => {
      if (value === undefined || value === null || value === "") return;
      if (value === (defaults as Record<string, unknown>)[key]) return;
      params.set(key, String(value));
    });
    const query = params.toString();
    const base =
      typeof window !== "undefined"
        ? window.location.origin
        : "";
    return query ? `${base}${pathname}?${query}` : `${base}${pathname}`;
  }, [values, defaults, pathname]);

  return { values, setFilter, setFilters, clearFilters, buildShareUrl };
}
