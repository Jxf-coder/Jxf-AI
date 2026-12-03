/** 邮件域前后端共享类型（不含任何服务端依赖） */

export type MailProvider = "gmail" | "custom";
export type MailAccountStatus = "active" | "disabled" | "error";
export type MailVisibility = "private" | "department" | "shared";
export type MailShareCapability = "read" | "send" | "manage";

/** 最近一次收信同步的摘要，由同步落库时写入 mail_accounts.last_sync_summary */
export interface MailSyncSummary {
  /** 同步完成时间（ISO） */
  at: string;
  /** 收件箱新增入库的邮件数 */
  inserted: number;
  /** 因超出单封大小上限而跳过的邮件数 */
  skipped: number;
  /** 命中黑名单、直接放入垃圾箱的邮件数 */
  blocked: number;
  /** 自动匹配客户并归档到联系记录的邮件数 */
  archived: number;
  /** 保存到本地的附件数 */
  attachments: number;
  /** 是否还有未取完的邮件，需要再次同步 */
  hasMore: boolean;
}

export interface MailAccountRow {
  id: string;
  email: string;
  displayName: string;
  provider: MailProvider;
  status: MailAccountStatus;
  departmentName: string;
  ownerName: string;
  /** 账号指定使用人；为空表示未指定（历史数据） */
  ownerUserId: string | null;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  secretLast4: string;
  charset: string;
  visibility: MailVisibility;
  initialWindowDays: number;
  lastError: string;
  /** 连续同步失败次数；达到阈值后账号会被标记为异常并停止自动重试 */
  syncFailCount: number;
  lastTestedAt: string | null;
  lastSyncAt: string | null;
  /** 最近一次收信同步摘要；从未成功同步时为 null */
  lastSyncSummary: MailSyncSummary | null;
  /** 当前用户是否可管理该邮箱（本人 / L1 / 部门 L2 / manage 共享） */
  canManage: boolean;
  /** 当前用户能否把「可管理」能力再授予他人（L1 或已持有该邮箱 manage 共享） */
  canGrantManage: boolean;
}

export interface MailShareRow {
  id: string;
  accountId: string;
  granteeUserId: string;
  granteeName: string;
  capability: MailShareCapability;
  validUntil: string | null;
  reason: string;
}

export interface MailMember {
  id: string;
  name: string;
  departmentName: string;
}

export type MailFolderKey = "inbox" | "sent" | "drafts" | "trash" | "unclaimed" | "unreplied";

export interface MailFolderCounts {
  inbox: number;
  inboxUnread: number;
  sent: number;
  drafts: number;
  trash: number;
  unclaimed: number;
  /** 已关联客户、超过 24 小时未回复的会话数 */
  unreplied: number;
}

export interface MailAccountOption {
  id: string;
  email: string;
  displayName: string;
  canSend: boolean;
  /** 当前用户是否可管理该邮箱（撤销归档等操作按此校验） */
  canManage: boolean;
  /** 最近一次同步时间，用于进入页面时的自动增量同步节流 */
  lastSyncAt: string | null;
  /** 最近一次收信同步摘要，用于邮件中心顶部状态条 */
  lastSyncSummary: MailSyncSummary | null;
}

export interface MailListItem {
  id: string;
  accountId: string;
  accountEmail: string;
  folder: "inbox" | "sent" | "draft" | "outbox" | "trash";
  direction: "in" | "out";
  fromAddr: string;
  toAddrs: string[];
  subject: string;
  snippet: string;
  date: string | null;
  isRead: boolean;
  hasAttachments: boolean;
  sizeBytes: number;
  crmAccountName: string;
  crmAccountCode: string;
  crmContactName: string;
  claimed: boolean;
  /** 发信时是否请求了送达回执（DSN） */
  dsnRequested: boolean;
  /** 最近一次解析回的投递状态；未收到回执时为 null */
  dsnStatus: "delivered" | "failed" | "delayed" | null;
  /** 发信时是否请求了已读回执（MDN） */
  mdnRequested: boolean;
  /** 是否收到对方客户端的已读确认 */
  mdnStatus: "read" | null;
}

export interface MailAttachmentInfo {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
}

export interface MailBlocklistEntry {
  id: string;
  /** 邮箱地址或域名（小写） */
  pattern: string;
  note: string;
  createdAt: string;
}

export interface MailThreadItem {
  id: string;
  fromAddr: string;
  subject: string;
  direction: "in" | "out";
  date: string | null;
  isRead: boolean;
}

export interface MailMessageDetail {
  id: string;
  accountId: string;
  accountEmail: string;
  folder: string;
  direction: "in" | "out";
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  bccAddrs: string[];
  subject: string;
  sentAt: string | null;
  receivedAt: string | null;
  isRead: boolean;
  bodyHtml: string;
  bodyText: string;
  attachments: MailAttachmentInfo[];
  /** 会话标识：优先 thread_key，缺失时退回 message_id */
  threadKey: string;
  thread: MailThreadItem[];
  crmAccountId: string | null;
  crmAccountName: string;
  crmAccountCode: string;
  crmContactId: string | null;
  crmContactName: string;
  claimedAt: string | null;
  /** 发信时是否请求了送达回执（草稿回填用） */
  dsnRequested: boolean;
  /** 送达回执状态，仅已发送邮件有值 */
  dsnStatus: "delivered" | "failed" | "delayed" | null;
  /** 发信时是否请求了已读回执（草稿回填用） */
  mdnRequested: boolean;
  /** 已读回执状态，仅已发送邮件有值 */
  mdnStatus: "read" | null;
}

export interface MailCrmOption {
  id: string;
  name: string;
  code: string;
}

/** 邮件模板：团队共用，由 L1/L2 维护 */
export interface MailTemplateItem {
  id: string;
  name: string;
  subject: string;
  body: string;
  updatedAt: string;
}

/** 常用语：个人私有，写邮件时可一键插入 */
export interface MailQuickReplyItem {
  id: string;
  title: string;
  content: string;
}

/** 个人签名：文本 + 可选图片，可绑定某个发件邮箱并作为该邮箱默认签名 */
export interface MailSignatureItem {
  id: string;
  name: string;
  /** 签名正文：富文本编辑器产出的 HTML；历史数据为纯文本，读取时自动转段落 */
  text: string;
  /** 绑定的发件邮箱；null 表示通用签名 */
  accountId: string | null;
  accountEmail: string;
  isDefault: boolean;
  /** 有图片时给出可直接用于 <img> 的地址：优先公网图片 URL，其次站内读取地址 */
  imageUrl: string | null;
  /** 公网图片地址；非空时发信按远程图片引用，邮件里不带图片部件 */
  hostedImageUrl: string | null;
  /** 图片在签名中的位置：文字上方 / 下方（默认下方） */
  imagePosition: "above" | "below";
  imageName: string;
  updatedAt: string;
}

/** 退信抑制：硬退信自动加入，或人工维护；发信前会拦截 */
export interface MailSuppressionEntry {
  id: string;
  email: string;
  reason: "hard_bounce" | "manual";
  note: string;
  /** 触发自动抑制的发件邮箱（人工添加时为空） */
  sourceAccountEmail: string;
  createdAt: string;
}

/** 自动回复：每个发件邮箱一份配置，默认关闭 */
export interface MailAutoReplyConfig {
  accountId: string;
  enabled: boolean;
  scheduleMode: "off_hours" | "always" | "date_range";
  /** HH:mm */
  workStart: string;
  workEnd: string;
  /** 指定日期区间（ISO），仅 date_range 模式有值 */
  rangeStart: string | null;
  rangeEnd: string | null;
  subject: string;
  body: string;
  includeSignature: boolean;
  cooldownHours: number;
  updatedAt: string;
}

/** 写邮件可用的模板、常用语与签名 */
export interface MailComposeLibrary {
  templates: MailTemplateItem[];
  quickReplies: MailQuickReplyItem[];
  signatures: MailSignatureItem[];
}

export interface MailComposePrefill {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  /** 回复/转发时沿用原会话，保证同一主题的往来聚合在一起 */
  threadKey?: string;
  /** 从客户档案进入时预选归档客户 */
  crmAccountId?: string;
  /** 打开草稿时回填草稿 ID，保存后转为正式邮件 */
  draftId?: string;
  /** 草稿回填：发送时是否请求送达回执 */
  dsnRequested?: boolean;
  /** 草稿回填：发送时是否请求已读回执 */
  mdnRequested?: boolean;
}

export type MailBackfillStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

/** 历史补拉任务（按客户域名回填 2 年内的来信与去信） */
export interface MailBackfillTaskItem {
  id: string;
  accountEmail: string;
  crmAccountName: string;
  domain: string;
  /** 当前阶段：先补收件箱，再补已发送 */
  phase: "inbox" | "sent";
  status: MailBackfillStatus;
  windowStart: string;
  windowEnd: string;
  processed: number;
  inserted: number;
  skipped: number;
  error: string;
  createdAt: string;
}

/** 邮件分发模式：自动 / 手动 / 指定人员 / 关键字 */
export type MailDistributionMode = "auto" | "manual" | "assign" | "keyword";

/** 某个发件邮箱的分发规则 */
export interface MailDistributionRuleItem {
  accountId: string;
  mode: MailDistributionMode;
  assigneeUserId: string;
  assigneeName: string;
}

/** 关键字分发规则 */
export interface MailDistributionKeywordItem {
  id: string;
  accountId: string;
  pattern: string;
  assigneeUserId: string;
  assigneeName: string;
  enabled: boolean;
  createdAt: string;
}

/** 邮件分发页的来信行 */
export interface MailDistributionMessageItem {
  id: string;
  accountId: string;
  accountEmail: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  snippet: string;
  receivedAt: string;
  isRead: boolean;
  hasAttachments: boolean;
  distributedTo: string | null;
  distributedName: string;
  crmAccountName: string;
  crmAccountCode: string;
}
