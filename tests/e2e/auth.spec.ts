import { expect, test } from "@playwright/test";

import { login } from "./support/auth";

test.describe("登录", () => {
  test("本机测试账号可登录并进入工作台", async ({ page }) => {
    await login(page);

    // 登录后进入应用壳：侧边栏渲染，且没有显示凭证错误
    await expect(page.getByRole("link", { name: "外贸CRM" })).toBeVisible();
    await expect(page.getByText("账号或密码错误，或该账号没有有效任用")).toHaveCount(0);
  });
});
