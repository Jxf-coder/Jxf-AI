/**
 * 写邮件所需的模板 / 常用语 / 签名。
 *
 * 邮件中心与客户档案详情共用同一份加载逻辑：复用调用方事务连接，
 * 并保持顺序 await（同一个 pg 连接不能并发查询）。
 */

import type { PoolClient } from "pg";

import type { UserContext } from "@/lib/db/user-context";

import type { MailComposeLibrary } from "./types";
import { normalizeSignatureImageUrl } from "./signature";

export async function loadMailComposeLibrary(
  client: PoolClient,
  context: UserContext,
): Promise<MailComposeLibrary> {
  const templates = await client.query<{
    id: string;
    name: string;
    subject: string | null;
    body: string | null;
    updated_at: Date;
  }>(
    `select id, name, subject, body, updated_at
       from mail_templates
      where tenant_id = $1
      order by updated_at desc
      limit 100`,
    [context.tenantId],
  );

  const signatures = await client.query<{
    id: string;
    name: string;
    content: string;
    account_id: string | null;
    account_email: string | null;
    is_default: boolean;
    image_name: string | null;
    image_storage_key: string | null;
    image_url: string | null;
    image_position: string | null;
    updated_at: Date;
  }>(
    `select s.id, s.name, s.content, s.account_id, a.email as account_email,
            s.is_default, s.image_name, s.image_storage_key, s.image_url,
            s.image_position, s.updated_at
       from mail_signatures s
       left join mail_accounts a on a.id = s.account_id
      where s.tenant_id = $1 and s.user_id = $2
      order by s.is_default desc, s.updated_at desc
      limit 50`,
    [context.tenantId, context.userId],
  );

  const quickReplies = await client.query<{ id: string; title: string; content: string }>(
    `select id, title, content
       from mail_quick_replies
      where tenant_id = $1 and user_id = $2
      order by created_at desc
      limit 100`,
    [context.tenantId, context.userId],
  );

  return {
    templates: templates.rows.map((row) => ({
      id: row.id,
      name: row.name,
      subject: row.subject ?? "",
      body: row.body ?? "",
      updatedAt: row.updated_at.toISOString(),
    })),
    quickReplies: quickReplies.rows,
    signatures: signatures.rows.map((row) => {
      // 公网图片地址优先：发信时按远程图片引用，不会出现在附件栏
      const hostedImageUrl = normalizeSignatureImageUrl(row.image_url) || null;
      return {
        id: row.id,
        name: row.name,
        text: row.content,
        accountId: row.account_id,
        accountEmail: row.account_email ?? "",
        isDefault: row.is_default,
        // 带版本号，替换图片后浏览器不会继续用旧缓存
        imageUrl:
          hostedImageUrl ??
          (row.image_storage_key && row.image_name
            ? `/api/mail/signature/image/${row.id}?v=${row.updated_at.getTime()}`
            : null),
        hostedImageUrl,
        imagePosition: row.image_position === "above" ? "above" : "below",
        imageName: row.image_name ?? "",
        updatedAt: row.updated_at.toISOString(),
      };
    }),
  };
}
