import { expect, test } from "@playwright/test";

import { getTestCredentials, login } from "./support/auth";

/**
 * P4-1 权限页 UI 验收（以只读交互为主）。
 *
 * 覆盖：
 * - L1：五个页签可达，关键区域渲染，切换等级 / 成员不产生落库写入（保存按钮保持禁用）；
 * - L3：页签按权限收窄，直接访问无权限页签回落到「我的权限」，不渲染管理面板。
 *
 * 未覆盖（如实说明）：
 * - 服务端拒绝：由 `npm run verify:guards` 与各写入口的 requireContextPermission 覆盖；
 * - 旧快照撤权：由 `npm run test:permission-revoke` 在数据库层覆盖；
 * - 失败重试：需要故障注入，当前未搭桩，不在此处伪造。
 */

test.describe("L1 权限页五个页签", () => {
  test("页签可达、关键区域渲染、交互不落库", async ({ page }) => {
    await login(page);
    await page.goto("/admin/permissions");

    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(5);
    await expect(page.getByRole("heading", { name: "我的有效权限" })).toBeVisible();

    // 角色管理：切换等级只改变视图，不产生未保存改动
    await page.getByRole("tab", { name: "角色管理" }).click();
    await expect(page.getByRole("button", { name: "L2 管理者" })).toBeVisible();
    await expect(page.locator(".perm-row").first()).toBeVisible();
    await page.getByRole("button", { name: "L3 成员" }).click();
    await expect(page.locator(".perm-savebar-text")).toContainText("角色模板 L3");
    await expect(page.locator(".perm-savebar-text strong")).toHaveText("暂无未保存更改");
    await expect(page.getByRole("button", { name: "保存更改" })).toBeDisabled();

    // 成员授权：选中非 L1 成员后展示部门权限摘要，保存按钮保持禁用
    await page.getByRole("tab", { name: "成员授权" }).click();
    const memberButtons = page.locator(".perm-member");
    await expect(memberButtons.first()).toBeVisible();
    const editableMember = memberButtons.filter({ hasNotText: "老板" }).first();
    await editableMember.click();
    await expect(page.locator(".perm-panel-title")).toBeVisible();
    await expect(page.getByText("部门权限摘要").first()).toBeVisible();
    await expect(page.locator(".perm-savebar-text strong")).toHaveText("暂无未保存更改");
    await expect(page.getByRole("button", { name: "保存更改" })).toBeDisabled();

    // 数据范围例外
    await page.getByRole("tab", { name: "数据范围例外" }).click();
    await expect(page.getByRole("heading", { name: "数据范围例外" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "资源共享" })).toBeVisible();

    // 审计日志
    await page.getByRole("tab", { name: "审计日志" }).click();
    await expect(page.getByText(/当前可见范围/)).toBeVisible();
    await expect(page.locator(".audit-toolbar")).toBeVisible();
  });
});

test.describe("无管理权限的成员", () => {
  const identifier = process.env.E2E_L3_IDENTIFIER ?? "";
  test.skip(identifier === "", "未配置 E2E_L3_IDENTIFIER，跳过 L3 权限页收窄验收");

  test("只看到「我的权限」，无权限页签回落到我的权限", async ({ page }) => {
    const { password } = getTestCredentials();
    await page.goto("/login");
    await page.getByLabel("邮箱或手机号").fill(identifier);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await expect(page).toHaveURL(/\/chat(?:\?|$)/, { timeout: 20_000 });

    await page.goto("/admin/permissions");
    const tabs = page.getByRole("tab");
    await expect(tabs).toHaveCount(1);
    await expect(page.getByRole("tab", { name: "我的权限" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "我的有效权限" })).toBeVisible();

    // 直接访问管理页签：服务端只渲染「我的权限」，不出现角色面板与保存条
    await page.goto("/admin/permissions?tab=roles");
    await expect(page.getByRole("heading", { name: "我的有效权限" })).toBeVisible();
    await expect(page.getByRole("button", { name: "L2 管理者" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "保存更改" })).toHaveCount(0);
  });
});
