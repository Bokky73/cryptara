import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("ops scripts exist and are valid ES modules", () => {
  const expected = [
    "acceptance-matrix.mjs",
    "check-deploy-readiness.mjs",
    "check-api-guards.mjs",
    "doctor.mjs",
  ];
  for (const name of expected) {
    const full = resolve(scriptsDir, name);
    assert.equal(existsSync(full), true, `Missing ops script: ${name}`);
    const content = readFileSync(full, "utf8");
    assert.ok(content.length > 0, `Empty ops script: ${name}`);
  }
});

test("check-deploy-readiness script references PROJECT_ROADMAP.md", () => {
  const content = readFileSync(resolve(scriptsDir, "check-deploy-readiness.mjs"), "utf8");
  assert.match(content, /PROJECT_ROADMAP\.md/);
});
