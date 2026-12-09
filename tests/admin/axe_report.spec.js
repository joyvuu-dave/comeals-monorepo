// Measure every admin page with axe using the same tags and rules as
// expectAccessible, and write every result to a JSON report file.
// Runs only when ADMIN_AXE_REPORT=1 is set so normal Playwright runs
// take no longer. Expects nothing, so it cannot fail on a finding.
const fs = require("node:fs");
const path = require("node:path");
const AxeBuilder = require("@axe-core/playwright").default;
const { test } = require("../helpers/test");
const { AXE_TAGS, AXE_EXTRA_RULES } = require("../helpers/accessibility");
const { login } = require("./login");
const { SIGNED_OUT_PAGES, SIGNED_IN_PAGES } = require("./pages");

const REPORT_FILE =
  process.env.ADMIN_AXE_REPORT_FILE ||
  path.join(__dirname, "..", "..", "tmp", "admin-axe-report.json");

test.describe("Admin axe report", () => {
  test.skip(
    process.env.ADMIN_AXE_REPORT !== "1",
    "Set ADMIN_AXE_REPORT=1 to measure admin pages with axe",
  );

  test("measures all admin pages with axe", async ({ page }) => {
    test.setTimeout(5 * 60 * 1000);
    const pages = [];

    async function measure(name, targetPath) {
      await page.goto(targetPath);
      await page.waitForLoadState("networkidle");
      const actualPath =
        new URL(page.url()).pathname + new URL(page.url()).search;
      const results = await new AxeBuilder({ page })
        .options({ rules: AXE_EXTRA_RULES })
        .withTags(AXE_TAGS)
        .analyze();
      pages.push({
        name,
        path: targetPath,
        actualPath,
        violations: results.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.map((n) => ({
            target: n.target,
            html: n.html,
            failureSummary: n.failureSummary,
          })),
        })),
        incomplete: results.incomplete.map((i) => ({
          id: i.id,
          impact: i.impact,
          help: i.help,
          nodes: i.nodes.map((n) => ({
            target: n.target,
            html: n.html,
          })),
        })),
      });
    }

    for (const [name, targetPath] of SIGNED_OUT_PAGES) {
      await measure(name, targetPath);
    }

    await login(page);

    for (const [name, targetPath] of SIGNED_IN_PAGES) {
      await measure(name, targetPath);
    }

    fs.mkdirSync(path.dirname(REPORT_FILE), { recursive: true });
    fs.writeFileSync(
      REPORT_FILE,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          tags: AXE_TAGS,
          extraRules: AXE_EXTRA_RULES,
          pageCount: pages.length,
          pages,
        },
        null,
        2,
      ),
    );
  });
});
