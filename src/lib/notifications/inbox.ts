/**
 * 站内通知落库：审批结果等消息写入 user_notifications，
 * 供顶栏铃铛未读计数与「我的通知」页展示。
 *
 * - 业务角色没有 insert 权限，写入统一走 app.user_notification_create（SECURITY DEFINER）；
 * - 与邮件 / 飞书 / 企微相互独立：这里失败只写日志，不影响审批主链路与外部投递。
 */

import { getPool } from "@/lib/db/pool";

export type InboxNoticeKind = "approval_decided";

export interface InboxNoticeInput {
  tenantId: string;
  /** 收件人用户 ID */
  userId: string;
  kind: InboxNoticeKind;
  title: string;
  body: string;
  path: string | null;
}

export async function createInboxNotice(input: InboxNoticeInput): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query(
      "select app.user_notification_create($1, $2, $3, $4, $5, $6)",
      [input.tenantId, input.userId, input.kind, input.title, input.body, input.path],
    );
  } finally {
    client.release();
  }
}
