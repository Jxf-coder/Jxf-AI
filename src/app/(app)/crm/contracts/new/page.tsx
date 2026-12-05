import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ContractEditorPage } from "../ContractEditorPage";

export const dynamic = "force-dynamic";

/** 新建合同：整页编辑器，保存成功后返回合同列表 */
export default async function NewContractPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法新建合同。</div>
      </section>
    );
  }

  const grants = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    return permissions.grants;
  });

  if (!grants.has("trade:contract_write")) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「维护合同」权限，无法新建合同。</div>
      </section>
    );
  }

  return (
    <ContractEditorPage
      canApprove={grants.has("trade:contract_approve")}
      currentUserLevel={context.accessLevel}
      currentUserId={context.userId}
    />
  );
}
