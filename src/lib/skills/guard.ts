/**
 * 技能契约落库前的统一校验。
 *
 * - 保存 / 发布 / 导入都必须先过 `validateContract`，问题按路径返回；
 * - 工具声明只在 L1 校验「目录中可解析」：`mcp_servers` 的 RLS 仅放行 L1，
 *   L2/L3 调用目录会误判为不存在，因此按等级跳过工具解析。
 */
import type { UserContext } from "@/lib/db/user-context";
import { listToolCatalog } from "@/lib/mcp/catalog";
import { validateContract, type SkillContract } from "@/lib/skills/contract";
import { SkillInputError } from "@/lib/skills/shared";

export async function assertSkillContract(
  context: UserContext,
  contract: SkillContract,
  options: { checkTools?: boolean } = {},
): Promise<void> {
  const issues = validateContract(contract);
  if (issues.length > 0) {
    throw new SkillInputError(
      `技能契约不合法：${issues
        .slice(0, 3)
        .map((issue) => `${issue.path} ${issue.message}`)
        .join("；")}`,
    );
  }

  const checkTools = options.checkTools ?? true;
  if (!checkTools || contract.tools.required.length === 0 || context.accessLevel !== "L1") {
    return;
  }

  const catalog = await listToolCatalog(context);
  const known = new Set(catalog.map((tool) => tool.id));
  const missing = contract.tools.required.filter((ref) => !known.has(ref));
  if (missing.length > 0) {
    throw new SkillInputError(`工具声明无法在目录中解析：${missing.join("、")}`);
  }
}
