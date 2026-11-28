import { loadEnvFile } from "node:process";

let loaded = false;

/** 加载本机 .env（已被 Git 忽略）；只交给进程使用，不输出内容。 */
export function loadLocalEnv(): void {
  if (loaded) {
    return;
  }
  loaded = true;
  try {
    loadEnvFile(".env");
  } catch {
    // 没有 .env 时依赖外部注入
  }
}
