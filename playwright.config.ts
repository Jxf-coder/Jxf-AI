import { defineConfig, devices } from "@playwright/test";
import { loadEnvFile } from "node:process";

// 仅加载本机既有 .env（已在 .gitignore 中忽略），供测试读取本地种子账号；
// 不打印任何值。CI 或临时环境可通过外部环境变量注入，不依赖该文件。
try {
  loadEnvFile(".env");
} catch {
  // 没有 .env 时依赖外部注入 E2E_EMAIL / E2E_PASSWORD
}

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";

// 可选：改用本机已安装的 Chrome / Edge（受限环境下无法下载 Playwright 自带 Chromium 时）
const browserChannel =
  process.env.E2E_BROWSER_CHANNEL === "chrome" || process.env.E2E_BROWSER_CHANNEL === "msedge"
    ? process.env.E2E_BROWSER_CHANNEL
    : undefined;

export default defineConfig({
  testDir: "./tests/e2e",
  // 产物写入已被忽略的 .next 目录：认证状态不落盘，失败截图/报告也不进入 Git
  outputDir: ".next/playwright/test-results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: process.env.CI ? 1 : 2,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ["list"],
    ["html", { outputFolder: ".next/playwright/report", open: "never" }],
  ],
  use: {
    baseURL,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    // 认证态只保留在内存中：不写 storageState，避免账号态被误提交
    trace: "off",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(browserChannel ? { channel: browserChannel } : {}),
      },
    },
  ],
  // 优先复用已在运行的本地开发栈（docker compose web-dev / npm run dev）；
  // 未运行时用项目现有启动脚本拉起 Next dev。
  webServer: {
    command: "npm run dev",
    url: `${baseURL}/login`,
    reuseExistingServer: true,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
