import { expect, test } from "@playwright/test";

import { login } from "./support/auth";

test.describe("CRM 客户列表", () => {
  test("登录后可加载「我的客户」列表（含空态）", async ({ page }) => {
    await login(page);
    await page.goto("/crm/accounts");

    // L1 根用户看到的标题是「全部客户」，普通成员是「我的客户」
    await expect(
      page.getByRole("heading", { level: 1, name: /全部客户|我的客户/ }),
    ).toBeVisible();
    // 查询控件与分页摘要属于列表页骨架，空数据时同样渲染
    await expect(page.getByPlaceholder("公司或联系人名称")).toBeVisible();
    await expect(page.getByText(/共 \d+ 条/)).toBeVisible();
    await expect(page.getByText("当前账号没有有效任用，无法查看客户。")).toHaveCount(0);
  });
});
