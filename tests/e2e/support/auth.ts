import { expect, type Page } from "@playwright/test";

import { loadLocalEnv } from "./env";

export interface TestCredentials {
  email: string;
  password: string;
}

/**
 * 测试账号来自本机既有种子配置（SEED_PASSWORD）或外部注入的 E2E_EMAIL / E2E_PASSWORD。
 * 密码只在本进程内使用，禁止写入仓库、日志或报告。
 */
export function getTestCredentials(): TestCredentials {
  loadLocalEnv();
  const email = process.env.E2E_EMAIL ?? "admin@jxf.local";
  const password = process.env.E2E_PASSWORD ?? process.env.SEED_PASSWORD ?? "";
  if (!password) {
    throw new Error(
      "缺少测试密码：请在本机 .env 提供 SEED_PASSWORD，或注入 E2E_EMAIL / E2E_PASSWORD",
    );
  }
  return { email, password };
}

/** 走真实登录表单（Credentials Provider），不落盘 storageState。 */
export async function login(page: Page): Promise<void> {
  const { email, password } = getTestCredentials();

  await page.goto("/login");
  await page.getByLabel("邮箱或手机号").fill(email);
  await page.getByLabel("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();

  await expect(page).toHaveURL(/\/chat(?:\?|$)/, { timeout: 20_000 });
}
