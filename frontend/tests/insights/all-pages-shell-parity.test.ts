import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const INSIGHTS_DIR = join(__dirname, "..", "..", "src", "app", "insights");

function collectPageFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      results.push(...collectPageFiles(fullPath));
    } else if (entry === "page.tsx") {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Insights pages shell parity", () => {
  const pageFiles = collectPageFiles(INSIGHTS_DIR);

  it("discovers Insights page routes", () => {
    expect(pageFiles.length).toBeGreaterThan(0);
  });

  it("every Insights page imports and renders InsightPageShell", () => {
    const violations: string[] = [];

    for (const file of pageFiles) {
      const source = readFileSync(file, "utf8");
      const rel = relative(INSIGHTS_DIR, file);

      const importsShell =
        /import\s+[^;]*\bInsightPageShell\b[^;]*from\s+["'][^"']*InsightPageShell["']/.test(
          source,
        ) ||
        /import\s*\{[^}]*\bInsightPageShell\b[^}]*\}\s*from\s+["'][^"']+["']/.test(
          source,
        );

      const rendersShell = /<InsightPageShell\b/.test(source);

      if (!importsShell || !rendersShell) {
        violations.push(
          `${rel}: ${!importsShell ? "missing InsightPageShell import" : "missing <InsightPageShell> render"}`,
        );
      }
    }

    expect(violations).toEqual([]);
  });
});
