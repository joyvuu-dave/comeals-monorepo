import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(__dirname, "../..");

// Agent worktrees sit at .claude/worktrees/<name> inside the main checkout.
// ESLint does not read .gitignore, so eslint.config.js must ignore .claude/**
// or linting the main checkout reads every worktree and fails (#318).
describe("eslint.config.js", () => {
  it("ignores paths under .claude/worktrees/ and still checks real files", async () => {
    const eslint = new ESLint({ cwd: repoRoot });

    expect(
      await eslint.isPathIgnored(
        path.join(
          repoRoot,
          ".claude/worktrees/probe/app/frontend/src/routes.js",
        ),
      ),
    ).toBe(true);
    expect(
      await eslint.isPathIgnored(
        path.join(
          repoRoot,
          ".claude/worktrees/probe/app/frontend/src/helpers/calendar_window.ts",
        ),
      ),
    ).toBe(true);
    expect(
      await eslint.isPathIgnored(
        path.join(
          repoRoot,
          ".claude/worktrees/probe/app/assets/javascripts/active_admin.js",
        ),
      ),
    ).toBe(true);
    expect(
      await eslint.isPathIgnored(
        path.join(repoRoot, "app/frontend/src/routes.js"),
      ),
    ).toBe(false);
    expect(
      await eslint.isPathIgnored(
        path.join(repoRoot, "app/frontend/src/helpers/calendar_window.ts"),
      ),
    ).toBe(false);
  });
});
