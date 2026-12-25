import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { ContractEditorPage } from "../../ContractEditorPage";

export const dynamic = "force-dynamic";

/** 编辑合同：与新建合同同一整页编辑器，保存成功后返回合同列表 */
export default async function EditContractPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法编辑合同。</div>
      </section>
    );
  }

  const grants = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    return permissions.grants;
  });

  if (!grants.has("trade:contract_write") && !grants.has("trade:contract_approve")) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有「维护合同」或「合同审批」权限，无法查看合同。</div>
      </section>
    );
  }

  return (
    <ContractEditorPage
      contractId={id}
      canApprove={grants.has("trade:contract_approve")}
      currentUserLevel={context.accessLevel}
      currentUserId={session.userId}
    />
  );
}
