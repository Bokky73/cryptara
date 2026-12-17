import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { z } from "zod";

const replaceMock = vi.fn();
let currentSearch = "";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock }),
  usePathname: () => "/alerts",
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

import { useUrlFilterState } from "../../src/hooks/useUrlFilterState";

const schema = z.object({
  chain: z.string().default(""),
  severity: z.enum(["low", "medium", "high", "critical"]).default("high"),
  status: z.enum(["open", "acknowledged", "resolved"]).default("open"),
  search: z.string().default(""),
});

describe("useUrlFilterState", () => {
  beforeEach(() => {
    replaceMock.mockReset();
    currentSearch = "";
  });

  it("returns safe fallback defaults when no query params are present", () => {
    const { result } = renderHook(() => useUrlFilterState(schema));
    expect(result.current.filters).toEqual({
      chain: "",
      severity: "high",
      status: "open",
      search: "",
    });
  });

  it("restores filter state from URL query params", () => {
    currentSearch = "chain=stellar&severity=critical&status=acknowledged&search=timeout";
    const { result } = renderHook(() => useUrlFilterState(schema));
    expect(result.current.filters).toEqual({
      chain: "stellar",
      severity: "critical",
      status: "acknowledged",
      search: "timeout",
    });
  });

  it("sanitizes malformed query params while keeping valid ones", () => {
    currentSearch = "chain=stellar&severity=not-a-severity&status=resolved";
    const { result } = renderHook(() => useUrlFilterState(schema));
    expect(result.current.filters).toEqual({
      chain: "stellar",
      severity: "high",
      status: "resolved",
      search: "",
    });
  });

  it("serializes filter updates into the URL via router.replace", () => {
    const { result } = renderHook(() => useUrlFilterState(schema));
    act(() => {
      result.current.setFilter("severity", "critical");
    });
    expect(replaceMock).toHaveBeenCalledWith(
      "/alerts?severity=critical&status=open",
      { scroll: false }
    );
  });

  it("clears filters back to defaults", () => {
    currentSearch = "chain=stellar&severity=critical";
    const { result } = renderHook(() => useUrlFilterState(schema));
    act(() => {
      result.current.clearFilters();
    });
    expect(replaceMock).toHaveBeenCalledWith("/alerts?severity=high&status=open", {
      scroll: false,
    });
  });

  it("builds a shareable filtered URL", () => {
    currentSearch = "chain=stellar&severity=critical";
    const { result } = renderHook(() => useUrlFilterState(schema));
    expect(result.current.buildFilteredUrl()).toContain(
      "/alerts?chain=stellar&severity=critical&status=open"
    );
  });
});
