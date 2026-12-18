// Emits the feature-checks matrix as a `matrix=<json array>` GitHub output.
// Pull requests run only suites whose files changed; any other event (or a change to
// this workflow/script) runs every suite under frontend/tests/features/.
import { appendFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const suites = readdirSync("frontend/tests/features", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
let selected = suites;

if (process.env.EVENT_NAME === "pull_request" && process.env.BASE_SHA && process.env.HEAD_SHA) {
  const changed = execFileSync("git", ["diff", "--name-only", process.env.BASE_SHA, process.env.HEAD_SHA], { encoding: "utf8" }).split("\n").filter(Boolean);
  const runAll = changed.some((f) => f === ".github/workflows/feature-checks.yml" || f === ".github/scripts/discover-feature-suites.mjs");
  if (!runAll) {
    selected = suites.filter((suite) =>
      changed.some((f) =>
        f.startsWith(`frontend/tests/features/${suite}/`) ||
        f.startsWith(`frontend/src/server/research/${suite}/`) ||
        f.startsWith(`frontend/src/components/research/${suite}/`) ||
        f.startsWith(`frontend/src/app/api/insights/${suite}/`) ||
        f.startsWith(`frontend/src/app/insights/${suite}/`) ||
        f === `frontend/e2e/specs/${suite}.spec.ts` ||
        f.startsWith(`docs/features/${suite}`),
      ),
    );
  }
}

const matrix = JSON.stringify(selected);
console.log(`feature suites: ${matrix}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\n`);
