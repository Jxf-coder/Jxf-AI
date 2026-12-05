import { headers } from "next/headers";
import Link from "next/link";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { buildSignatureBlock } from "@/components/mail/composeHtml";
import { requireSession } from "@/lib/auth/session";
import { composeAccountScopeSql } from "@/lib/crm/account-scope";
import {
  contractPdfFilename,
  contractXlsxFilename,
  loadContractDocumentData,
  renderContractPdf,
  renderContractXlsx,
  type ContractDocumentData,
} from "@/lib/crm/contract-document";
import {
  loadQuoteDocumentData,
  quotePdfFilename,
  renderQuotePdf,
  type QuoteDocumentData,
} from "@/lib/crm/quote-document";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { loadMailComposeLibrary } from "@/lib/mail/library";
import { toMailSyncSummary } from "@/lib/mail/summary";
import type { MailAccountOption, MailComposeLibrary } from "@/lib/mail/types";
import { contractExportFixedKey, quoteExportFixedKey } from "@/lib/storage/layout";
import { putObject } from "@/lib/storage/local";

import { ComposeClient, type ComposeAttachment } from "./ComposeClient";

export const dynamic = "force-dynamic";

interface AccountRow {
  id: string;
  email: string;
  display_name: string | null;
  can_send: boolean;
  can_manage: boolean;
  last_sync_at: Date | null;
  last_sync_summary: unknown;
  owner_user_id: string | null;
}

interface MessageRow {
  id: string;
  account_id: string;
  account_email: string;
  direction: "in" | "out";
  from_addr: string | null;
  to_addrs: string[] | null;
  cc_addrs: string[] | null;
  subject: string | null;
  body_html: string | null;
  body_text: string | null;
  thread_key: string | null;
  message_id: string;
  crm_account_id: string | null;
  crm_contact_id: string | null;
  sent_at: Date | null;
  received_at: Date | null;
}

interface DraftRow {
  id: string;
  account_id: string;
  thread_key: string | null;
  to_addrs: string[] | null;
  cc_addrs: string[] | null;
  bcc_addrs: string[] | null;
  subject: string | null;
  body_text: string | null;
  body_html: string | null;
  crm_account_id: string | null;
  crm_contact_id: string | null;
  dsn_requested: boolean;
  mdn_requested: boolean;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readParam(value: string | string[] | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseEmails(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[;,\s]+/)
        .map((item) => item.trim().toLowerCase())
        .filter((item) => EMAIL_PATTERN.test(item)),
    ),
  ];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function textToHtml(value: string): string {
  return value
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

/** 报价邮件默认英文草稿：金额、单号、有效期取自审批通过的报价快照 */
function buildQuotationMailBody(quote: QuoteDocumentData): string {
  const parsedTotal = Number(quote.totalAmount);
  const amountText = `${
    Number.isFinite(parsedTotal)
      ? parsedTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : quote.totalAmount
  }`;
  const greetingName = quote.customer.contactName.trim() || "Sir or Madam";
  const summary = [
    `Quotation No.: ${quote.code}`,
    `Total Amount: ${quote.currency} ${amountText}`,
    quote.validUntil ? `Validity: ${quote.validUntil}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const signature = ["Best regards,", quote.salesName || quote.letterhead?.companyName || "", quote.letterhead?.companyName || ""]
    .filter(Boolean)
    .join("\n");
  return [
    `Dear ${greetingName},`,
    `Please find attached our quotation ${quote.code} for your kind review.`,
    summary,
    "Please let us know if you have any questions about the pricing, lead time or packaging. We look forward to your reply.",
    signature,
  ].join("\n\n");
}

/** 报价来源的不可写信状态：明确提示原因并提供返回入口 */
function QuoteComposeError({ message, quoteId }: { message: string; quoteId: string }) {
  return (
    <section className={pageWrap}>
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-5 py-6 text-[13px] leading-relaxed text-rose-700">
        <p className="text-[14px] font-semibold">无法从该报价单发起邮件</p>
        <p className="mt-1">{message}</p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {quoteId ? (
            <Link
              href={`/crm/quotes/${quoteId}/edit`}
              className="font-medium text-apple-blue hover:underline"
            >
              返回报价单
            </Link>
          ) : null}
          <Link href="/crm/quotes" className="font-medium text-apple-blue hover:underline">
            报价单列表
          </Link>
        </div>
      </div>
    </section>
  );
}

/** 合同的不可写信状态：明确提示原因并提供返回入口 */
function ContractComposeError({ message, contractId }: { message: string; contractId: string }) {
  return (
    <section className={pageWrap}>
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-5 py-6 text-[13px] leading-relaxed text-rose-700">
        <p className="text-[14px] font-semibold">无法从该合同发起邮件</p>
        <p className="mt-1">{message}</p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          {contractId ? (
            <Link
              href={`/crm/contracts/${contractId}/edit`}
              className="font-medium text-apple-blue hover:underline"
            >
              返回合同
            </Link>
          ) : null}
          <Link href="/crm/contracts" className="font-medium text-apple-blue hover:underline">
            合同列表
          </Link>
        </div>
      </div>
    </section>
  );
}

/** 合同邮件默认英文草稿：单号、金额、交期取自合同快照 */
function buildContractMailBody(contract: ContractDocumentData): string {
  const parsedTotal = Number(contract.totalAmount);
  const amountText = `${
    Number.isFinite(parsedTotal)
      ? parsedTotal.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      : contract.totalAmount
  }`;
  const greetingName = contract.customer.contactName.trim() || "Sir or Madam";
  const summary = [
    `Contract No.: ${contract.code}`,
    `Total Amount: ${contract.currency} ${amountText}`,
    contract.latestShipDate ? `Latest Shipment: ${contract.latestShipDate}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const signature = ["Best regards,", contract.salesName || contract.letterhead?.companyName || ""]
    .filter(Boolean)
    .join("\n");
  return [
    `Dear ${greetingName},`,
    `Please find attached our sales contract ${contract.code} for your kind review.`,
    summary,
    "Please confirm the contract details and let us know if you have any questions. We look forward to your reply.",
    signature,
  ].join("\n\n");
}

/** 已审批或进入执行期的合同才允许对外发送 */
const CONTRACT_SENDABLE_STATUSES = new Set(["approved", "approved_group", "shipping", "completed"]);
function quoteHtml(
  label: string,
  original: { subject: string; fromAddr: string; toAddrs: string[]; at: string | null; bodyHtml: string; bodyText: string },
): string {
  const header = [
    `<strong>${label}</strong>`,
    `发件人：${escapeHtml(original.fromAddr || "—")}`,
    original.toAddrs.length > 0 ? `收件人：${escapeHtml(original.toAddrs.join(", "))}` : "",
    original.at ? `时间：${escapeHtml(original.at)}` : "",
    `主题：${escapeHtml(original.subject || "（无主题）")}`,
  ]
    .filter(Boolean)
    .join("<br />");
  const body = original.bodyHtml || textToHtml(original.bodyText);
  return `<p><br /></p><blockquote style="border-left:2px solid #dddddd;padding-left:12px;color:#666666">${header}<p><br /></p>${body}</blockquote>`;
}

/**
 * 默认签名：优先当前发件邮箱绑定签名，其次通用签名。
 * - 编辑区用 previewHtml 预览（站内图片走 /api/mail/signature/image/<id>）；
 * - 发信正文用 html（站内图片不写地址），并回传签名 ID 由发信服务转成 cid 内嵌。
 */
function buildSignature(
  library: MailComposeLibrary,
  accountId: string,
): { previewHtml: string; embedId: string; selectedId: string } {
  const signatures = library.signatures;
  const picked =
    signatures.find((item) => item.accountId === accountId && item.isDefault) ??
    signatures.find((item) => item.accountId === accountId) ??
    signatures.find((item) => !item.accountId && item.isDefault) ??
    signatures.find((item) => !item.accountId) ??
    null;
  if (!picked) {
    return { previewHtml: "", embedId: "", selectedId: "" };
  }
  const built = buildSignatureBlock(picked);
  return {
    previewHtml: built.previewHtml,
    embedId: built.embedId,
    selectedId: picked.id,
  };
}

export default async function MailComposePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法写邮件。</div>
      </section>
    );
  }

  const params = await searchParams;
  const rawDraft = readParam(params.draftId);
  const draftId = UUID_PATTERN.test(rawDraft) ? rawDraft : "";
  const rawReply = readParam(params.replyTo);
  const replyTo = UUID_PATTERN.test(rawReply) ? rawReply : "";
  const rawForward = readParam(params.forwardOf);
  const forwardOf = UUID_PATTERN.test(rawForward) ? rawForward : "";
  const replyAll = readParam(params.mode) === "replyAll";
  const rawCrm = readParam(params.accountId);
  const urlCrmAccountId = UUID_PATTERN.test(rawCrm) ? rawCrm : "";
  const preferredAccountId = UUID_PATTERN.test(readParam(params.account)) ? readParam(params.account) : "";

  // 报价来源（quoteId）：仅已审批通过的报价单可进入写信；L1 例外（管理员兜底）
  const rawQuote = readParam(params.quoteId);
  const quoteId = UUID_PATTERN.test(rawQuote) ? rawQuote : "";
  if (rawQuote && !quoteId) {
    return <QuoteComposeError message="报价单标识格式不正确，请从报价单页面重新发起。" quoteId="" />;
  }

  let quoteDocument: QuoteDocumentData | null = null;
  if (quoteId) {
    try {
      quoteDocument = await loadQuoteDocumentData(context, quoteId);
    } catch (error) {
      return (
        <QuoteComposeError
          message={error instanceof Error ? error.message : "报价单不存在或你无权访问。"}
          quoteId={quoteId}
        />
      );
    }
    if (!quoteDocument) {
      return <QuoteComposeError message="报价单不存在或你无权访问。" quoteId={quoteId} />;
    }
    if (quoteDocument.approvalStatus !== "approved" && context.accessLevel !== "L1") {
      return (
        <QuoteComposeError
          message="该报价单尚未审批通过，请先完成审批（L3→L2 或 L2→L1）后再发送；仅 L1 可直接发送。"
          quoteId={quoteId}
        />
      );
    }
  }

  // 合同来源（contractId）：仅已审批或进入执行期的合同可发送；L1 例外（管理员兜底）
  const rawContract = readParam(params.contractId);
  const contractId = UUID_PATTERN.test(rawContract) ? rawContract : "";
  if (rawContract && !contractId) {
    return <ContractComposeError message="合同标识格式不正确，请从合同页面重新发起。" contractId="" />;
  }
  if (quoteId && contractId) {
    return <ContractComposeError message="不能同时从报价单和合同发起邮件，请分别发送。" contractId="" />;
  }
  let contractDocument: ContractDocumentData | null = null;
  if (contractId) {
    try {
      contractDocument = await loadContractDocumentData(context, contractId);
    } catch (error) {
      return (
        <ContractComposeError
          message={error instanceof Error ? error.message : "合同不存在或你无权访问。"}
          contractId={contractId}
        />
      );
    }
    if (!contractDocument) {
      return <ContractComposeError message="合同不存在或你无权访问。" contractId={contractId} />;
    }
    if (!CONTRACT_SENDABLE_STATUSES.has(contractDocument.status) && context.accessLevel !== "L1") {
      return (
        <ContractComposeError
          message="该合同尚未审批通过，请先完成审批（L3→L2 或 L2→L1）后再发送；仅 L1 可直接发送。"
          contractId={contractId}
        />
      );
    }
  }

  const data = await withUserContext(context, async (client) => {
    // 同一事务连接上严格顺序 await
    const accounts = await client.query<AccountRow>(
      `select a.id, a.email, a.display_name, a.owner_user_id,
              (
                a.status = 'active'
                and (
                  a.owner_user_id = app.current_user_id()
                  or app.current_access_level() = 'L1'
                  or (app.current_access_level() = 'L2' and app.can_write(a.department_id))
                  or app.has_resource_capability('mail_account', a.id, 'send')
                )
              ) as can_send,
              app.can_manage_mail_account(a.id) as can_manage,
              a.last_sync_at, a.last_sync_summary
         from mail_accounts a
        where a.tenant_id = $1
        order by a.created_at`,
      [context.tenantId],
    );

    const library = await loadMailComposeLibrary(client, context);

    const draft = draftId
      ? await client.query<DraftRow>(
          `select id, account_id, thread_key, to_addrs, cc_addrs, bcc_addrs, subject,
                  body_text, body_html, crm_account_id, crm_contact_id,
                  dsn_requested, mdn_requested
             from mail_messages
            where id = $1 and tenant_id = $2 and folder in ('draft', 'outbox')`,
          [draftId, context.tenantId],
        )
      : { rows: [] as DraftRow[] };

    const sourceId = replyTo || forwardOf;
    const source = sourceId
      ? await client.query<MessageRow>(
          `select m.id, m.account_id, a.email as account_email, m.direction,
                  m.from_addr, m.to_addrs, m.cc_addrs, m.subject, m.body_html, m.body_text,
                  m.thread_key, m.message_id, m.crm_account_id, m.crm_contact_id,
                  m.sent_at, m.received_at
             from mail_messages m
             join mail_accounts a on a.id = m.account_id
            where m.id = $1 and m.tenant_id = $2`,
          [sourceId, context.tenantId],
        )
      : { rows: [] as MessageRow[] };

    // 草稿附件随草稿保存：重新打开时按邮件 ID 读回元数据，发送时由服务端校验存储归属
    const draftAttachments = draft.rows[0]
      ? await client.query<{
          filename: string;
          mime: string | null;
          size_bytes: string | number;
          storage_key: string;
        }>(
          `select filename, mime, size_bytes, storage_key
             from mail_attachments
            where message_id = $1 and tenant_id = $2
            order by created_at`,
          [draft.rows[0].id, context.tenantId],
        )
      : { rows: [] as { filename: string; mime: string | null; size_bytes: string | number; storage_key: string }[] };

    // 页面只回填最近一封往来邮件，不需要附件元数据（转发附件在发送时按邮件 ID 复制）
    return {
      accounts: accounts.rows,
      library,
      draft: draft.rows[0] ?? null,
      source: source.rows[0] ?? null,
      draftAttachments: draftAttachments.rows,
    };
  });

  const accounts: MailAccountOption[] = data.accounts.map((row) => ({
    id: row.id,
    email: row.email,
    displayName: row.display_name ?? "",
    canSend: Boolean(row.can_send),
    canManage: Boolean(row.can_manage),
    lastSyncAt: row.last_sync_at ? row.last_sync_at.toISOString() : null,
    lastSyncSummary: toMailSyncSummary(row.last_sync_summary),
  }));
  const sendAccounts = accounts.filter((account) => account.canSend);

  // 默认发件邮箱：当前登录邮箱 → 本人邮箱账号 → 第一个可发信账号
  const loginEmail = session.email.trim().toLowerCase();
  const defaultAccount =
    (preferredAccountId ? sendAccounts.find((item) => item.id === preferredAccountId) : undefined) ??
    (loginEmail ? sendAccounts.find((item) => item.email.toLowerCase() === loginEmail) : undefined) ??
    data.accounts.find((row) => row.owner_user_id === context.userId && row.can_send) ??
    sendAccounts[0] ??
    null;
  const defaultAccountId = defaultAccount?.id ?? "";

  // 单据来源：优先本人绑定的发件箱，无绑定时回退第一个可用发件箱并提示
  let quoteFallbackNotice = "";
  if ((quoteDocument || contractDocument) && defaultAccount) {
    const defaultRow = data.accounts.find((row) => row.id === defaultAccount?.id);
    if (!defaultRow || defaultRow.owner_user_id !== context.userId) {
      quoteFallbackNotice = `当前账号没有绑定的发件邮箱，已默认使用 ${defaultAccount.email}，如需更换可在页面切换。`;
    }
  }

  const draft = data.draft;
  const source = data.source;

  let to: string[] = [];
  let cc = "";
  let bcc = "";
  let subject = "";
  let bodyHtml = "";
  let threadKey = "";
  let crmAccountId = urlCrmAccountId;
  let crmContactId = "";
  let forwardMessageId = "";
  let dsnRequested = true;
  let mdnRequested = false;
  let draftIdValue = "";
  let notice = "";

  if (draft) {
    draftIdValue = draft.id;
    to = draft.to_addrs ?? [];
    cc = (draft.cc_addrs ?? []).join(", ");
    bcc = (draft.bcc_addrs ?? []).join(", ");
    subject = draft.subject ?? "";
    bodyHtml = draft.body_html || textToHtml(draft.body_text ?? "");
    threadKey = draft.thread_key ?? "";
    crmAccountId = draft.crm_account_id ?? crmAccountId;
    crmContactId = draft.crm_contact_id ?? "";
    dsnRequested = draft.dsn_requested;
    mdnRequested = draft.mdn_requested;
  } else if (source) {
    const sourceAt = source.sent_at ?? source.received_at;
    const atText = sourceAt
      ? new Intl.DateTimeFormat("zh-CN", {
          timeZone: "Asia/Shanghai",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(sourceAt)
      : null;
    threadKey = source.thread_key ?? "";
    crmAccountId = source.crm_account_id ?? crmAccountId;
    crmContactId = source.crm_contact_id ?? "";
    const ownEmail = source.account_email.toLowerCase();

    if (forwardOf) {
      forwardMessageId = source.id;
      subject = /^fwd:/i.test(source.subject ?? "") ? source.subject ?? "" : `Fwd: ${source.subject ?? ""}`;
      bodyHtml = quoteHtml("转发邮件", {
        subject: source.subject ?? "",
        fromAddr: source.from_addr ?? "",
        toAddrs: source.to_addrs ?? [],
        at: atText,
        bodyHtml: source.body_html ?? "",
        bodyText: source.body_text ?? "",
      });
      notice = "转发会引用原邮件正文，原附件在发送时自动带入（受 10 个 / 40MB 限制）。";
    } else {
      // 回复发件人；回复全部同时带上原收件人与抄送人（排除自己邮箱）
      const target = source.direction === "in" ? source.from_addr ?? "" : (source.to_addrs ?? [])[0] ?? "";
      to = target ? [target.toLowerCase()] : [];
      if (replyAll) {
        const extra = [...(source.to_addrs ?? []), ...(source.cc_addrs ?? [])]
          .map((item) => item.trim().toLowerCase())
          .filter((item) => item && item !== ownEmail && item !== to[0] && EMAIL_PATTERN.test(item));
        cc = [...new Set(extra)].join(", ");
      }
      subject = /^re:/i.test(source.subject ?? "") ? source.subject ?? "" : `Re: ${source.subject ?? ""}`;
      bodyHtml = quoteHtml("原邮件", {
        subject: source.subject ?? "",
        fromAddr: source.from_addr ?? "",
        toAddrs: source.to_addrs ?? [],
        at: atText,
        bodyHtml: source.body_html ?? "",
        bodyText: source.body_text ?? "",
      });
    }
  }

  if (!draft && !source) {
    // 从联系人邮箱 / 客户档案进入：带入收件人；产品资料进入时带主题与纯文本正文
    to = parseEmails(readParam(params.to));
    subject = readParam(params.subject).slice(0, 500);
    const rawBody = readParam(params.body);
    bodyHtml = rawBody ? textToHtml(rawBody) : "";
  }

  if (quoteDocument) {
    // 报价来源：收件人、主题、正文与关联客户全部由审批通过的报价快照带入
    const customerEmail = quoteDocument.customer.email.trim().toLowerCase();
    to = customerEmail ? [customerEmail] : [];
    cc = "";
    subject = `Quotation ${quoteDocument.code}${
      quoteDocument.customer.companyName ? ` - ${quoteDocument.customer.companyName}` : ""
    }`;
    bodyHtml = textToHtml(buildQuotationMailBody(quoteDocument));
    crmAccountId = quoteDocument.accountId;
    crmContactId = quoteDocument.contactId;
  }

  if (contractDocument) {
    // 合同来源：收件人、主题与正文由合同快照带入
    const customerEmail = contractDocument.customer.email.trim().toLowerCase();
    to = customerEmail ? [customerEmail] : [];
    cc = "";
    subject = `Sales Contract ${contractDocument.code}${
      contractDocument.customer.companyName ? ` - ${contractDocument.customer.companyName}` : ""
    }`;
    bodyHtml = textToHtml(buildContractMailBody(contractDocument));
    crmAccountId = contractDocument.accountId ?? crmAccountId;
    crmContactId = contractDocument.contactId ?? "";
  }

  // 「收件人名字」变量需要真实姓名：按收件人邮箱回查客户联系人
  const toNames: Record<string, string> = {};
  // 「客户名字」变量：优先来源客户，其次按收件人邮箱匹配客户档案
  let customerName = "";
  if (to.length > 0 || crmAccountId) {
    const names = await withUserContext(context, async (client) => {
      // 同一事务连接上严格顺序 await
      const contacts = to.length > 0
        ? await client.query<{ email: string; name: string | null }>(
            `select lower(c.email) as email, c.name
               from crm_contacts c
               join crm_accounts a on a.id = c.account_id
              where c.tenant_id = $1
                and c.email is not null
                and lower(c.email) = any($2::text[])
                and ${composeAccountScopeSql("a", "$1", context.accessLevel)}
              order by c.created_at desc`,
            [context.tenantId, to],
          )
        : { rows: [] as { email: string; name: string | null }[] };

      let customer = "";
      if (crmAccountId) {
        const linked = await client.query<{ name: string | null }>(
          `select a.name from crm_accounts a
            where a.id = $1
              and ${composeAccountScopeSql("a", "$2", context.accessLevel)}`,
          [crmAccountId, context.tenantId],
        );
        customer = linked.rows[0]?.name?.trim() ?? "";
      }
      if (!customer && to.length > 0) {
        const matched = await client.query<{ name: string | null }>(
          `select a.name
             from crm_accounts a
            where ${composeAccountScopeSql("a", "$1", context.accessLevel)}
              and a.email is not null and a.email <> ''
              and lower(a.email) = any($2::text[])
            order by a.created_at desc
            limit 1`,
          [context.tenantId, to],
        );
        customer = matched.rows[0]?.name?.trim() ?? "";
      }
      return { contacts: contacts.rows, customer };
    });
    for (const row of names.contacts) {
      if (row.name && !toNames[row.email]) {
        toNames[row.email] = row.name;
      }
    }
    customerName = names.customer;
  }

  if (quoteDocument) {
    customerName = quoteDocument.customer.companyName || customerName;
  }
  if (contractDocument) {
    customerName = contractDocument.customer.companyName || customerName;
  }

  // 报价来源默认挂 PDF：固定文件名覆盖写入 exports 目录，重复进入不会堆积垃圾文件
  let initialAttachments: ComposeAttachment[] = [];
  let noticeToast: { message: string; tone?: "info" | "error" } | undefined;
  if (draft && data.draftAttachments.length > 0) {
    // 草稿附件：文件与草稿一起保留，回填后无需重新上传
    initialAttachments = data.draftAttachments.map((row) => ({
      name: row.filename,
      mime: row.mime ?? "application/octet-stream",
      sizeBytes: Number(row.size_bytes ?? 0) || 0,
      storageKey: row.storage_key,
    }));
  }
  if (quoteDocument) {
    try {
      const pdfBytes = await renderQuotePdf(quoteDocument);
      const filename = quotePdfFilename(quoteDocument);
      const storageKey = quoteExportFixedKey({
        tenantId: context.tenantId,
        quoteId: quoteDocument.id,
        filename,
      });
      await putObject(storageKey, pdfBytes);
      initialAttachments = [
        {
          name: filename,
          mime: "application/pdf",
          sizeBytes: pdfBytes.byteLength,
          storageKey,
        },
      ];
    } catch (error) {
      noticeToast = {
        message: `报价单 PDF 生成失败：${
          error instanceof Error ? error.message : "未知错误"
        }。你仍可手动添加附件后发送。`,
        tone: "error",
      };
    }
    if (quoteFallbackNotice) {
      noticeToast = noticeToast
        ? { message: `${noticeToast.message}；${quoteFallbackNotice}`, tone: noticeToast.tone }
        : { message: quoteFallbackNotice, tone: "info" };
    }
  }

  if (contractDocument) {
    try {
      const pdfBytes = await renderContractPdf(contractDocument);
      const xlsxBytes = await renderContractXlsx(contractDocument);
      const pdfKey = contractExportFixedKey({
        tenantId: context.tenantId,
        contractId: contractDocument.id,
        filename: contractPdfFilename(contractDocument),
      });
      const xlsxKey = contractExportFixedKey({
        tenantId: context.tenantId,
        contractId: contractDocument.id,
        filename: contractXlsxFilename(contractDocument),
      });
      await putObject(pdfKey, pdfBytes);
      await putObject(xlsxKey, xlsxBytes);
      initialAttachments = [
        {
          name: contractPdfFilename(contractDocument),
          mime: "application/pdf",
          sizeBytes: pdfBytes.byteLength,
          storageKey: pdfKey,
        },
        {
          name: contractXlsxFilename(contractDocument),
          mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: xlsxBytes.byteLength,
          storageKey: xlsxKey,
        },
      ];
    } catch (error) {
      noticeToast = {
        message: `合同 PDF / Excel 生成失败：${
          error instanceof Error ? error.message : "未知错误"
        }。你仍可手动添加附件后发送。`,
        tone: "error",
      };
    }
    if (quoteFallbackNotice) {
      noticeToast = noticeToast
        ? { message: `${noticeToast.message}；${quoteFallbackNotice}`, tone: noticeToast.tone }
        : { message: quoteFallbackNotice, tone: "info" };
    }
  }

  const signature = buildSignature(data.library, defaultAccountId);

  return (
    <ComposeClient
      accounts={sendAccounts}
      library={data.library}
      initial={{
        accountId: defaultAccountId,
        to,
        toNames,
        customerName,
        cc,
        bcc,
        subject,
        bodyHtml,
        threadKey,
        draftId: draftIdValue,
        crmAccountId,
        crmContactId,
        forwardMessageId,
        dsnRequested,
        mdnRequested,
        signaturePreviewHtml: signature.previewHtml,
        signatureId: signature.embedId,
        signatureSelectedId: signature.selectedId,
      }}
      notice={notice}
      quoteId={quoteDocument?.id ?? ""}
      contractId={contractDocument?.id ?? ""}
      initialAttachments={initialAttachments}
      noticeToast={noticeToast}
      allCustomers={context.accessLevel === "L1"}
    />
  );
}
