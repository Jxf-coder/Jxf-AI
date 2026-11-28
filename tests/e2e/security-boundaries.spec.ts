import { expect, test } from "@playwright/test";

import { login } from "./support/auth";

/**
 * 服务端边界与输入校验回归：
 * - 未登录：受保护页面必须跳登录页，API 必须 401；
 * - 已登录：非法 id / 非法日期不应把内部错误暴露成 500 或误判为 403。
 * 全部为只读请求，不创建、不修改业务数据。
 */
test.describe("未登录边界", () => {
  test("受保护页面重定向到登录页", async ({ page }) => {
    await page.goto("/crm/accounts");
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel("邮箱或手机号")).toBeVisible();
  });

  test("合同导出接口未登录返回 401", async ({ request }) => {
    const response = await request.get("/api/crm/contracts/export?mode=contracts");
    expect(response.status()).toBe(401);
    const body = (await response.json()) as { ok?: boolean };
    expect(body.ok).toBe(false);
  });
});

test.describe("已登录输入边界", () => {
  test("非法附件 id 统一 404，而不是 500", async ({ page }) => {
    await login(page);
    const response = await page.request.get("/api/crm/documents/not-a-uuid");
    expect(response.status()).toBe(404);
  });

  test("非法日期的报价导出按无日期条件处理，不返回 403", async ({ page }) => {
    await login(page);
    const response = await page.request.get(
      "/api/crm/quotes/export?mode=quotes&dateFrom=not-a-date",
    );
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"] ?? "").toContain("text/csv");
  });
});

test.describe("客户档案敏感页签", () => {
  test("银行 / 中信保 / 修改历史页签可打开且无整页横向溢出", async ({ page }) => {
    await login(page);
    await page.goto("/crm/accounts");
    // 列表先完成列配置读取再渲染表格，等分页摘要出现后再找客户行
    await expect(page.getByText(/共 \d+ 条/)).toBeVisible();

    const firstAccount = page.locator('a[href^="/crm/archives/"]').first();
    // 表格在读取列配置后才挂载，先等表格出现再判断是否有客户数据
    await page
      .locator("table")
      .first()
      .waitFor({ state: "visible", timeout: 15_000 })
      .catch(() => undefined);
    if ((await firstAccount.count()) === 0) {
      test.skip(true, "本机种子没有客户数据，跳过档案页签验收");
    }

    const href = await firstAccount.getAttribute("href");
    expect(href).toBeTruthy();
    const base = href as string;

    for (const tab of ["banks", "insurance", "history"]) {
      await page.goto(`${base}?tab=${tab}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${tab} 页签不应出现整页横向滚动`).toBeLessThanOrEqual(1);
    }

    // L1 拥有 trade:credit_read 与 audit:read：权限门禁不应误挡管理员
    await page.goto(`${base}?tab=insurance`);
    await expect(page.getByText("当前账号没有查看信用额度的权限")).toHaveCount(0);
    await page.goto(`${base}?tab=history`);
    await expect(page.getByText("当前账号没有审计查看权限")).toHaveCount(0);
  });
});
