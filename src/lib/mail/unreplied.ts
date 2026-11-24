/** 客户邮件「超过 24 小时未回复」的统一判定条件（SQL 片段，调用方传入表别名） */

export const MAIL_REPLY_WINDOW_HOURS = 24;

/**
 * 未回复 = 收件箱入站 + 已关联客户 + 超过阈值 + 同一会话没有更晚的出站邮件。
 * 只用于已匹配客户的邮件，避免营销订阅等无关来信触发提醒。
 *
 * windowSql 可传入 SQL 时间表达式覆盖默认 24 小时（如提醒规则里的部门阈值）；
 * 该参数只由内部代码拼接，不得接收用户输入。
 */
export function unrepliedMailCondition(
  alias: string,
  windowSql: string = `interval '${MAIL_REPLY_WINDOW_HOURS} hours'`,
): string {
  return `(
    ${alias}.folder = 'inbox'
    and ${alias}.direction = 'in'
    and ${alias}.crm_account_id is not null
    and coalesce(${alias}.received_at, ${alias}.created_at) <= now() - ${windowSql}
    and not exists (
      select 1
        from mail_messages reply
       where reply.tenant_id = ${alias}.tenant_id
         and reply.account_id = ${alias}.account_id
         and reply.direction = 'out'
         and coalesce(reply.sent_at, reply.created_at) > coalesce(${alias}.received_at, ${alias}.created_at)
         and coalesce(reply.thread_key, reply.message_id) = coalesce(${alias}.thread_key, ${alias}.message_id)
    )
    and not exists (
      select 1
        from mail_messages newer
       where newer.tenant_id = ${alias}.tenant_id
         and newer.account_id = ${alias}.account_id
         and newer.direction = 'in'
         and coalesce(newer.received_at, newer.created_at) > coalesce(${alias}.received_at, ${alias}.created_at)
         and coalesce(newer.thread_key, newer.message_id) = coalesce(${alias}.thread_key, ${alias}.message_id)
    )
  )`;
}
