import { expect, test } from "@playwright/test";

import { login } from "./support/auth";

test.describe("确认交互", () => {
  test("组织成员移出使用页内 ConfirmDialog，而不是原生 dialog", async ({ page }) => {
    const nativeDialogs: string[] = [];
    page.on("dialog", (dialog) => {
      nativeDialogs.push(dialog.message());
      void dialog.dismiss();
    });

    await login(page);
    await page.goto("/admin/organization?tab=members");
    await expect(page.getByRole("heading", { level: 1, name: "组织架构" })).toBeVisible();

    const removeButton = page.getByRole("button", { name: "移出", exact: true }).first();
    await expect(removeButton).toBeVisible();
    await removeButton.click();

    const dialog = page.getByRole("dialog", { name: "确认移出员工？" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("将无法再登录 Jxf-AI 工作台");
    await expect(dialog.getByRole("button", { name: "确认移出", exact: true })).toBeVisible();

    // Esc 关闭只触发取消，不执行移出
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // 再次打开后点击「取消」，同样只关闭弹窗
    // backdrop 也带 aria-label="取消"，用可见文字过滤真正的取消按钮
    await removeButton.click();
    await expect(dialog).toBeVisible();
    await dialog
      .getByRole("button", { name: "取消", exact: true })
      .filter({ hasText: "取消" })
      .click();
    await expect(dialog).toBeHidden();

    // 全流程未出现 window.confirm 等原生阻塞弹窗
    expect(nativeDialogs).toEqual([]);
  });
});
