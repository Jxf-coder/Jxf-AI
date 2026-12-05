"use client";

import { ContractEditorDrawer } from "./ContractEditorDrawer";

/**
 * 出口合同整页编辑器：新建路由使用页面形态，编辑与审批查看仍走原抽屉。
 * 权限由服务端页面解析后传入，真正的写入校验仍在 Server Action 与库内完成。
 */
export function ContractEditorPage({
  contractId = null,
  canApprove = false,
  currentUserLevel = "",
  currentUserId = "",
}: {
  contractId?: string | null;
  canApprove?: boolean;
  currentUserLevel?: string;
  currentUserId?: string;
}) {
  return (
    <section className="w-full">
      <ContractEditorDrawer
        open
        page
        contractId={contractId}
        canApprove={canApprove}
        currentUserLevel={currentUserLevel}
        currentUserId={currentUserId}
      />
    </section>
  );
}
