"use client";

import { QuoteEditorDrawer } from "./QuoteEditorDrawer";

/**
 * 报价单整页编辑器：新建与编辑路由共用同一套表单。
 * 权限、当前用户姓名与等级由服务端页面解析后传入，审批入口只做展示层收敛，
 * 真正的身份与等级校验仍由 Server Action / 库内函数完成。
 */
export function QuoteEditorPage({
  quoteId,
  canPrice,
  canFx,
  currentUserName,
  currentUserLevel,
  currentUserId,
}: {
  quoteId: string | null;
  canPrice: boolean;
  canFx: boolean;
  currentUserName: string;
  currentUserLevel: string;
  currentUserId: string;
}) {
  return (
    <section className="w-full">
      <QuoteEditorDrawer
        open
        quoteId={quoteId}
        canPrice={canPrice}
        canFx={canFx}
        currentUserName={currentUserName}
        currentUserLevel={currentUserLevel}
        currentUserId={currentUserId}
      />
    </section>
  );
}
