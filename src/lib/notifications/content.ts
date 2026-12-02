/**
 * 通知内容模型与渠道渲染（纯函数，无数据库 / 网络依赖）。
 *
 * 事件模板只写一次，由各渠道渲染器输出：
 * - 邮件：subject + 纯文本正文
 * - 飞书：interactive 卡片
 * - 企微：markdown 消息
 */

export const SUBSCRIPTION_EVENTS = [
  "mcp_health",
  "ops_task",
  "pipeline",
  "mail_reminder",
  "mail_sync_failed",
  "crm_reminder",
  "approval_decided",
] as const;

export type SubscriptionEventKey = (typeof SUBSCRIPTION_EVENTS)[number];

/** 渠道订阅只覆盖业务事件；test 仅用于设置面「测试发送」，不受订阅过滤 */
export type NotificationEventKey = SubscriptionEventKey | "test";

export const SUBSCRIPTION_EVENT_LABELS: Record<SubscriptionEventKey, string> = {
  mcp_health: "连接器异常/恢复",
  ops_task: "运维任务失败",
  pipeline: "产线失败",
  mail_reminder: "客户邮件未回复（历史事件，已并入 CRM 提醒）",
  mail_sync_failed: "邮箱同步连续失败",
  crm_reminder: "CRM 客户提醒",
  approval_decided: "审批结果通知",
};

export type NotificationSeverity = "info" | "warn" | "error";

export interface NotificationField {
  label: string;
  value: string;
}

export interface NotificationContent {
  event: NotificationEventKey;
  title: string;
  severity: NotificationSeverity;
  summary: string;
  fields: NotificationField[];
  /** 站内相对路径；运行态拿不到可信对外域名，渠道里只展示路径文本 */
  path: string | null;
  /** 邮件纯文本正文 */
  text: string;
}

export interface HealthAlertLike {
  event: "mcp.connector_unhealthy" | "mcp.connector_recovered";
  connector_id: string;
  connector_name: string;
  status: string;
  failures: number;
  error: string | null;
  at: string;
}

export interface OpsFailureLike {
  id: string;
  kind: string;
  error: string | null;
}

export interface PipelineFailureLike {
  pipelineName: string;
  step: string | null;
  error: string | null;
  runId?: string | null;
}

export interface AutomationFailureLike {
  taskName: string;
  error: string | null;
}

export interface MailUnrepliedItem {
  subject: string;
  fromAddr: string;
  accountEmail: string;
  crmAccountName: string;
  receivedAt: string;
}

export interface MailUnrepliedLike {
  items: MailUnrepliedItem[];
}

export interface MailSyncFailureLike {
  accountEmail: string;
  failures: number;
  reason: string;
  at: string;
}

export interface CrmReminderItem {
  /** 规则中文标签（来自规则目录） */
  ruleLabel: string;
  /** 提醒对象摘要 */
  summary: string;
  severity: string;
}

export interface CrmReminderLike {
  items: CrmReminderItem[];
}

export interface ApprovalDecisionLike {
  /** 单据类型中文名：报价单 / 合同 / 寄样单 */
  docType: string;
  code: string;
  accountName: string | null;
  /** approved 通过、rejected 驳回 */
  decision: "approved" | "rejected";
  approverName: string | null;
  note: string | null;
  at: string;
  /** 跳转到对应单据的站内路径 */
  path: string | null;
}

const PREFIX = "[Jxf-AI]";

function formatUtc(value: string): string {
  return `${value.slice(0, 19).replace("T", " ")} UTC`;
}

function joinText(lines: Array<string | null | undefined>): string {
  return lines.filter((line) => line !== null && line !== undefined).join("\n");
}

export function buildHealthAlert(alert: HealthAlertLike): NotificationContent {
  const recovered = alert.event === "mcp.connector_recovered";
  const title = recovered
    ? `连接器恢复：${alert.connector_name}`
    : `连接器异常：${alert.connector_name}（${alert.status}）`;
  const summary = recovered
    ? `连接器「${alert.connector_name}」已恢复健康，重新参与运行。`
    : `连接器「${alert.connector_name}」连续失败 ${alert.failures} 次，当前状态 ${alert.status}。`;
  const fields: NotificationField[] = [
    { label: "连接器 ID", value: alert.connector_id },
    { label: "当前状态", value: alert.status },
    { label: "连续失败", value: String(alert.failures) },
    { label: "最近错误", value: alert.error ?? "—" },
    { label: "发生时间", value: formatUtc(alert.at) },
  ];
  const hint = recovered
    ? "无需处理；如需复核可到「设置 → MCP 连接」查看。"
    : "已熔断的连接器会被 worker 自动跳过；请检查端点、网络与凭证。";
  return {
    event: "mcp_health",
    title,
    severity: recovered ? "info" : alert.status === "down" ? "error" : "warn",
    summary,
    fields,
    path: "/settings/mcp",
    text: joinText([
      summary,
      "",
      ...fields.map((field) => `${field.label}：${field.value}`),
      "",
      hint,
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

export function buildOpsFailure(task: OpsFailureLike): NotificationContent {
  const summary = `宿主机运维任务执行失败（${task.kind}）。`;
  const fields: NotificationField[] = [
    { label: "任务 ID", value: task.id },
    { label: "任务类型", value: task.kind },
    { label: "错误信息", value: task.error ?? "—" },
  ];
  return {
    event: "ops_task",
    title: `运维任务失败：${task.kind}`,
    severity: "error",
    summary,
    fields,
    path: "/settings",
    text: joinText([
      summary,
      "",
      ...fields.map((field) => `${field.label}：${field.value}`),
      "",
      "可在「设置 → 运维任务」查看历史，并在宿主机日志中定位原因。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

export function buildPipelineFailure(input: PipelineFailureLike): NotificationContent {
  const summary = `自动化产线执行失败：「${input.pipelineName}」。`;
  const fields: NotificationField[] = [
    { label: "失败步骤", value: input.step ?? "—" },
    { label: "错误信息", value: input.error ?? "—" },
    { label: "运行记录", value: input.runId ?? "—" },
  ];
  return {
    event: "pipeline",
    title: `产线失败：${input.pipelineName}`,
    severity: "error",
    summary,
    fields,
    path: "/pipelines",
    text: joinText([
      summary,
      "",
      ...fields.map((field) => `${field.label}：${field.value}`),
      "",
      "后续步骤已停止；已派出的任务与交付物保留。可在「自动化」页查看运行记录。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

export function buildAutomationFailure(input: AutomationFailureLike): NotificationContent {
  const summary = `定时任务执行失败：「${input.taskName}」。`;
  const fields: NotificationField[] = [
    { label: "任务名称", value: input.taskName },
    { label: "错误信息", value: input.error ?? "—" },
  ];
  return {
    event: "pipeline",
    title: `定时任务失败：${input.taskName}`,
    severity: "error",
    summary,
    fields,
    path: "/pipelines",
    text: joinText([
      summary,
      "",
      ...fields.map((field) => `${field.label}：${field.value}`),
      "",
      "本轮不会重试；任务会在下一个间隔继续触发。可在「自动化」页检查任务与提示词。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

/** 客户邮件超过 24 小时未回复的汇总提醒 */
export function buildMailUnreplied(input: MailUnrepliedLike): NotificationContent {
  const count = input.items.length;
  const summary = `有 ${count} 封客户邮件超过 24 小时未回复。`;
  const fields: NotificationField[] = input.items.slice(0, 5).map((item) => ({
    label: item.crmAccountName || item.fromAddr,
    value: `${item.subject}（${item.accountEmail}）`,
  }));
  if (count > fields.length) {
    fields.push({ label: "其余", value: `还有 ${count - fields.length} 封未列出` });
  }
  return {
    event: "mail_reminder",
    title: `客户邮件未回复（${count}）`,
    severity: "warn",
    summary,
    fields,
    path: "/crm/mail?folder=unreplied",
    text: joinText([
      summary,
      "",
      ...input.items.slice(0, 5).map(
        (item) =>
          `- ${item.crmAccountName || item.fromAddr}：${item.subject}（${item.accountEmail}，${formatUtc(item.receivedAt)}）`,
      ),
      count > 5 ? `- 其余 ${count - 5} 封请到邮件中心查看` : null,
      "",
      "可在邮件中心「待回复」文件夹集中处理，回复后会自动从未回复列表移除。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

/** 邮箱连续收信失败，后台自动重试已暂停 */
export function buildMailSyncFailure(input: MailSyncFailureLike): NotificationContent {
  const reason = input.reason.trim() || "未知错误";
  const summary = `邮箱 ${input.accountEmail} 连续 ${input.failures} 次收信失败，后台自动重试已暂停。`;
  return {
    event: "mail_sync_failed",
    title: `邮箱同步失败（${input.failures}）`,
    severity: "error",
    summary,
    fields: [
      { label: "邮箱", value: input.accountEmail },
      { label: "连续失败", value: `${input.failures} 次` },
      { label: "原因", value: reason },
      { label: "时间", value: formatUtc(input.at) },
    ],
    path: "/crm/mail/settings",
    text: joinText([
      summary,
      "",
      `原因：${reason}`,
      `时间：${formatUtc(input.at)}`,
      "",
      "请到「邮件设置」核对账号、密码与应用专用密码后重新启用同步。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

/** CRM 提醒汇总：按租户 + 规则聚合后统一投递 */
export function buildCrmReminder(input: CrmReminderLike): NotificationContent {
  const count = input.items.length;
  const labels = [...new Set(input.items.map((item) => item.ruleLabel))];
  const severities = new Set(input.items.map((item) => item.severity));
  const severity: NotificationSeverity = severities.has("critical") ? "error" : "warn";
  const summary = `有 ${count} 条 CRM 提醒待处理：${labels.join("、")}。`;
  const fields: NotificationField[] = input.items.slice(0, 5).map((item) => ({
    label: item.ruleLabel,
    value: item.summary,
  }));
  if (count > fields.length) {
    fields.push({ label: "其余", value: `还有 ${count - fields.length} 条未列出` });
  }
  return {
    event: "crm_reminder",
    title: `CRM 提醒（${count}）`,
    severity,
    summary,
    fields,
    path: "/crm/reminders",
    text: joinText([
      summary,
      "",
      ...input.items.slice(0, 5).map((item) => `- [${item.ruleLabel}] ${item.summary}`),
      count > 5 ? `- 其余 ${count - 5} 条请到提醒中心查看` : null,
      "",
      "可在提醒中心确认、稍后提醒或完成处理；处理完成后提醒会自动关闭。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

/** 审批结果：通过或驳回后通知提交人（邮件 / 飞书 / 企微 / 站内） */
export function buildApprovalDecision(input: ApprovalDecisionLike): NotificationContent {
  const approved = input.decision === "approved";
  const title = `${input.docType}审批${approved ? "通过" : "被驳回"}：${input.code}`;
  const summary = `${input.docType} ${input.code}${input.accountName ? `（${input.accountName}）` : ""} ${
    approved ? "已审批通过" : "已被驳回"
  }。`;
  const fields: NotificationField[] = [
    { label: "单据", value: `${input.docType} ${input.code}` },
  ];
  if (input.accountName) {
    fields.push({ label: "客户", value: input.accountName });
  }
  fields.push({ label: "结果", value: approved ? "审批通过" : "驳回" });
  if (input.approverName) {
    fields.push({ label: "审批人", value: input.approverName });
  }
  if (input.note) {
    fields.push({ label: approved ? "审批意见" : "驳回原因", value: input.note });
  }
  fields.push({ label: "时间", value: formatUtc(input.at) });
  return {
    event: "approval_decided",
    title,
    severity: approved ? "info" : "warn",
    summary,
    fields,
    path: input.path,
    text: joinText([
      summary,
      "",
      ...fields.map((field) => `${field.label}：${field.value}`),
      input.path ? `\n查看：${input.path}` : null,
      "",
      approved ? "如需继续推进，请到对应单据完成后续操作。" : "请按驳回原因修改后重新提交审批。",
      "",
      "此消息由系统自动发送，请勿直接回复。",
    ]),
  };
}

export function buildChannelTest(channelLabel: string): NotificationContent {
  const now = new Date().toISOString();
  const summary = `如果你在${channelLabel}收到这条消息，说明 Webhook 配置可用。`;
  const fields: NotificationField[] = [
    { label: "渠道", value: channelLabel },
    { label: "时间", value: formatUtc(now) },
  ];
  return {
    event: "test",
    title: `通知渠道测试（${channelLabel}）`,
    severity: "info",
    summary,
    fields,
    path: null,
    text: joinText([
      summary,
      "",
      ...fields.map((field) => `${field.label}：${field.value}`),
    ]),
  };
}

/** 渠道订阅判定：test 永远放行，业务事件按订阅集合过滤 */
export function isSubscribed(events: readonly string[], event: NotificationEventKey): boolean {
  if (event === "test") {
    return true;
  }
  return events.includes(event);
}

export function toEmailMessage(content: NotificationContent): { subject: string; text: string } {
  return { subject: `${PREFIX} ${content.title}`, text: content.text };
}

/** 飞书 interactive 卡片（自定义机器人） */
export function renderFeishuCard(content: NotificationContent): Record<string, unknown> {
  const template =
    content.severity === "error" ? "red" : content.severity === "warn" ? "orange" : "green";
  const lines = [
    content.summary,
    "",
    ...content.fields.map((field) => `**${field.label}**：${field.value}`),
  ];
  if (content.path) {
    lines.push("", `查看：${content.path}`);
  }
  return {
    msg_type: "interactive",
    card: {
      config: { wide_screen_mode: true },
      header: {
        template,
        title: { tag: "plain_text", content: `${PREFIX} ${content.title}` },
      },
      elements: [{ tag: "div", text: { tag: "lark_md", content: lines.join("\n") } }],
    },
  };
}

/** 企微群机器人 markdown（支持 ** 加粗、> 引用、<font color>） */
export function renderWecomMarkdown(content: NotificationContent): string {
  const color = content.severity === "info" ? "info" : "warning";
  const lines = [
    `**[Jxf-AI] ${content.title}**`,
    `<font color="${color}">${content.summary}</font>`,
    "",
    ...content.fields.map((field) => `> ${field.label}：${field.value}`),
  ];
  if (content.path) {
    lines.push("", `> 查看：${content.path}`);
  }
  return lines.join("\n");
}
