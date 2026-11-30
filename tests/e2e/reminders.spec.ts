import { expect, test } from "@playwright/test";
import { Client } from "pg";

import { getTestCredentials, login } from "./support/auth";

function ownerUrl(): string | null {
  if (!process.env.JXF_OWNER_USER || !process.env.POSTGRES_DB) {
    return null;
  }
  const host = process.env.SEED_DB_HOST ?? "127.0.0.1";
  const port = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
  return `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${host}:${port}/${process.env.POSTGRES_DB}`;
}

/** W5 提醒：规则页与提醒中心的页面级验收（登录态由本机种子账号提供，不落盘）。 */
test.describe("CRM 提醒页面", () => {
  test("提醒规则页展示 10 条规则与单位/只读口径", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await login(page);
    await page.goto("/crm/reminders/rules");
    await expect(page.getByRole("heading", { name: "提醒规则" })).toBeVisible();

    const headings = page.getByRole("heading", { level: 2 });
    await expect(headings).toHaveCount(10);

    function card(label: string) {
      return page
        .getByRole("heading", { name: label, exact: true })
        .locator("xpath=ancestor::section[1]");
    }

    for (const label of [
      "建档后未跟进",
      "客户长期沉默",
      "入站邮件未回复",
      "报价发出无响应",
      "合同收款到期",
      "客户保护期即将到期",
      "样品寄出无反馈",
      "群发退信率超阈值",
      "重点池候选待确认超时",
      "计划跟进到期",
    ]) {
      await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
    }

    await expect(card("建档后未跟进").getByText(/A 3 天 \/ B 7 天/)).toBeVisible();

    const campaignCard = card("群发退信率超阈值");
    await expect(campaignCard.getByText("该规则阈值固定，不支持部门覆盖。")).toBeVisible();
    await expect(campaignCard.locator('input[type="number"]')).toBeDisabled();
    await expect(campaignCard.getByText(/退信率超过（%/)).toBeVisible();

    await expect(card("客户保护期即将到期").getByText(/剩余不足（天）/)).toBeVisible();

    await page.screenshot({
      path: ".next/playwright/evidence/reminders-rules.png",
      fullPage: true,
    });
    expect(pageErrors).toEqual([]);
  });

  test("提醒中心可正常加载并显示督办入口", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    const url = ownerUrl();
    test.skip(url === null, "缺少数据库环境变量，跳过督办入口验收");

    const db = new Client({ connectionString: url!, application_name: "jxf-reminder-center-e2e" });
    await db.connect();
    const tenantRow = process.env.JXF_TENANT_ID
      ? { rows: [{ tenant_id: process.env.JXF_TENANT_ID }] }
      : await db.query(
          "select tenant_id from reminders union all select tenant_id from departments limit 1",
        );
    const tenant = tenantRow.rows[0]?.tenant_id as string | undefined;
    if (!tenant) {
      await db.end();
      test.skip(true, "缺少可用租户数据");
      return;
    }

    const marker = `督办验收-${Date.now()}`;
    const dedupe = `crm.silent:urge-e2e:${marker}`;
    try {
      await db.query(
        `insert into reminders
           (tenant_id, rule_key, target_type, target_id, summary, severity, status, dedupe_key)
         values ($1, 'crm.silent', 'customer', gen_random_uuid(), $2, 'high', 'open', $3)`,
        [tenant, marker, dedupe],
      );

      await login(page);
      await page.goto("/crm/reminders?status=open&rule=crm.silent");
      await expect(page.getByRole("heading", { name: "提醒中心" })).toBeVisible();
      await expect(page.getByText(/共\s*\d+\s*条/).first()).toBeVisible();

      const row = page.getByRole("row").filter({ hasText: marker });
      await expect(row).toBeVisible();
      await expect(row.getByRole("button", { name: "督办" })).toBeVisible();

      await page.screenshot({
        path: ".next/playwright/evidence/reminders-center.png",
        fullPage: true,
      });
      expect(pageErrors).toEqual([]);
    } finally {
      await db.query("delete from reminder_events where reminder_id in (select id from reminders where dedupe_key = $1)", [dedupe]).catch(() => undefined);
      await db.query("delete from reminders where dedupe_key = $1", [dedupe]).catch(() => undefined);
      await db.end().catch(() => undefined);
    }
  });

  test("通知渠道订阅包含 CRM 提醒事件", async ({ page }) => {
    await login(page);
    await page.goto("/settings");
    await expect(page.getByText("CRM 客户提醒").first()).toBeVisible();
    await page.screenshot({
      path: ".next/playwright/evidence/settings-notify-events.png",
      fullPage: true,
    });
  });

  test("团队看板加载并在 30 秒轮询内出现新提醒", async ({ page }) => {
    test.setTimeout(120_000);
    const url = ownerUrl();
    test.skip(url === null, "缺少数据库环境变量，跳过看板轮询验收");

    const db = new Client({ connectionString: url!, application_name: "jxf-board-e2e" });
    await db.connect();
    const tenantRow = process.env.JXF_TENANT_ID
      ? { rows: [{ tenant_id: process.env.JXF_TENANT_ID }] }
      : await db.query(
          "select tenant_id from reminders union all select tenant_id from departments limit 1",
        );
    const tenant = tenantRow.rows[0]?.tenant_id as string | undefined;
    if (!tenant) {
      await db.end();
      test.skip(true, "缺少可用租户数据");
      return;
    }

    const marker = `轮询验收-${Date.now()}`;
    const dedupe = `crm.silent:poll-e2e:${marker}`;
    try {
      await login(page);
      await page.goto("/crm/reminders/board");
      await expect(page.getByRole("heading", { name: "团队看板" })).toBeVisible();
      await expect(page.getByText("加权置顶")).toBeVisible();
      for (const label of ["未处理", "红线", "升级中", "已逾期"]) {
        await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
      }
      await page.screenshot({
        path: ".next/playwright/evidence/reminders-board.png",
        fullPage: true,
      });

      // 首屏之后再写入，验证 30 秒轮询确实会静默拉取新数据
      await db.query(
        `insert into reminders
           (tenant_id, rule_key, target_type, target_id, summary, severity, status, escalation_level, dedupe_key)
         values ($1, 'crm.silent', 'customer', gen_random_uuid(), $2, 'critical', 'open', 3, $3)`,
        [tenant, marker, dedupe],
      );
      await expect(page.getByText(marker)).toBeVisible({ timeout: 40_000 });
      await page.screenshot({
        path: ".next/playwright/evidence/reminders-board-polled.png",
        fullPage: true,
      });
    } finally {
      await db.query("delete from reminders where dedupe_key = $1", [dedupe]).catch(() => undefined);
      await db.end().catch(() => undefined);
    }
  });
});

test.describe("L3 团队看板收窄", () => {
  const identifier = process.env.E2E_L3_IDENTIFIER ?? "";
  test.skip(identifier === "", "未配置 E2E_L3_IDENTIFIER，跳过 L3 看板收窄验收");

  test("L3 直接访问看板只看到提示", async ({ page }) => {
    const { password } = getTestCredentials();
    await page.goto("/login");
    await page.getByLabel("邮箱或手机号").fill(identifier);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page).toHaveURL(/\/chat(?:\?|$)/, { timeout: 20_000 });

    await page.goto("/crm/reminders/board");
    await expect(page.getByText("团队看板仅对 L1 / L2 开放")).toBeVisible();
    await expect(page.getByText("加权置顶")).toHaveCount(0);
    await page.screenshot({
      path: ".next/playwright/evidence/reminders-board-l3.png",
      fullPage: true,
    });
  });
});
