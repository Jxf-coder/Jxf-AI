"use server";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { toPermissionMessage } from "@/lib/permissions/guard";

export type ExtractInquiryResult =
  | { ok: true; text: string; count: number }
  | { ok: false; message: string };

/** 取最近若干封归档邮件，避免把整段往来都塞进文本框 */
const MAIL_LIMIT = 8;
/** 单封正文截断长度与总长度上限 */
const BODY_CHARS = 600;
const TOTAL_CHARS = 3000;

/** 去掉引用行与多余空白，压缩成适合填进询盘内容的一段文字 */
function flattenBody(raw: string | null): string {
  if (!raw) {
    return "";
  }
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith(">"))
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatDay(value: Date | null): string {
  if (!value) {
    return "";
  }
  return value.toISOString().slice(0, 10);
}

/**
 * 从该客户已归档的往来邮件里提取询盘要点。
 *
 * 只做确定性的摘要拼接（发件方向 + 日期 + 主题 + 正文前若干字），不调用大模型：
 * 既避免在数据库连接期间等待模型，也保证结果可复现、可人工继续修改。
 * 邮件可见性由 mail_messages 的 RLS 决定，客户归属由 crm_accounts 的 RLS 决定。
 */
export async function extractInquiryFromMails(input: {
  accountId: string;
}): Promise<ExtractInquiryResult> {
  try {
    const accountId = typeof input.accountId === "string" ? input.accountId.trim() : "";
    if (!accountId) {
      throw new Error("缺少客户标识");
    }

    const session = await requireSession();
    const context = await resolveUserContext(session.userId);

    const text = await withUserContext(context, async (client) => {
      const account = await client.query<{ department_id: string }>(
        "select department_id from crm_accounts where id = $1 and archived_at is null",
        [accountId],
      );
      if (!account.rows[0]) {
        throw new Error("客户不存在或你无权查看");
      }

      const mails = await client.query<{
        direction: string;
        subject: string | null;
        body_text: string | null;
        sent_at: Date | null;
        received_at: Date | null;
      }>(
        `select direction, subject, body_text, sent_at, received_at
           from mail_messages
          where tenant_id = $1
            and crm_account_id = $2
            and folder <> 'trash'
          order by coalesce(sent_at, received_at, created_at) desc
          limit $3`,
        [context.tenantId, accountId, MAIL_LIMIT],
      );
      if (mails.rows.length === 0) {
        throw new Error("该客户暂无已归档邮件，无法提取");
      }

      const blocks: string[] = [];
      for (const mail of mails.rows) {
        const subject = (mail.subject ?? "").trim();
        const body = flattenBody(mail.body_text).slice(0, BODY_CHARS);
        if (!subject && !body) {
          continue;
        }
        const meta = [
          formatDay(mail.received_at ?? mail.sent_at),
          mail.direction === "in" ? "客户来信" : "我方去信",
        ]
          .filter((item) => item.length > 0)
          .join(" · ");
        blocks.push(`【${meta}】${subject}${body ? `\n${body}` : ""}`);
      }

      if (blocks.length === 0) {
        throw new Error("归档邮件没有可提取的正文内容");
      }
      return blocks.join("\n\n").slice(0, TOTAL_CHARS);
    });

    const count = Math.min(MAIL_LIMIT, text.split("\n\n").length);
    return { ok: true, text, count };
  } catch (error) {
    return { ok: false, message: toPermissionMessage(error) };
  }
}
