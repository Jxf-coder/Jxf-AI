import { mkdir } from "node:fs/promises";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { login } from "./support/auth";

const SHOT_DIR = path.join(
  process.cwd(),
  "docs/acceptance/2026-12-03-自研智能体能力层验收/screenshots",
);

async function shot(page: import("@playwright/test").Page, name: string): Promise<void> {
  await mkdir(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: true });
}

test.describe("自研智能体能力层页面验收", () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test("技能中心与技能详情四个 Tab", async ({ page }) => {
    await page.goto("/skills");
    await expect(page.getByRole("heading", { name: "Skill 技能台" })).toBeVisible();
    await shot(page, "01-skills-list");

    await page.goto("/skills/customer-research");
    await expect(page.getByRole("tab", { name: "契约" })).toBeVisible();
    await shot(page, "02-skill-contract");

    await page.getByRole("tab", { name: /版本历史/ }).click();
    await expect(page.getByText("当前线上").first()).toBeVisible();
    await shot(page, "03-skill-versions");

    await page.getByRole("tab", { name: "试跑" }).click();
    await expect(page.getByText("试跑").first()).toBeVisible();
    await shot(page, "04-skill-run");
  });

  test("自动化中心流程应用与定时任务双 Tab", async ({ page }) => {
    await page.goto("/pipelines");
    await expect(page.getByRole("heading", { name: "自动化产线" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "产线", exact: true })).toBeVisible();
    await shot(page, "05-pipelines-apps");

    const openLink = page.getByRole("link", { name: "打开", exact: true }).first();
    if (await openLink.isVisible()) {
      await openLink.click();
      await expect(page.getByRole("heading", { name: "步骤", exact: true })).toBeVisible();
      await shot(page, "05a-pipeline-detail");
      await page.goBack();
    }

    await page.getByRole("button", { name: /定时任务/ }).click();
    await expect(page.getByText("定时任务").first()).toBeVisible();
    await shot(page, "06-automation-tasks");
  });

  test("AI 员工目录、团队视图与待交接", async ({ page }) => {
    await page.goto("/ai-employees");
    await expect(page.getByRole("heading", { name: "AI 员工" })).toBeVisible();
    await shot(page, "07-ai-employees");

    await page.getByRole("tab", { name: "团队视图" }).click();
    await expect(page.getByText("团队视图").first()).toBeVisible();
    await shot(page, "07a-team-view");

    await page.getByRole("tab", { name: /待交接/ }).click();
    await expect(page.getByText("待交接").first()).toBeVisible();
    await shot(page, "07b-handoff-inbox");
  });

  test("审批中心可打开（含交接待审批入口）", async ({ page }) => {
    await page.goto("/me/approvals");
    await expect(page.getByRole("heading", { name: "审批中心" })).toBeVisible();
    await shot(page, "10-approvals");
  });

  test("MCP 工具目录与工具审批抽屉", async ({ page }) => {
    await page.goto("/settings/mcp");
    await expect(page.getByRole("heading", { name: "MCP 连接器" })).toBeVisible();

    await page.getByRole("button", { name: /工具目录/ }).click();
    await expect(page.getByText("工具目录").first()).toBeVisible();
    await shot(page, "08-mcp-tool-catalog");

    await page.getByRole("button", { name: /接出/ }).first().click();
    await page.getByRole("button", { name: /工具审批/ }).click();
    await expect(page.getByText("出站 · 破坏性工具")).toBeVisible();
    await shot(page, "09-mcp-approvals");
  });
});
