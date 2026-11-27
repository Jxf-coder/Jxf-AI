import { headers } from "next/headers";

import { pageSubtitle, pageTitle, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import type { MailComposeLibrary } from "@/lib/mail/types";
import { resolveContextPermissions } from "@/lib/permissions/server";

import { BulkMailClient } from "./BulkMailClient";
import { EmptyState } from "@/components/knowledge/EmptyState";

export const dynamic = "force-dynamic";

interface AccountRow {
  id: string;
  email: string;
  display_name: string | null;
  can_send: boolean;
}

/**
 * 邮件群发页：校验 mail:campaign 后提供可发信邮箱与写作素材。
 * 提交即落群发任务，由后台 runner 按间隔逐封发送；本页不直接发信。
 */
export default async function CrmMailBulkPage() {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有有效任用，无法使用邮件群发。</EmptyState>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    // 群发是独立的高风险权限，mail:send 只覆盖单封发信
    if (!permissions.grants.has("mail:campaign")) {
      return null;
    }

    // 同一事务连接上严格顺序 await
    const accounts = await client.query<AccountRow>(
      `select a.id, a.email, a.display_name,
              (
                a.status = 'active'
                and (
                  a.owner_user_id = app.current_user_id()
                  or app.current_access_level() = 'L1'
                  or (app.current_access_level() = 'L2' and app.can_write(a.department_id))
                  or app.has_resource_capability('mail_account', a.id, 'send')
                )
              ) as can_send
         from mail_accounts a
        where a.tenant_id = $1
        order by a.created_at`,
      [context.tenantId],
    );

    const library: MailComposeLibrary = await loadMailComposeLibrary(client, context);
    return { accounts: accounts.rows, library };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <EmptyState>当前账号没有群发权限，请联系上级管理员授予「群发与效果跟踪」权限。</EmptyState>
      </section>
    );
  }

  const sendAccounts = data.accounts
    .filter((row) => row.can_send)
    .map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.display_name?.trim() || "",
    }));

  // 群发只允许「无图片」或「有公网图片地址」的签名：内嵌 cid 图片会被客户端列成附件
  const bulkLibrary: MailComposeLibrary = {
    ...data.library,
    signatures: data.library.signatures.filter(
      (signature) => !signature.imageUrl || Boolean(signature.hostedImageUrl),
    ),
  };

  return (
    <section className={pageWrap}>
      <div>
        <h1 className={pageTitle}>邮件群发</h1>
        <p className={pageSubtitle}>
          提交后由后台按间隔逐封发送，可设置定时开始时间，关闭页面不影响进度；
          附件随任务上传一次并在批次内复用，发送权限、退信抑制、留档与客户归档沿用邮件中心。
        </p>
      </div>

      <BulkMailClient accounts={sendAccounts} library={bulkLibrary} />
    </section>
  );
}
