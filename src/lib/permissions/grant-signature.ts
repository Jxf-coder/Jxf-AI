/**
 * 授权快照签名：把「权限点 + 作用域 + 效果」拼成稳定字符串。
 *
 * 客户端用它记录打开页面时的基线，服务端在写入前用同一函数计算当前值；
 * 两者不一致说明期间有人改过，按冲突处理而不是静默覆盖。
 */
export interface GrantSignatureEntry {
  permissionKey: string;
  scope: string;
  effect: string;
}

export function grantSignature(entries: readonly GrantSignatureEntry[]): string {
  return entries
    .map((entry) => `${entry.permissionKey}:${entry.scope}:${entry.effect}`)
    .sort()
    .join(",");
}
