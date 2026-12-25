"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ClipboardPaste,
  Download,
  Eye,
  FileSpreadsheet,
  Paperclip,
  Plus,
  Search,
  Send,
  Trash2,
  Undo2,
  Upload,
  XCircle,
} from "lucide-react";

import { ComboInput } from "@/components/ui/combo-input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Modal } from "@/components/ui/modal";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { SkeletonGroup } from "@/components/ui/skeleton";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import {
  badge,
  btnBlue,
  btnGhost,
  fieldLabel,
  input,
  meta,
  type Tone,
} from "@/components/knowledge/tokens";
import { formatInputNumber, formatMoneyInput } from "@/lib/crm/outward-format";

import { deleteQuoteDocument, saveQuote, type QuoteItemInput } from "./actions";
import {
  decideQuoteApproval,
  submitQuoteForApproval,
  withdrawQuoteApproval,
} from "./approval-actions";
import {
  loadQuoteContactMembers,
  loadQuoteContacts,
  loadQuoteDetail,
  loadQuoteDocuments,
  loadQuoteFormOptions,
  loadQuoteLetterheads,
  searchQuoteProducts,
} from "./form-actions";
import { QuoteLetterheadPreview } from "./QuoteLetterheadPreview";
import type {
  QuoteConfirmationItem,
  QuoteContactMemberOption,
  QuoteContactOption,
  QuoteCustomerInfo,
  QuoteDetail,
  QuoteDictionaryOption,
  QuoteDocumentItem,
  QuoteFormOptions,
  QuoteLetterheadOption,
  QuoteProductOption,
} from "./types";
import { collectOutwardChineseIssues, outwardChineseMessage } from "@/lib/crm/outward-text";
import {
  EMPTY_QUOTE_TIER,
  firstTierPrice,
  tierRangeLabel,
  validateQuoteTiers,
  type QuotePriceTier,
} from "@/lib/crm/quote-tiers";

/** 字典选项超过该数量才启用可搜索下拉，少量选项用普通下拉即可 */
const SEARCHABLE_DICTIONARY_MIN = 10;

/** 选项未加载完成时的空字典，避免每个下拉各自判空 */
const EMPTY_DICTIONARIES: QuoteFormOptions["dictionaries"] = {
  currency: [],
  priceTerm: [],
  paymentTerm: [],
  portLoading: [],
  portDestination: [],
};

const EVIDENCE_LABEL: Record<string, string> = {
  email: "客户邮件回复",
  signed: "客户签字 / 盖章回传",
  chat: "聊天记录",
  file: "附件证据",
  note: "文字说明",
};

/** 历史快照在下拉框里的哨兵值：快照对应的抬头已被删除时仍可展示 */
const SNAPSHOT_LETTERHEAD = "__snapshot__";

const APPROVAL_BADGE: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "待提交", tone: "muted" },
  pending: { label: "待审批", tone: "warn" },
  approved: { label: "已通过", tone: "ok" },
  rejected: { label: "已驳回", tone: "error" },
};

const APPROVAL_ACTION_LABEL: Record<string, string> = {
  submit: "提交审批",
  withdraw: "撤回审批",
  approve: "审批通过",
  reject: "驳回",
  reset: "审批重置",
};

/** 本单据客户信息初值（六字段，未填写为空串） */
function emptyCustomerInfo(): QuoteCustomerInfo {
  return { companyName: "", address: "", country: "", contactName: "", email: "", phone: "" };
}

/** 本单据客户信息空字段回退到当前客户 / 联系人档案 */
function fillCustomerFallback(
  base: QuoteCustomerInfo,
  accountName: string,
  contact: QuoteContactOption | undefined,
): QuoteCustomerInfo {
  return {
    companyName: base.companyName || accountName,
    address: base.address,
    country: base.country,
    contactName: base.contactName || contact?.name || "",
    email: base.email || contact?.email || "",
    phone: base.phone,
  };
}

function formatDateTime(value: string): string {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleString("zh-CN", { hour12: false });
}

interface EditableItem {
  id?: string;
  productId: string;
  productCode: string;
  customerSku: string;
  hsCode: string;
  nameCn: string;
  nameEn: string;
  specCn: string;
  model: string;
  material: string;
  brand: string;
  leadTime: string;
  moq: string;
  cartonSpec: string;
  unit: string;
  color: string;
  moqQty: string;
  priceTiers: QuotePriceTier[];
  packagingType: string;
  packagingNote: string;
  unitPrice: string;
  qty: string;
  packQty: string;
  packUnit: string;
  cartonQty: string;
  cartonUnit: string;
  grossWeight: string;
  netWeight: string;
  length: string;
  width: string;
  height: string;
  volume: string;
  profitRate: string;
  imageKey: string;
  remark: string;
}

interface HeaderState {
  quoteDate: string;
  validUntil: string;
  accountId: string;
  contactId: string;
  salesUserId: string;
  inquiryRef: string;
  exporter: string;
  brand: string;
  currency: string;
  fxRate: string;
  internalFxRate: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  portLoading: string;
  portDestination: string;
  bankAccount: string;
  bankName: string;
  remark: string;
  additionalLabel: string;
  additionalAmount: string;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function emptyHeader(): HeaderState {
  return {
    quoteDate: today(),
    validUntil: "",
    accountId: "",
    contactId: "",
    salesUserId: "",
    inquiryRef: "",
    exporter: "",
    brand: "",
    currency: "USD",
    fxRate: "",
    internalFxRate: "",
    priceTerm: "FOB",
    priceTermNote: "",
    paymentTerm: "",
    portLoading: "",
    portDestination: "",
    bankAccount: "",
    bankName: "",
    remark: "",
    additionalLabel: "",
    additionalAmount: "",
  };
}

function emptyItem(): EditableItem {
  return {
    productId: "",
    productCode: "",
    customerSku: "",
    hsCode: "",
    nameCn: "",
    nameEn: "",
    specCn: "",
    model: "",
    material: "",
    brand: "",
    leadTime: "",
    moq: "",
    cartonSpec: "",
    unit: "",
    color: "",
    moqQty: "",
    priceTiers: [{ ...EMPTY_QUOTE_TIER }],
    packagingType: "",
    packagingNote: "",
    unitPrice: "",
    qty: "",
    packQty: "",
    packUnit: "",
    cartonQty: "",
    cartonUnit: "",
    grossWeight: "",
    netWeight: "",
    length: "",
    width: "",
    height: "",
    volume: "",
    profitRate: "",
    imageKey: "",
    remark: "",
  };
}

function toEditable(detail: QuoteDetail): EditableItem[] {
  return detail.items.map((item) => ({
    id: item.id,
    productId: item.productId,
    productCode: item.productCode,
    customerSku: item.customerSku,
    hsCode: item.hsCode,
    nameCn: item.nameCn,
    nameEn: item.nameEn,
    specCn: item.specCn,
    model: item.model,
    material: item.material,
    brand: item.brand,
    leadTime: item.leadTime,
    moq: item.moq,
    cartonSpec: item.cartonSpec,
    unit: item.unit,
    color: item.color,
    // 数量 / MOQ / 包装等非金额数值按录入值原样展示（不补 .000）；单价保留 2 位小数
    moqQty: formatInputNumber(item.moqQty),
    priceTiers:
      item.priceTiers.length > 0
        ? item.priceTiers.map((tier) => ({
            minQty: formatInputNumber(tier.minQty),
            maxQty: formatInputNumber(tier.maxQty),
            unitPrice: formatMoneyInput(tier.unitPrice),
          }))
        : item.unitPrice
          ? [
              {
                minQty: formatInputNumber(item.moqQty || item.qty || "1"),
                maxQty: "",
                unitPrice: formatMoneyInput(item.unitPrice),
              },
            ]
          : [{ ...EMPTY_QUOTE_TIER }],
    packagingType: item.packagingType,
    packagingNote: item.packagingNote,
    unitPrice: formatMoneyInput(item.unitPrice),
    qty: formatInputNumber(item.qty),
    packQty: formatInputNumber(item.packQty),
    packUnit: item.packUnit,
    cartonQty: formatInputNumber(item.cartonQty),
    cartonUnit: item.cartonUnit,
    grossWeight: formatInputNumber(item.grossWeight),
    netWeight: formatInputNumber(item.netWeight),
    length: formatInputNumber(item.length),
    width: formatInputNumber(item.width),
    height: formatInputNumber(item.height),
    volume: formatInputNumber(item.volume),
    profitRate: formatInputNumber(item.profitRate),
    imageKey: item.imageKey,
    remark: item.remark,
  }));
}

/** 内部参考金额：阶梯报价按 MOQ × 首档价；旧明细回退单价 × 数量 */
function lineAmount(item: EditableItem): number {
  const hasTiers = item.priceTiers.some((tier) => tier.minQty || tier.unitPrice);
  const price = Number(hasTiers ? firstTierPrice(item.priceTiers, item.unitPrice) : item.unitPrice);
  const qty = Number(hasTiers ? item.moqQty || item.priceTiers[0]?.minQty : item.qty);
  if (!Number.isFinite(price) || !Number.isFinite(qty)) {
    return 0;
  }
  return Math.round(price * qty * 100) / 100;
}

/** 脏检查指纹：表头、明细、本单据客户信息、抬头的对外联系方式 */
function draftSignature(
  header: HeaderState,
  items: EditableItem[],
  customerInfo: QuoteCustomerInfo,
  letterheadId: string,
  contactUserId: string,
): string {
  return JSON.stringify({ header, items, customerInfo, letterheadId, contactUserId });
}

/** 拆一行 CSV / TSV，支持双引号包裹的逗号 */
function splitLine(line: string): string[] {
  if (line.includes("\t")) {
    return line.split("\t").map((cell) => cell.trim().replace(/^"|"$/g, ""));
  }
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of line) {
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

const IMPORT_COLUMNS = [
  "产品代码",
  "客户方货号",
  "海关代码",
  "英文品名",
  "规格",
  "单位",
  "单价",
  "数量",
  "备注",
];

export function QuoteEditorDrawer({
  open,
  quoteId,
  canPrice,
  canFx,
  currentUserName = "",
  currentUserLevel = "",
  currentUserId = "",
}: {
  open: boolean;
  quoteId: string | null;
  canPrice: boolean;
  canFx: boolean;
  /** 当前登录用户姓名：用于判断提交人是否本人（服务端仍会再校验） */
  currentUserName?: string;
  /** 当前登录用户等级 L1/L2/L3：用于展示审批 / 撤回入口 */
  currentUserLevel?: string;
  /** 当前登录用户 id：用于默认把「对外联系方式」选中本人 */
  currentUserId?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const [loadingError, setLoadingError] = useState("");
  const [notice, setNotice] = useState("");
  const [header, setHeader] = useState<HeaderState>(emptyHeader);
  const [items, setItems] = useState<EditableItem[]>([emptyItem()]);
  const [options, setOptions] = useState<QuoteFormOptions>({
    accounts: [],
    members: [],
    dictionaries: EMPTY_DICTIONARIES,
  });
  const [contacts, setContacts] = useState<QuoteContactOption[]>([]);
  const [showExtra, setShowExtra] = useState(false);
  const [expandedTier, setExpandedTier] = useState<number | null>(null);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [productKeyword, setProductKeyword] = useState("");
  const [productResults, setProductResults] = useState<QuoteProductOption[]>([]);
  const [productSearching, setProductSearching] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState("");
  const [detail, setDetail] = useState<QuoteDetail | null>(null);
  const [documents, setDocuments] = useState<QuoteDocumentItem[]>([]);
  const [confirmations, setConfirmations] = useState<QuoteConfirmationItem[]>([]);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [letterheadOptions, setLetterheadOptions] = useState<QuoteLetterheadOption[]>([]);
  const [defaultLetterheadId, setDefaultLetterheadId] = useState<string | null>(null);
  const [letterheadLoading, setLetterheadLoading] = useState(false);
  const [selectedLetterheadId, setSelectedLetterheadId] = useState("");
  const [contactMembers, setContactMembers] = useState<QuoteContactMemberOption[]>([]);
  const [contactKeyword, setContactKeyword] = useState("");
  const [selectedContactUserId, setSelectedContactUserId] = useState("");
  const [customerInfo, setCustomerInfo] = useState<QuoteCustomerInfo>(emptyCustomerInfo);
  const [customerTouched, setCustomerTouched] = useState(false);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [discardOpen, setDiscardOpen] = useState(false);
  /** 点击提交审批后开启：含中文的对外字段显示错误高亮，改为英文后自动消失 */
  const [outwardCheckArmed, setOutwardCheckArmed] = useState(false);
  const baselineRef = useRef("");

  // 打开时重置并按需加载详情；关闭不保留上一次的编辑内容
  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setNotice("");
    setLoadingError("");
    setShowExtra(false);
    setProductKeyword("");
    setProductResults([]);
    setImportText("");
    setImportError("");
    setImportOpen(false);
    setProductPickerOpen(false);
    setRejectOpen(false);
    setRejectReason("");
    setDiscardOpen(false);
    setCustomerTouched(false);
    setContactKeyword("");
    setSelectedContactUserId("");
    setLoading(true);
    setLetterheadLoading(true);

    (async () => {
      try {
        const [formOptions, letterheadData, quoteDetail, contactMemberList] = await Promise.all([
          loadQuoteFormOptions(),
          loadQuoteLetterheads().catch(() => ({ letterheads: [], defaultId: null })),
          quoteId ? loadQuoteDetail(quoteId) : Promise.resolve(null),
          loadQuoteContactMembers().catch(() => [] as QuoteContactMemberOption[]),
        ]);
        if (cancelled) {
          return;
        }
        setOptions(formOptions);
        const letterheadList = letterheadData.letterheads;
        const firstActive = letterheadList.find((item) => item.status === "active") ?? null;
        const fallbackLetterheadId = letterheadData.defaultId ?? firstActive?.id ?? "";
        setLetterheadOptions(letterheadList);
        setDefaultLetterheadId(letterheadData.defaultId);
        setContactMembers(contactMemberList);

        if (quoteId) {
          if (!quoteDetail) {
            setLoadingError("报价单不存在或你无权查看");
            setDetail(null);
            setLoading(false);
            return;
          }
          setDetail(quoteDetail);
          setDocuments(quoteDetail.documents);
          setConfirmations(quoteDetail.confirmations);
          const nextHeader: HeaderState = {
            quoteDate: quoteDetail.quoteDate,
            validUntil: quoteDetail.validUntil,
            accountId: quoteDetail.accountId,
            contactId: quoteDetail.contactId,
            salesUserId: quoteDetail.salesUserId,
            inquiryRef: quoteDetail.inquiryRef,
            exporter: quoteDetail.exporter,
            brand: quoteDetail.brand,
            currency: quoteDetail.currency,
            fxRate: formatInputNumber(quoteDetail.fxRate),
            internalFxRate: formatInputNumber(quoteDetail.internalFxRate),
            priceTerm: quoteDetail.priceTerm,
            priceTermNote: quoteDetail.priceTermNote,
            paymentTerm: quoteDetail.paymentTerm,
            portLoading: quoteDetail.portLoading,
            portDestination: quoteDetail.portDestination,
            bankAccount: quoteDetail.bankAccount,
            bankName: quoteDetail.bankName,
            remark: quoteDetail.remark,
            additionalLabel: quoteDetail.additionalLabel,
            additionalAmount: formatMoneyInput(quoteDetail.additionalAmount),
          };
          const nextItems = quoteDetail.items.length > 0 ? toEditable(quoteDetail) : [emptyItem()];
          setHeader(nextHeader);
          setItems(nextItems);
          const contactList = await loadQuoteContacts(quoteDetail.accountId).catch(() => []);
          if (cancelled) {
            return;
          }
          setContacts(contactList);

          // 客户信息：本单据值优先，空字段回退当前客户 / 联系人档案
          const account = formOptions.accounts.find((item) => item.id === quoteDetail.accountId);
          const contact = contactList.find((item) => item.id === quoteDetail.contactId);
          const nextCustomer = fillCustomerFallback(
            quoteDetail.customerInfo,
            account?.companyNameEn || account?.name || "",
            contact,
          );
          setCustomerInfo(nextCustomer);

          // 抬头：优先已保存的来源抬头；来源已删除时展示「历史快照」
          const sourceId = quoteDetail.letterhead.sourceId ?? "";
          const sourceExists =
            Boolean(sourceId) && letterheadList.some((item) => item.id === sourceId);
          const nextLetterheadId = sourceExists
            ? sourceId
            : quoteDetail.letterhead.snapshot
              ? SNAPSHOT_LETTERHEAD
              : fallbackLetterheadId;
          setSelectedLetterheadId(nextLetterheadId);

          // 对外联系方式：优先已固化的成员，其次本人，最后回退第一个可选项
          const snapshotContactId = quoteDetail.letterhead.snapshot?.contactUserId ?? "";
          const nextContactId =
            [snapshotContactId, currentUserId, contactMemberList[0]?.id ?? ""].find(
              (id) => Boolean(id) && contactMemberList.some((member) => member.id === id),
            ) ?? "";
          setSelectedContactUserId(nextContactId);

          baselineRef.current = draftSignature(
            nextHeader,
            nextItems,
            nextCustomer,
            nextLetterheadId,
            nextContactId,
          );
        } else {
          setDetail(null);
          setDocuments([]);
          setConfirmations([]);
          const nextHeader = emptyHeader();
          const nextItems = [emptyItem()];
          const nextCustomer = emptyCustomerInfo();
          setHeader(nextHeader);
          setItems(nextItems);
          setContacts([]);
          setCustomerInfo(nextCustomer);
          setSelectedLetterheadId(fallbackLetterheadId);
          // L3 / L2 默认选中本人；L1 默认本人（不存在时回退第一个可选项）
          const nextContactId =
            [currentUserId, contactMemberList[0]?.id ?? ""].find(
              (id) => Boolean(id) && contactMemberList.some((member) => member.id === id),
            ) ?? "";
          setSelectedContactUserId(nextContactId);
          baselineRef.current = draftSignature(
            nextHeader,
            nextItems,
            nextCustomer,
            fallbackLetterheadId,
            nextContactId,
          );
        }
      } catch (error) {
        if (!cancelled) {
          setLoadingError(error instanceof Error ? error.message : "加载报价失败");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          setLetterheadLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, quoteId]);

  // 抽屉模式的锁滚动与 Esc 关闭由共享 Drawer/Overlay 统一处理（整页模式不锁滚动）

  const total = useMemo(
    () => Math.round(items.reduce((sum, item) => sum + lineAmount(item), 0) * 100) / 100,
    [items],
  );

  // 当前值与初始值比较，得出是否有未保存改动
  const dirtySignature = useMemo(
    () => draftSignature(header, items, customerInfo, selectedLetterheadId, selectedContactUserId),
    [header, items, customerInfo, selectedLetterheadId, selectedContactUserId],
  );
  const dirty =
    !loading && !loadingError && baselineRef.current !== "" && baselineRef.current !== dirtySignature;

  // 整页模式：表单有改动且未保存时拦截浏览器关闭 / 刷新
  useEffect(() => {
    if (!dirty) {
      return;
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  // 审批状态实时同步：审批中或保存中跳过；其他审批人操作后自动刷新状态徽标
  useEffect(() => {
    if (!open || !detail?.id || loading) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || approvalBusy || pending) {
        return;
      }
      void reloadDetail();
    }, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, detail?.id, loading, approvalBusy, pending]);

  function requestClose() {
    if (pending) {
      return;
    }
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    router.push("/crm/quotes");
  }

  function updateItem(index: number, patch: Partial<EditableItem>) {
    setItems((current) =>
      current.map((item, rowIndex) => (rowIndex === index ? { ...item, ...patch } : item)),
    );
  }

  function updateTier(itemIndex: number, tierIndex: number, patch: Partial<QuotePriceTier>) {
    setItems((current) =>
      current.map((item, rowIndex) => {
        if (rowIndex !== itemIndex) {
          return item;
        }
        const nextTiers = item.priceTiers.map((tier, index) =>
          index === tierIndex ? { ...tier, ...patch } : tier,
        );
        const next: EditableItem = { ...item, priceTiers: nextTiers };
        if (tierIndex === 0 && patch.minQty !== undefined) {
          if (!item.moqQty || item.moqQty === item.priceTiers[0]?.minQty) {
            next.moqQty = patch.minQty;
          }
        }
        return next;
      }),
    );
  }

  function addTier(itemIndex: number) {
    setItems((current) =>
      current.map((item, rowIndex) => {
        if (rowIndex !== itemIndex) {
          return item;
        }
        const last = item.priceTiers[item.priceTiers.length - 1];
        const nextMin = last?.maxQty
          ? String(Number(last.maxQty) + 1)
          : "";
        return {
          ...item,
          priceTiers: [...item.priceTiers, { ...EMPTY_QUOTE_TIER, minQty: nextMin }],
        };
      }),
    );
  }

  function removeTier(itemIndex: number, tierIndex: number) {
    setItems((current) =>
      current.map((item, rowIndex) => {
        if (rowIndex !== itemIndex) {
          return item;
        }
        const nextTiers = item.priceTiers.filter((_, index) => index !== tierIndex);
        return {
          ...item,
          priceTiers: nextTiers.length > 0 ? nextTiers : [{ ...EMPTY_QUOTE_TIER }],
        };
      }),
    );
  }

  function moveItem(index: number, target: number) {
    setItems((current) => {
      if (target < 0 || target >= current.length) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  async function changeAccount(accountId: string) {
    setHeader((current) => ({ ...current, accountId, contactId: "" }));
    const account = options.accounts.find((item) => item.id === accountId);
    // 对外客户名优先用「客户名字」，为空时回退客户名称
    const accountOutwardName = account?.companyNameEn || account?.name || "";
    if (accountOutwardName) {
      setCustomerInfo((current) => ({ ...current, companyName: accountOutwardName }));
    }
    if (customerTouched) {
      toast("已按新客户更新客户信息，可在本单据内继续修改", "info");
    }
    if (!accountId) {
      setContacts([]);
      return;
    }
    try {
      setContacts(await loadQuoteContacts(accountId));
    } catch {
      setContacts([]);
    }
  }

  function changeContact(contactId: string) {
    setHeader((current) => ({ ...current, contactId }));
    const contact = contacts.find((item) => item.id === contactId);
    if (!contact) {
      return;
    }
    setCustomerInfo((current) => ({
      ...current,
      contactName: contact.name,
      email: contact.email || current.email,
    }));
    if (customerTouched) {
      toast("已按新联系人更新客户信息，可在本单据内继续修改", "info");
    }
  }

  function updateCustomer(patch: Partial<QuoteCustomerInfo>) {
    setCustomerTouched(true);
    setCustomerInfo((current) => ({ ...current, ...patch }));
  }

  /** 审批动作完成后重新拉取详情，刷新状态徽标与审批历史 */
  async function reloadDetail(): Promise<void> {
    if (!detail?.id) {
      return;
    }
    const next = await loadQuoteDetail(detail.id).catch(() => null);
    if (next) {
      setDetail(next);
      setDocuments(next.documents);
      setConfirmations(next.confirmations);
    }
  }

  function runApproval(action: "submit" | "withdraw" | "approve" | "reject", note = "") {
    if (!detail?.id || approvalBusy) {
      return;
    }
    if (action === "submit") {
      // 对外英文报价单字段不允许含中文：前端先拦一次，服务端提交接口会再校验库内数据
      if (outwardIssues.length > 0) {
        setOutwardCheckArmed(true);
        toast(outwardChineseMessage(outwardIssues), "error");
        focusOutwardIssue(outwardIssues[0].key);
        return;
      }
      setOutwardCheckArmed(false);
    }
    setApprovalBusy(true);
    (async () => {
      try {
        const result =
          action === "submit"
            ? await submitQuoteForApproval(detail.id)
            : action === "withdraw"
              ? await withdrawQuoteApproval(detail.id)
              : await decideQuoteApproval(detail.id, action === "approve", note);
        toast(result.message, result.ok ? "success" : "error");
        if (action === "submit" && !result.ok && result.message.includes("对外英文内容包含中文")) {
          // 服务端命中的中文与本地状态一致：打开高亮并聚焦首个出错字段
          setOutwardCheckArmed(true);
          if (outwardIssues[0]) {
            focusOutwardIssue(outwardIssues[0].key);
          }
        }
        if (result.ok) {
          setRejectOpen(false);
          await reloadDetail();
          router.refresh();
        }
      } catch (error) {
        toast(error instanceof Error ? error.message : "审批操作失败", "error");
      } finally {
        setApprovalBusy(false);
      }
    })();
  }

  async function searchProducts() {
    setProductSearching(true);
    try {
      setProductResults(await searchQuoteProducts(productKeyword));
    } catch (error) {
      toast(error instanceof Error ? error.message : "产品搜索失败", "error");
      setProductResults([]);
    } finally {
      setProductSearching(false);
    }
  }

  function appendProduct(product: QuoteProductOption) {
    const next = emptyItem();
    next.productId = product.id;
    next.productCode = product.code;
    next.nameEn = product.name;
    next.specCn = product.specCn;
    next.unit = product.unit;
    next.hsCode = product.hsCode;
    next.unitPrice = formatMoneyInput(product.refPrice);
    next.priceTiers = [{ ...EMPTY_QUOTE_TIER, unitPrice: formatMoneyInput(product.refPrice) }];
    next.packQty = formatInputNumber(product.packQty);
    next.packUnit = product.packUnit;
    next.grossWeight = formatInputNumber(product.cartonGross);
    next.volume = formatInputNumber(product.volume);
    next.imageKey = product.imageKey;
    setItems((current) => {
      const blank = current.length === 1 && !current[0].productCode && !current[0].nameEn;
      return blank ? [next] : [...current, next];
    });
  }

  function importRows() {
    const lines = importText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      setImportError("请先粘贴或导入表格内容");
      return;
    }
    const parsed: EditableItem[] = [];
    let skipped = 0;
    for (const line of lines) {
      const cells = splitLine(line);
      const [productCode, customerSku, hsCode, nameEn, specCn, unit, unitPrice, qty, remark] =
        cells;
      if (!unitPrice || !Number.isFinite(Number(unitPrice))) {
        skipped += 1;
        continue;
      }
      const minQty = qty && Number.isFinite(Number(qty)) ? qty : "";
      parsed.push({
        ...emptyItem(),
        productCode: productCode ?? "",
        customerSku: customerSku ?? "",
        hsCode: hsCode ?? "",
        nameEn: nameEn ?? "",
        specCn: specCn ?? "",
        model: "",
        material: "",
        brand: "",
        leadTime: "",
        moq: minQty && unit ? `${minQty} ${unit}` : "",
        cartonSpec: "",
        unit: unit ?? "",
        color: "",
        moqQty: minQty,
        priceTiers: [{ ...EMPTY_QUOTE_TIER, minQty, unitPrice }],
        packagingType: "",
        packagingNote: "",
        unitPrice,
        qty: minQty,
        remark: remark ?? "",
      });
    }
    if (parsed.length === 0) {
      setImportError("没有识别到有效行：每行至少需要「单价」；数量列会作为第一档 MOQ");
      return;
    }
    setItems((current) => {
      const blank = current.length === 1 && !current[0].productCode && !current[0].nameEn;
      return blank ? parsed : [...current, ...parsed];
    });
    setImportOpen(false);
    setImportText("");
    setImportError("");
    toast(`已导入 ${parsed.length} 条明细${skipped > 0 ? `，跳过 ${skipped} 条` : ""}`);
  }

  async function uploadDocument(file: File) {
    if (!detail?.id) {
      return;
    }
    setDocumentBusy(true);
    try {
      const form = new FormData();
      form.set("quoteId", detail.id);
      form.set("file", file);
      const response = await fetch("/api/crm/quotes/documents/upload", {
        method: "POST",
        body: form,
      });
      const payload = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || payload.message || "上传失败");
      }
      toast(payload.message || "文档已上传");
      setDocuments(await loadQuoteDocuments(detail.id));
    } catch (error) {
      toast(error instanceof Error ? error.message : "上传失败", "error");
    } finally {
      setDocumentBusy(false);
    }
  }

  async function removeDocument(documentId: string) {
    if (!detail?.id) {
      return;
    }
    setDocumentBusy(true);
    try {
      const result = await deleteQuoteDocument(documentId);
      if (!result.ok) {
        throw new Error(result.message);
      }
      toast(result.message);
      setDocuments(await loadQuoteDocuments(detail.id));
    } catch (error) {
      toast(error instanceof Error ? error.message : "删除失败", "error");
    } finally {
      setDocumentBusy(false);
    }
  }

  function submit() {
    setNotice("");
    if (!header.accountId) {
      setNotice("请选择客户");
      return;
    }
    const filled = items.filter(
      (item) =>
        item.productCode.trim() ||
        item.nameEn.trim() ||
        item.unitPrice.trim() ||
        item.priceTiers.some((tier) => tier.minQty.trim() || tier.unitPrice.trim()),
    );
    if (filled.length === 0) {
      setNotice("请至少添加一条产品明细");
      return;
    }
    for (const [index, item] of filled.entries()) {
      const hasTiers = item.priceTiers.some((tier) => tier.minQty.trim() || tier.unitPrice.trim());
      if (hasTiers) {
        const moqQty = item.moqQty.trim() || item.priceTiers[0]?.minQty.trim() || "";
        const tierError = validateQuoteTiers(item.priceTiers, { moqQty });
        if (tierError) {
          setNotice(`第 ${index + 1} 行：${tierError}`);
          return;
        }
      } else if (!item.unitPrice.trim() || !item.qty.trim()) {
        setNotice(`第 ${index + 1} 行需要填写阶梯报价，或填写旧版单价与数量`);
        return;
      }
    }
    const payload = {
      id: detail?.id,
      ...header,
      // 历史快照对应的抬头已被删除时传空，由服务端回退组织默认抬头
      letterheadId: selectedLetterheadId === SNAPSHOT_LETTERHEAD ? "" : selectedLetterheadId,
      contactUserId: selectedContactUserId,
      customerInfo,
      items: filled.map<QuoteItemInput>((item) => ({
        id: item.id,
        productId: item.productId,
        productCode: item.productCode,
        customerSku: item.customerSku,
        hsCode: item.hsCode,
        nameCn: item.nameCn,
        nameEn: item.nameEn,
        specCn: item.specCn,
        model: item.model,
        material: item.material,
        brand: item.brand,
        leadTime: item.leadTime,
        moq: item.moq,
        cartonSpec: item.cartonSpec,
        unit: item.unit,
        color: item.color,
        moqQty: item.moqQty || item.priceTiers[0]?.minQty || "",
        priceTiers: item.priceTiers.filter((tier) => tier.minQty.trim() || tier.unitPrice.trim()),
        packagingType: item.packagingType,
        packagingNote: item.packagingNote,
        unitPrice: item.unitPrice,
        qty: item.qty,
        packQty: item.packQty,
        packUnit: item.packUnit,
        cartonQty: item.cartonQty,
        cartonUnit: item.cartonUnit,
        grossWeight: item.grossWeight,
        netWeight: item.netWeight,
        length: item.length,
        width: item.width,
        height: item.height,
        volume: item.volume,
        profitRate: canPrice ? item.profitRate : "",
        imageKey: item.imageKey,
        remark: item.remark,
      })),
    };

    startTransition(async () => {
      const result = await saveQuote(payload);
      if (!result.ok) {
        setNotice(result.message);
        toast(result.message, "error");
        return;
      }
      const resetNote = result.approvalReset
        ? "；报价内容已变更，审批状态已重置，请重新提交审批后再发送"
        : "";
      toast(`${result.message}${resetNote}`);
      const savedId = result.quoteId ?? detail?.id ?? "";
      baselineRef.current = dirtySignature;
      if (!detail?.id && savedId) {
        router.replace(`/crm/quotes/${savedId}/edit`);
        return;
      }
      if (savedId) {
        const next = await loadQuoteDetail(savedId).catch(() => null);
        if (next) {
          setDetail(next);
          setDocuments(next.documents);
          setConfirmations(next.confirmations);
        }
      }
      router.refresh();
    });
  }

  // 对外英文内容实时检测：提交审批被拦截时按 key 高亮对应输入框
  const outwardIssues = useMemo(
    () =>
      collectOutwardChineseIssues(
        {
          priceTermNote: header.priceTermNote,
          paymentTerm: header.paymentTerm,
          portLoading: header.portLoading,
          portDestination: header.portDestination,
          remark: header.remark,
        },
        items.map((item, index) => ({
          lineNo: index + 1,
          nameEn: item.nameEn,
          nameCn: item.nameCn,
          specCn: item.specCn,
          material: item.material,
          cartonSpec: item.cartonSpec,
          leadTime: item.leadTime,
          remark: item.remark,
        })),
        { address: customerInfo.address, country: customerInfo.country },
      ),
    [header, items, customerInfo],
  );
  const outwardIssueKeys = useMemo(
    () => new Set(outwardIssues.map((issue) => issue.key)),
    [outwardIssues],
  );
  const hasOutwardIssue = (key: string) => outwardCheckArmed && outwardIssueKeys.has(key);

  // 全部改成英文后自动撤销错误态
  useEffect(() => {
    if (outwardCheckArmed && outwardIssues.length === 0) {
      setOutwardCheckArmed(false);
    }
  }, [outwardCheckArmed, outwardIssues.length]);

  /** 滚动并聚焦到第一个出错字段（非阻塞，不打断当前页面） */
  function focusOutwardIssue(key: string) {
    window.requestAnimationFrame(() => {
      const element = document.querySelector<HTMLElement>(`[data-outward-field="${key}"]`);
      if (!element) {
        return;
      }
      element.scrollIntoView({ behavior: "smooth", block: "center" });
      element.focus({ preventScroll: true });
    });
  }

  if (!open) {
    return null;
  }

  /** 表格单元格：紧凑尺寸 + 行内编辑外观，配色与状态取自统一控件变量 */
  const cellInput =
    "ui-control ui-control-sm ui-control-inline h-auto w-full py-1";
  const outwardErrorField =
    "!border-rose-400 !bg-rose-50/60 ring-2 ring-rose-300/60 focus:!border-rose-500 focus:ring-rose-300/70";
  /** 可搜索下拉没有 input 可挂错误类，改为覆盖内部触发按钮的描边与底色 */
  const outwardErrorSelect = "[&_button]:!border-rose-400 [&_button]:!bg-rose-50/60";
  const outwardErrorCell = "!bg-rose-50/70 ring-1 ring-inset ring-rose-400";
  const th =
    "whitespace-nowrap border-b border-black/[0.06] bg-white px-2 py-2 text-left text-[11px] font-semibold text-zinc-500";

  /** 字典下拉：超过 10 个选项才用可搜索下拉，否则普通下拉；历史值保留为可选项 */
  function renderDictionaryField({
    value,
    onChange,
    options,
    label,
    emptyText,
    allowEmpty = false,
    invalidKey,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: QuoteDictionaryOption[];
    label: string;
    emptyText: string;
    allowEmpty?: boolean;
    invalidKey?: string;
  }) {
    const invalid = invalidKey ? hasOutwardIssue(invalidKey) : false;
    if (options.length > SEARCHABLE_DICTIONARY_MIN) {
      return (
        <SearchableSelect
          className={`w-full ${invalid ? outwardErrorSelect : ""}`}
          ariaLabel={label}
          placeholder={`搜索或选择${label}`}
          searchPlaceholder={`搜索${label}`}
          emptyOptionsText={emptyText}
          emptyOptionLabel={allowEmpty ? "不指定" : undefined}
          value={value}
          onValueChange={onChange}
          options={options}
        />
      );
    }
    const history =
      value && !options.some((option) => option.value === value)
        ? [{ value, label: `${value}（历史值）` }]
        : [];
    return (
      <Select
        field
        className={`w-full ${invalid ? outwardErrorField : ""}`}
        value={value}
        onValueChange={onChange}
        options={[
          ...(allowEmpty ? [{ value: "", label: "不指定" }] : []),
          ...options,
          ...history,
        ]}
      />
    );
  }

  // 审批状态与可用入口（服务端仍会再次校验身份与等级）
  const approvalStatus = detail?.approvalStatus ?? "draft";
  const approvalBadge = APPROVAL_BADGE[approvalStatus] ?? APPROVAL_BADGE.draft;
  const requiredApproverLevel =
    detail?.submittedLevel === "L3" ? "L2" : detail?.submittedLevel === "L2" ? "L1" : "";
  const isSubmitter = Boolean(
    detail?.submittedByName && currentUserName && detail.submittedByName === currentUserName,
  );
  const canSubmitApproval =
    Boolean(detail) && (approvalStatus === "draft" || approvalStatus === "rejected");
  const canWithdrawApproval =
    approvalStatus === "pending" && (isSubmitter || currentUserLevel === "L1");
  const canDecideApproval =
    approvalStatus === "pending" &&
    Boolean(requiredApproverLevel) &&
    currentUserLevel === requiredApproverLevel &&
    !isSubmitter;

  // 信纸预览：历史快照优先，其次当前下拉选中的抬头；对外联系方式实时取所选成员
  const snapshot = detail?.letterhead.snapshot ?? null;
  const selectedLetterhead =
    letterheadOptions.find((item) => item.id === selectedLetterheadId) ?? null;
  const selectedContact = contactMembers.find((item) => item.id === selectedContactUserId) ?? null;
  const previewContact = selectedContact
    ? {
        contactName: selectedContact.name,
        contactEmail: selectedContact.email,
        contactPhone: selectedContact.phone,
      }
    : {
        contactName: snapshot?.contactName ?? "",
        contactEmail: snapshot?.contactEmail ?? "",
        contactPhone: snapshot?.contactPhone ?? "",
      };
  const previewLetterhead =
    selectedLetterheadId === SNAPSHOT_LETTERHEAD && snapshot
      ? {
          companyName: snapshot.companyName,
          address: snapshot.address,
          website: snapshot.website,
          logoKey: snapshot.logoKey,
          ...previewContact,
        }
      : selectedLetterhead
        ? {
            companyName: selectedLetterhead.companyName,
            address: selectedLetterhead.address,
            website: selectedLetterhead.website,
            logoKey: selectedLetterhead.logoKey,
            ...previewContact,
          }
        : null;
  const contactSelectOptions = contactMembers
    .filter((member) => {
      const keyword = currentUserLevel === "L1" ? contactKeyword.trim().toLowerCase() : "";
      if (!keyword) {
        return true;
      }
      return (
        member.name.toLowerCase().includes(keyword) ||
        member.email.toLowerCase().includes(keyword) ||
        member.departmentName.toLowerCase().includes(keyword)
      );
    })
    .map((member) => ({
      value: member.id,
      label: `${member.name}${member.email ? ` · ${member.email}` : ""}${
        member.phone ? ` · ${member.phone}` : ""
      }`,
    }));
  if (selectedContactUserId && !contactSelectOptions.some((item) => item.value === selectedContactUserId)) {
    if (selectedContact) {
      contactSelectOptions.unshift({
        value: selectedContact.id,
        label: `${selectedContact.name}${selectedContact.email ? ` · ${selectedContact.email}` : ""}`,
      });
    }
  }
  if (contactSelectOptions.length === 0) {
    contactSelectOptions.push({ value: "", label: "暂无可选成员" });
  }
  const previewItems = items
    .filter(
      (item) =>
        item.productCode.trim() ||
        item.nameEn.trim() ||
        item.unitPrice.trim() ||
        item.priceTiers.some((tier) => tier.minQty.trim() || tier.unitPrice.trim()),
    )
    .map((item, index) => ({
      lineNo: index + 1,
      productCode: item.productCode,
      customerSku: item.customerSku,
      model: item.model,
      hsCode: item.hsCode,
      nameEn: item.nameEn,
      nameCn: item.nameCn,
      specCn: item.specCn,
      cartonSpec: item.cartonSpec,
      leadTime: item.leadTime,
      qty: item.qty,
      unit: item.unit,
      color: item.color,
      moqQty: item.moqQty || item.priceTiers[0]?.minQty || "",
      priceTiers: item.priceTiers.filter((tier) => tier.minQty.trim() || tier.unitPrice.trim()),
      unitPrice: firstTierPrice(item.priceTiers, item.unitPrice),
      amount: lineAmount(item).toFixed(2),
    }));
  const letterheadSelectOptions = letterheadOptions.map((item) => ({
    value: item.id,
    label: `${item.name}${item.companyName ? ` · ${item.companyName}` : ""}${
      item.isDefault ? "（默认）" : ""
    }${item.status === "inactive" ? "（已停用）" : ""}`,
  }));
  if (snapshot && !letterheadOptions.some((item) => item.id === snapshot.letterheadId)) {
    letterheadSelectOptions.push({
      value: SNAPSHOT_LETTERHEAD,
      label: `历史快照 · ${snapshot.name || snapshot.companyName || "已删除抬头"}`,
    });
  }
  if (letterheadSelectOptions.length === 0) {
    letterheadSelectOptions.push({ value: "", label: "暂无可用抬头" });
  }
  const letterheadWarning =
    !quoteId && !letterheadLoading && (letterheadOptions.length === 0 || !defaultLetterheadId);

  // 整页模式顶部导出与发送入口：未保存先提示保存，未审批通过禁止发送
  const exportQuoteFile = (kind: "pdf" | "xlsx") => {
    const id = detail?.id ?? quoteId ?? "";
    if (!id) {
      toast("请先保存报价单后再导出", "error");
      return;
    }
    window.open(`/api/crm/quotes/${id}/export/${kind}`, "_blank", "noopener,noreferrer");
  };
  const canSendQuote = approvalStatus === "approved" || currentUserLevel === "L1";
  const openQuoteMailCompose = () => {
    const id = detail?.id ?? quoteId ?? "";
    if (!id) {
      toast("请先保存报价单后再发送报价邮件", "error");
      return;
    }
    // 未审批不可发送；L1 例外（服务端发送接口会再校验）
    if (!canSendQuote) {
      toast("报价单尚未通过审批，请先提交审批并通过后再发送（L1 可直接发送）", "error");
      return;
    }
    window.open(`/crm/mail/compose?quoteId=${id}`, "_blank", "noopener,noreferrer");
  };

  const pageHeader = (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-black/[0.05] pb-4">
      <div className="min-w-0">
        <Link
          href="/crm/quotes"
          onClick={(event) => {
            if (dirty) {
              event.preventDefault();
              setDiscardOpen(true);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-[12px] font-medium text-zinc-500 transition-colors hover:text-zinc-900"
        >
          <ArrowLeft className="h-4 w-4" />
          返回报价单列表
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
            {detail ? `编辑报价单 ${detail.code}` : quoteId ? "编辑报价单" : "新建报价单"}
          </h1>
          <span className={badge(approvalBadge.tone)}>{approvalBadge.label}</span>
        </div>
        <p className="mt-1 text-[12px] text-zinc-500">
          {detail
            ? `状态 ${detail.status} · 第 ${detail.revisionNo} 版；非草稿保存会自动留存历史版本`
            : "保存后生成报价单号；明细价格只对当前报价单生效，不回写产品档案"}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnGhost} onClick={() => exportQuoteFile("pdf")}>
          <Download className="h-3.5 w-3.5" />
          导出 PDF
        </button>
        <button type="button" className={btnGhost} onClick={() => exportQuoteFile("xlsx")}>
          <FileSpreadsheet className="h-3.5 w-3.5" />
          导出 Excel
        </button>
        <button
          type="button"
          className={`${btnBlue} ${canSendQuote ? "" : "cursor-not-allowed opacity-50"}`}
          aria-disabled={!canSendQuote}
          title={canSendQuote ? "打开写邮件页发送报价" : "未通过审批不可发送（L1 例外）"}
          onClick={openQuoteMailCompose}
        >
          <Send className="h-3.5 w-3.5" />
          发送报价邮件
        </button>
      </div>
    </header>
  );

  const footerActions = (
    <>
      <button type="button" className={btnGhost} onClick={requestClose} disabled={pending}>
        取消
      </button>
      <button
        type="button"
        className={btnBlue}
        onClick={submit}
        disabled={pending || loading || Boolean(loadingError) || approvalBusy}
      >
        {pending ? "保存中…" : "保存报价"}
      </button>
    </>
  );

  // 抽屉内嵌套的弹窗必须渲染在遮罩层内、面板之外（层级高于 z-editor 面板），
  // 整页模式下作为 Drawer 的兄弟节点渲染。
  const overlayModals = (
    <>
      <Modal
        open={productPickerOpen}
        title="从产品库选择"
        description="点击「添加」把产品带入明细，可连续添加多个"
        onClose={() => setProductPickerOpen(false)}
        footer={
          <button type="button" className={btnGhost} onClick={() => setProductPickerOpen(false)}>
            完成
          </button>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            className={`${input} max-w-md`}
            placeholder="产品代码 / 名称"
            value={productKeyword}
            onChange={(event) => setProductKeyword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void searchProducts();
              }
            }}
          />
          <button type="button" className={btnGhost} onClick={() => void searchProducts()}>
            <Search className="h-4 w-4" />
            搜索
          </button>
        </div>
        <div className="mt-3 max-h-[46vh] overflow-y-auto rounded-xl border border-black/[0.06]">
          {productSearching ? (
            <p className="px-4 py-6 text-center text-[12px] text-zinc-400">正在搜索…</p>
          ) : productResults.length === 0 ? (
            <p className="px-4 py-6 text-center text-[12px] text-zinc-400">
              没有匹配的产品，换个关键词再试。
            </p>
          ) : (
            <ul className="divide-y divide-black/[0.04]">
              {productResults.map((product) => (
                <li key={product.id} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-zinc-900">
                      {product.code} · {product.name}
                    </p>
                    <p className="truncate text-[11px] text-zinc-500">
                      {[product.specCn, product.unit, product.hsCode].filter(Boolean).join(" · ") || "—"}
                    </p>
                  </div>
                  <span className="shrink-0 text-[12px] tabular-nums text-zinc-600">
                    {product.refPrice ? `${product.currency} ${product.refPrice}` : "—"}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 rounded-lg bg-apple-blue px-2.5 py-1 text-[12px] font-medium text-white transition-colors hover:bg-apple-blue-hover"
                    onClick={() => appendProduct(product)}
                  >
                    添加
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>

      <Modal
        open={importOpen}
        title="批量导入明细"
        description="每行一条，支持制表符或逗号分隔；列顺序见下方说明"
        onClose={() => setImportOpen(false)}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={() => setImportOpen(false)}>
              取消
            </button>
            <button type="button" className={btnBlue} onClick={importRows}>
              导入
            </button>
          </>
        }
      >
        <p className="rounded-xl bg-apple-canvas px-3 py-2 text-[11px] leading-relaxed text-zinc-500">
          列顺序：{IMPORT_COLUMNS.join(" / ")}。单价与数量必填，其余可留空。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className={`${btnGhost} cursor-pointer`}>
            选择 CSV / TSV 文件
            <input
              type="file"
              accept=".csv,.tsv,.txt"
              className="hidden"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) {
                  return;
                }
                setImportText(await file.text());
                event.target.value = "";
              }}
            />
          </label>
          <span className="text-[11px] text-zinc-400">或直接在下方粘贴</span>
        </div>
        <textarea
          className={`${input} mt-3 min-h-[180px] resize-y font-mono text-[12px]`}
          placeholder={"P001\tS-100\t85183000\t蓝牙耳机\tBluetooth Earphone\t入耳式\tPCS\t3.50\t1000\t"}
          value={importText}
          onChange={(event) => {
            setImportText(event.target.value);
            setImportError("");
          }}
        />
        {importError ? <p className="mt-2 text-[12px] text-rose-600">{importError}</p> : null}
      </Modal>

      {/* 驳回：页内确认 + 必填原因，不使用原生阻塞弹窗 */}
      <ConfirmDialog
        open={rejectOpen}
        title="驳回报价单"
        description="驳回后报价单回到待提交状态，提交人可修改后重新提交。"
        confirmLabel="确认驳回"
        cancelLabel="取消"
        danger
        pending={approvalBusy}
        confirmDisabled={!rejectReason.trim()}
        onCancel={() => {
          if (!approvalBusy) {
            setRejectOpen(false);
          }
        }}
        onConfirm={() => runApproval("reject", rejectReason)}
      >
        <label className="mt-3 block">
          <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
            驳回原因 *
          </span>
          <textarea
            className={`${input} min-h-[88px] resize-y`}
            maxLength={500}
            value={rejectReason}
            placeholder="请填写驳回原因，提交人会在审批历史中看到"
            onChange={(event) => setRejectReason(event.target.value)}
          />
        </label>
      </ConfirmDialog>

      {/* 整页模式离开确认：放弃未保存的修改 */}
      <ConfirmDialog
        open={discardOpen}
        title="放弃未保存的修改"
        description="当前报价单有未保存的修改，返回列表后将丢失这些内容。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        danger
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          toast("已放弃未保存的修改", "info");
          router.push("/crm/quotes");
        }}
      />
    </>
  );

  return (
    <Drawer
      presentation="inline"
      header={pageHeader}
      onClose={requestClose}
      pending={pending}
      inlineClassName="mx-auto w-full max-w-[1560px] px-4 py-4"
      panelClassName="min-w-0"
      contentClassName="pt-4"
      footerClassName="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2.5 rounded-2xl border border-black/[0.06] bg-white/95 px-4 py-3 shadow-card backdrop-blur"
      footer={footerActions}
      overlayChildren={overlayModals}
    >
          {loading ? (
            <SkeletonGroup label="正在加载报价" className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-4">
                {Array.from({ length: 8 }).map((_, index) => (
                  <span key={index} className="h-9 rounded-xl bg-black/[0.05]" />
                ))}
              </div>
              <span className="block h-40 rounded-xl bg-black/[0.04]" />
            </SkeletonGroup>
          ) : loadingError ? (
            <p className="rounded-2xl bg-rose-50 px-4 py-3 text-[13px] text-rose-600">
              {loadingError}
            </p>
          ) : (
            <>
              {letterheadWarning ? (
                <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] leading-relaxed text-amber-700">
                  请先在组织架构-企业设置配置公司抬头，否则无法保存报价单。
                </div>
              ) : null}

              <section className="mb-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">审批状态</h3>
                  <span className={badge(approvalBadge.tone)}>{approvalBadge.label}</span>
                  {approvalStatus === "pending" ? (
                    <span className={meta}>
                      {requiredApproverLevel ? `等待 ${requiredApproverLevel} 审批` : "等待上级审批"}
                      {detail?.submittedByName ? ` · 提交人 ${detail.submittedByName}` : ""}
                    </span>
                  ) : null}
                  {approvalStatus === "approved" ? (
                    <span className={meta}>
                      {detail?.approvedByName ? `${detail.approvedByName} 已通过` : "审批已通过"}
                    </span>
                  ) : null}
                  {approvalStatus === "rejected" ? (
                    <span className="text-[11px] text-rose-600">
                      驳回原因：{detail?.rejectReason || "未填写"}
                    </span>
                  ) : null}
                  {!detail ? <span className={meta}>保存报价单后可提交审批</span> : null}
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {canSubmitApproval ? (
                      <button
                        type="button"
                        className={btnBlue}
                        disabled={approvalBusy}
                        onClick={() => runApproval("submit")}
                      >
                        <Send className="h-3.5 w-3.5" />
                        提交审批
                      </button>
                    ) : null}
                    {canWithdrawApproval ? (
                      <button
                        type="button"
                        className={btnGhost}
                        disabled={approvalBusy}
                        onClick={() => runApproval("withdraw")}
                      >
                        <Undo2 className="h-3.5 w-3.5" />
                        撤回审批
                      </button>
                    ) : null}
                    {canDecideApproval ? (
                      <>
                        <button
                          type="button"
                          className={btnBlue}
                          disabled={approvalBusy}
                          onClick={() => runApproval("approve")}
                        >
                          <Check className="h-3.5 w-3.5" />
                          通过
                        </button>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-4 py-2 text-[13px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:opacity-40"
                          disabled={approvalBusy}
                          onClick={() => {
                            setRejectReason("");
                            setRejectOpen(true);
                          }}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          驳回
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
                {detail ? (
                  <div className="px-4 py-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                      审批历史
                    </p>
                    {detail.approvalLogs.length === 0 ? (
                      <p className="mt-1 text-[12px] text-zinc-400">还没有审批记录。</p>
                    ) : (
                      <ul className="mt-2 space-y-2">
                        {detail.approvalLogs.map((log) => (
                          <li key={log.id} className="text-[12px] text-zinc-700">
                            <span className="font-medium text-zinc-900">
                              {APPROVAL_ACTION_LABEL[log.action] ?? log.action}
                            </span>
                            {log.actorName ? ` · ${log.actorName}` : ""}
                            {log.actorLevel ? `（${log.actorLevel}）` : ""}
                            <span className="text-zinc-400"> · {formatDateTime(log.createdAt)}</span>
                            {log.note ? (
                              <p className="mt-0.5 text-[11px] text-zinc-500">{log.note}</p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </section>

              <section className="mb-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">公司抬头 / 对外信纸</h3>
                  <span className={meta}>抬头 + 对外联系方式 · 保存后固化到本单据快照</span>
                </div>
                <div className="grid gap-3 px-3.5 py-3.5 xl:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
                  <div>
                    <label className="block">
                      <span className={fieldLabel}>公司抬头</span>
                      <Select
                        field
                        className="w-full"
                        value={selectedLetterheadId}
                        onValueChange={setSelectedLetterheadId}
                        disabled={letterheadLoading}
                        options={letterheadSelectOptions}
                      />
                    </label>
                    <label className="mt-3 block">
                      <span className={fieldLabel}>对外联系方式</span>
                      {currentUserLevel === "L1" ? (
                        <input
                          className={`${input} mb-2`}
                          placeholder="按姓名 / 邮箱检索成员"
                          value={contactKeyword}
                          onChange={(event) => setContactKeyword(event.target.value)}
                        />
                      ) : null}
                      <Select
                        field
                        className="w-full"
                        value={selectedContactUserId}
                        onValueChange={setSelectedContactUserId}
                        disabled={contactMembers.length === 0}
                        options={contactSelectOptions}
                      />
                    </label>
                    {selectedContact ? (
                      <p className={`${meta} mt-2 leading-relaxed`}>
                        带出邮箱与电话：{selectedContact.email || "未配置邮箱"} ·{" "}
                        {selectedContact.phone || "未配置电话"}
                      </p>
                    ) : (
                      <p className={`${meta} mt-2 leading-relaxed text-amber-600`}>
                        还没有可选的对外联系方式，请先在员工管理维护在岗成员。
                      </p>
                    )}
                    <p className={`${meta} mt-2 leading-relaxed`}>
                      仅固化到本报价单快照，不修改公司抬头与员工主档。
                    </p>
                    <p className={`${meta} mt-1 leading-relaxed`}>
                      {currentUserLevel === "L1"
                        ? "L1 可选择当前租户全部在岗成员。"
                        : currentUserLevel === "L2"
                          ? "L2 可选择本人或同部门的 L3 成员。"
                          : "L3 仅可选择本人。"}
                    </p>
                    <p className={`${meta} mt-1 leading-relaxed text-amber-600`}>
                      敏感的内部字段（成本、利润率、内部锁汇）不会出现在对外信纸上。
                    </p>
                  </div>
                  <div className="min-w-0 max-h-[420px] overflow-y-auto pr-1">
                    <QuoteLetterheadPreview
                      letterhead={previewLetterhead}
                      customer={customerInfo}
                      quoteCode={detail?.code}
                      quoteDate={header.quoteDate}
                      validUntil={header.validUntil}
                      items={previewItems}
                      currency={header.currency}
                      priceTerm={header.priceTerm}
                      priceTermNote={header.priceTermNote}
                      paymentTerm={header.paymentTerm}
                      portLoading={header.portLoading}
                      portDestination={header.portDestination}
                      remark={header.remark}
                    />
                  </div>
                </div>
              </section>

              <section className="mb-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">报价信息与贸易条款</h3>
                  <span className={meta}>录单信息 · 标记「英文」的字段会出现在对外信纸</span>
                </div>
                <div className="px-4 py-4">
                  <div className="grid gap-3.5 md:grid-cols-2 xl:grid-cols-4">
                    <label>
                      <span className={fieldLabel}>报价日期 *</span>
                  <input
                    type="date"
                    className={input}
                    value={header.quoteDate}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, quoteDate: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>有效期至</span>
                  <input
                    type="date"
                    className={input}
                    value={header.validUntil}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, validUntil: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>客户 *</span>
                  <Select
                    field
                    className="w-full"
                    value={header.accountId}
                    onValueChange={changeAccount}
                    options={[
                      { value: "", label: "请选择客户" },
                      ...options.accounts.map((account) => ({
                        value: account.id,
                        label: `${account.name}${account.code ? ` · ${account.code}` : ""}${
                          account.gradeLabel ? ` · ${account.gradeLabel}` : ""
                        }`,
                      })),
                    ]}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>联系人</span>
                  <Select
                    field
                    className="w-full"
                    value={header.contactId}
                    onValueChange={changeContact}
                    options={[
                      { value: "", label: header.accountId ? "不指定联系人" : "先选择客户" },
                      ...contacts.map((contact) => ({
                        value: contact.id,
                        label: `${contact.name}${contact.email ? ` · ${contact.email}` : ""}`,
                      })),
                    ]}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>业务员</span>
                  <Select
                    field
                    className="w-full"
                    value={header.salesUserId}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, salesUserId: value }))
                    }
                    options={[
                      { value: "", label: "默认当前用户" },
                      ...options.members.map((member) => ({
                        value: member.id,
                        label: `${member.name} · ${member.departmentName}`,
                      })),
                    ]}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>客户询价单号</span>
                  <input
                    className={input}
                    maxLength={120}
                    value={header.inquiryRef}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, inquiryRef: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>出口商</span>
                  <input
                    className={input}
                    maxLength={160}
                    value={header.exporter}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, exporter: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>品牌</span>
                  <input
                    className={input}
                    maxLength={120}
                    value={header.brand}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, brand: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>币种</span>
                  {renderDictionaryField({
                    value: header.currency,
                    onChange: (value) => setHeader((current) => ({ ...current, currency: value })),
                    options: options.dictionaries.currency,
                    label: "币种",
                    emptyText: "暂无币种选项，请先在 CRM 设置-自定义选项-产品管理 中维护",
                  })}
                </label>
                <label>
                  <span className={fieldLabel}>汇率（折人民币）</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    value={header.fxRate}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, fxRate: event.target.value }))
                    }
                  />
                </label>
                {canFx ? (
                  <label>
                    <span className={fieldLabel}>内部锁汇汇率（敏感）</span>
                    <input
                      className={input}
                      inputMode="decimal"
                      value={header.internalFxRate}
                      onChange={(event) =>
                        setHeader((current) => ({ ...current, internalFxRate: event.target.value }))
                      }
                    />
                  </label>
                ) : null}
                  </div>
                  <div className="my-4 h-px bg-black/[0.04]" />
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <h4 className="text-[12px] font-semibold text-zinc-700">贸易与付款条款</h4>
                    <span className={meta}>贸易 / 付款 / 港口 / 银行信息</span>
                  </div>
                  <div className="grid gap-3.5 md:grid-cols-2 xl:grid-cols-4">
                    <label>
                      <span className={fieldLabel}>价格条款</span>
                      {renderDictionaryField({
                        value: header.priceTerm,
                        onChange: (value) =>
                          setHeader((current) => ({ ...current, priceTerm: value })),
                        options: options.dictionaries.priceTerm,
                        label: "价格条款",
                        emptyText: "暂无价格条款，请先在 CRM 设置-自定义选项-报价合同管理 中维护",
                        allowEmpty: true,
                      })}
                    </label>
                <label>
                  <span className={fieldLabel}>价格条款说明（英文）</span>
                  <input
                    className={`${input} ${
                      hasOutwardIssue("header:priceTermNote") ? outwardErrorField : ""
                    }`}
                    data-outward-field="header:priceTermNote"
                    maxLength={500}
                    placeholder="e.g. FOB Shanghai"
                    value={header.priceTermNote}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, priceTermNote: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>付款方式（英文）</span>
                  <ComboInput
                    value={header.paymentTerm}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, paymentTerm: value }))
                    }
                    options={options.dictionaries.paymentTerm}
                    ariaLabel="付款方式"
                    placeholder="选择或输入付款方式"
                    maxLength={120}
                    invalid={hasOutwardIssue("header:paymentTerm")}
                    outwardField="header:paymentTerm"
                  />
                </label>
                <label>
                  <span className={fieldLabel}>起运港（英文）</span>
                  {renderDictionaryField({
                    value: header.portLoading,
                    onChange: (value) =>
                      setHeader((current) => ({ ...current, portLoading: value })),
                    options: options.dictionaries.portLoading,
                    label: "起运港",
                    emptyText: "暂无起运港，请先在 CRM 设置-自定义选项-报价合同管理 中维护",
                    allowEmpty: true,
                    invalidKey: "header:portLoading",
                  })}
                </label>
                <label>
                  <span className={fieldLabel}>目的港（英文）</span>
                  <ComboInput
                    value={header.portDestination}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, portDestination: value }))
                    }
                    options={options.dictionaries.portDestination}
                    ariaLabel="目的港"
                    placeholder="选择或输入目的港"
                    maxLength={120}
                    invalid={hasOutwardIssue("header:portDestination")}
                    outwardField="header:portDestination"
                  />
                </label>
                <label>
                  <span className={fieldLabel}>银行账号</span>
                  <input
                    className={input}
                    maxLength={160}
                    value={header.bankAccount}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, bankAccount: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>开户行</span>
                  <input
                    className={input}
                    maxLength={160}
                    value={header.bankName}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, bankName: event.target.value }))
                    }
                  />
                </label>
                <label className="md:col-span-2 xl:col-span-4">
                  <span className={fieldLabel}>备注（英文，如 MOQ 等）</span>
                  <textarea
                    className={`${input} min-h-[64px] resize-y ${
                      hasOutwardIssue("header:remark") ? outwardErrorField : ""
                    }`}
                    data-outward-field="header:remark"
                    maxLength={2000}
                    placeholder="e.g. MOQ 500 pcs per color; lead time 25 days"
                    value={header.remark}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, remark: event.target.value }))
                    }
                  />
                </label>
                  </div>
                </div>
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">客户信息（仅本单据）</h3>
                  <span className={meta}>仅作用于本报价单，不修改客户主档</span>
                </div>
                <div className="grid gap-3.5 px-4 py-4 md:grid-cols-2 xl:grid-cols-3">
                  <label>
                    <span className={fieldLabel}>公司名称</span>
                    <input
                      className={input}
                      maxLength={160}
                      value={customerInfo.companyName}
                      onChange={(event) => updateCustomer({ companyName: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>联系人</span>
                    <input
                      className={input}
                      maxLength={80}
                      value={customerInfo.contactName}
                      onChange={(event) => updateCustomer({ contactName: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>邮箱</span>
                    <input
                      className={input}
                      maxLength={160}
                      value={customerInfo.email}
                      onChange={(event) => updateCustomer({ email: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>电话</span>
                    <input
                      className={input}
                      maxLength={60}
                      value={customerInfo.phone}
                      onChange={(event) => updateCustomer({ phone: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>国家 / 地区（英文）</span>
                    <input
                      className={`${input} ${
                        hasOutwardIssue("customer:country") ? outwardErrorField : ""
                      }`}
                      data-outward-field="customer:country"
                      maxLength={80}
                      placeholder="e.g. Germany"
                      value={customerInfo.country}
                      onChange={(event) => updateCustomer({ country: event.target.value })}
                    />
                  </label>
                  <label className="md:col-span-2 xl:col-span-1">
                    <span className={fieldLabel}>地址（英文）</span>
                    <input
                      className={`${input} ${
                        hasOutwardIssue("customer:address") ? outwardErrorField : ""
                      }`}
                      data-outward-field="customer:address"
                      maxLength={300}
                      placeholder="Street, City, Postal Code"
                      value={customerInfo.address}
                      onChange={(event) => updateCustomer({ address: event.target.value })}
                    />
                  </label>
                </div>
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">产品明细</h3>
                  <span className={meta}>{items.length} 行 · 对外英文字段请用英文填写</span>
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                    onClick={() => {
                      setProductPickerOpen(true);
                      if (productResults.length === 0) {
                        void searchProducts();
                      }
                    }}
                  >
                    <Search className="h-3.5 w-3.5" />
                    从产品库选择
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                    onClick={() => setImportOpen(true)}
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                    批量导入
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                    onClick={() => setItems((current) => [...current, emptyItem()])}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加空行
                  </button>
                  <label className="inline-flex items-center gap-1.5 text-[12px] text-zinc-600">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                      checked={showExtra}
                      onChange={(event) => setShowExtra(event.target.checked)}
                    />
                    包装与利润列
                  </label>
                  </div>
                </div>
                <div className="px-4 py-4">
                  <div className="overflow-x-auto rounded-xl border border-black/[0.06]">
                <table className="w-full min-w-[1500px] table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th className={`${th} w-9 text-center`}>#</th>
                      <th className={`${th} w-[110px]`}>产品代码</th>
                      <th className={`${th} w-[110px]`}>客户方货号</th>
                      <th className={`${th} w-[100px]`}>海关代码</th>
                      <th className={`${th} w-[130px]`}>英文品名（对外）</th>
                      <th className={`${th} w-[130px]`}>规格 / Spec（对外）</th>
                      {showExtra ? (
                        <>
                          <th className={`${th} w-[96px]`}>型号</th>
                          <th className={`${th} w-[96px]`}>材质</th>
                          <th className={`${th} w-[96px]`}>品牌</th>
                          <th className={`${th} w-[92px]`}>交货期（英文）</th>
                          <th className={`${th} w-[96px]`}>包装 / Packing（英文）</th>
                        </>
                      ) : null}
                      <th className={`${th} w-[64px]`}>单位</th>
                      <th className={`${th} w-[90px]`}>颜色 Colour</th>
                      <th className={`${th} w-[88px]`}>MOQ</th>
                      <th className={`${th} w-[160px]`}>阶梯报价</th>
                      {showExtra ? (
                        <>
                          <th className={`${th} w-[86px]`}>包装数量</th>
                          <th className={`${th} w-[72px]`}>包装单位</th>
                          <th className={`${th} w-[70px]`}>箱数</th>
                          <th className={`${th} w-[70px]`}>箱单位</th>
                          <th className={`${th} w-[76px]`}>毛重</th>
                          <th className={`${th} w-[76px]`}>净重</th>
                          <th className={`${th} w-[56px]`}>长</th>
                          <th className={`${th} w-[56px]`}>宽</th>
                          <th className={`${th} w-[56px]`}>高</th>
                          <th className={`${th} w-[76px]`}>体积</th>
                          {canPrice ? <th className={`${th} w-[84px]`}>利润率 %</th> : null}
                        </>
                      ) : null}
                      <th className={`${th} w-[120px]`}>备注（英文）</th>
                      <th
                        className={`${th} sticky right-0 z-[1] w-[96px] bg-white shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.25)] text-center`}
                      >
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item, index) => (
                      <tr
                        key={item.id ?? `new-${index}`}
                        className={`border-b border-black/[0.04] last:border-0 ${
                          ["nameEn", "specCn", "material", "cartonSpec", "leadTime", "remark"].some(
                            (field) => hasOutwardIssue(`item:${index + 1}:${field}`),
                          )
                            ? "bg-rose-50/40"
                            : ""
                        }`}
                      >
                        <td className="px-1 py-1 text-center text-[11px] text-zinc-400">{index + 1}</td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={40}
                            value={item.productCode}
                            onChange={(event) => updateItem(index, { productCode: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={80}
                            value={item.customerSku}
                            onChange={(event) => updateItem(index, { customerSku: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={40}
                            value={item.hsCode}
                            onChange={(event) => updateItem(index, { hsCode: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={`${cellInput} ${
                              hasOutwardIssue(`item:${index + 1}:nameEn`) ? outwardErrorCell : ""
                            }`}
                            data-outward-field={`item:${index + 1}:nameEn`}
                            maxLength={200}
                            placeholder="English name"
                            value={item.nameEn}
                            onChange={(event) => updateItem(index, { nameEn: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={`${cellInput} ${
                              hasOutwardIssue(`item:${index + 1}:specCn`) ? outwardErrorCell : ""
                            }`}
                            data-outward-field={`item:${index + 1}:specCn`}
                            maxLength={200}
                            placeholder="English spec"
                            value={item.specCn}
                            onChange={(event) => updateItem(index, { specCn: event.target.value })}
                          />
                        </td>
                        {showExtra ? (
                          <>
                            <td className="px-1 py-1">
                              <input
                                className={cellInput}
                                maxLength={120}
                                value={item.model}
                                onChange={(event) => updateItem(index, { model: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} ${
                                  hasOutwardIssue(`item:${index + 1}:material`) ? outwardErrorCell : ""
                                }`}
                                data-outward-field={`item:${index + 1}:material`}
                                maxLength={120}
                                value={item.material}
                                onChange={(event) => updateItem(index, { material: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={cellInput}
                                maxLength={120}
                                value={item.brand}
                                onChange={(event) => updateItem(index, { brand: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} ${
                                  hasOutwardIssue(`item:${index + 1}:leadTime`) ? outwardErrorCell : ""
                                }`}
                                data-outward-field={`item:${index + 1}:leadTime`}
                                maxLength={80}
                                value={item.leadTime}
                                onChange={(event) => updateItem(index, { leadTime: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} ${
                                  hasOutwardIssue(`item:${index + 1}:cartonSpec`) ? outwardErrorCell : ""
                                }`}
                                data-outward-field={`item:${index + 1}:cartonSpec`}
                                maxLength={120}
                                value={item.cartonSpec}
                                onChange={(event) => updateItem(index, { cartonSpec: event.target.value })}
                              />
                            </td>
                          </>
                        ) : null}
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={24}
                            value={item.unit}
                            onChange={(event) => updateItem(index, { unit: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={80}
                            placeholder="White"
                            value={item.color}
                            onChange={(event) => updateItem(index, { color: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={`${cellInput} text-right tabular-nums`}
                            inputMode="decimal"
                            placeholder={item.priceTiers[0]?.minQty || "MOQ"}
                            value={item.moqQty}
                            onChange={(event) => updateItem(index, { moqQty: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <button
                            type="button"
                            className={`flex w-full items-center justify-between gap-1 rounded-lg border px-2 py-1.5 text-left text-[11px] transition-colors ${
                              expandedTier === index
                                ? "border-apple-blue bg-apple-blue/5 text-apple-blue"
                                : "border-black/[0.08] bg-white text-zinc-600 hover:bg-apple-canvas"
                            }`}
                            onClick={() => setExpandedTier(expandedTier === index ? null : index)}
                          >
                            <span className="min-w-0 truncate">
                              {item.priceTiers.filter((tier) => tier.minQty || tier.unitPrice).length} 档
                              {item.priceTiers[0]?.minQty
                                ? ` · ${tierRangeLabel(item.priceTiers[0], item.unit)}`
                                : ""}
                            </span>
                            <span className="shrink-0 text-[10px]">{expandedTier === index ? "收起" : "编辑"}</span>
                          </button>
                        </td>
                        {showExtra ? (
                          <>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.packQty}
                                onChange={(event) => updateItem(index, { packQty: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={cellInput}
                                maxLength={24}
                                value={item.packUnit}
                                onChange={(event) => updateItem(index, { packUnit: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.cartonQty}
                                onChange={(event) => updateItem(index, { cartonQty: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={cellInput}
                                maxLength={24}
                                value={item.cartonUnit}
                                onChange={(event) => updateItem(index, { cartonUnit: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.grossWeight}
                                onChange={(event) => updateItem(index, { grossWeight: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.netWeight}
                                onChange={(event) => updateItem(index, { netWeight: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.length}
                                onChange={(event) => updateItem(index, { length: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.width}
                                onChange={(event) => updateItem(index, { width: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.height}
                                onChange={(event) => updateItem(index, { height: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={`${cellInput} text-right tabular-nums`}
                                inputMode="decimal"
                                value={item.volume}
                                onChange={(event) => updateItem(index, { volume: event.target.value })}
                              />
                            </td>
                            {canPrice ? (
                              <td className="px-1 py-1">
                                <input
                                  className={`${cellInput} text-right tabular-nums`}
                                  inputMode="decimal"
                                  value={item.profitRate}
                                  onChange={(event) =>
                                    updateItem(index, { profitRate: event.target.value })
                                  }
                                />
                              </td>
                            ) : null}
                          </>
                        ) : null}
                        <td className="px-1 py-1">
                          <input
                            className={`${cellInput} ${
                              hasOutwardIssue(`item:${index + 1}:remark`) ? outwardErrorCell : ""
                            }`}
                            data-outward-field={`item:${index + 1}:remark`}
                            maxLength={500}
                            placeholder="English"
                            value={item.remark}
                            onChange={(event) => updateItem(index, { remark: event.target.value })}
                          />
                        </td>
                        <td className="sticky right-0 z-[1] bg-white px-2 py-1 shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.25)]">
                          <div className="flex items-center justify-center gap-0.5">
                            <button
                              type="button"
                              aria-label="上移"
                              title="上移"
                              disabled={index === 0}
                              onClick={() => moveItem(index, index - 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas disabled:opacity-30"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label="下移"
                              title="下移"
                              disabled={index === items.length - 1}
                              onClick={() => moveItem(index, index + 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas disabled:opacity-30"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label="删除该行"
                              title="删除该行"
                              onClick={() =>
                                setItems((current) =>
                                  current.length === 1
                                    ? [emptyItem()]
                                    : current.filter((_, rowIndex) => rowIndex !== index),
                                )
                              }
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-rose-500 transition-colors hover:bg-rose-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {items.map((item, index) =>
                      expandedTier === index ? (
                        <tr key={`tier-${item.id ?? index}`} className="bg-apple-canvas/40">
                          <td
                            colSpan={showExtra ? (canPrice ? 29 : 28) : 13}
                            className="px-3 py-3"
                          >
                            <div className="rounded-xl border border-black/[0.06] bg-white p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <p className="text-[12px] font-semibold text-zinc-900">
                                    阶梯报价 / Tiered Pricing
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-zinc-400">
                                    第一档最低数量 = MOQ；最高数量留空表示“以上”。单位自动跟随产品单位。
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  className="rounded-lg bg-apple-canvas px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                                  onClick={() => addTier(index)}
                                >
                                  <Plus className="mr-1 inline h-3 w-3" />
                                  添加价格区间
                                </button>
                              </div>
                              <div className="mt-2 overflow-x-auto rounded-lg border border-black/[0.06]">
                                <table className="w-full min-w-[640px] table-fixed border-collapse text-[12px]">
                                  <thead>
                                    <tr className="bg-apple-canvas text-left text-[11px] text-zinc-500">
                                      <th className="w-10 px-2 py-1.5 font-medium">#</th>
                                      <th className="w-[130px] px-2 py-1.5 font-medium">最低数量</th>
                                      <th className="w-[130px] px-2 py-1.5 font-medium">最高数量</th>
                                      <th className="w-[120px] px-2 py-1.5 font-medium">单位</th>
                                      <th className="w-[150px] px-2 py-1.5 font-medium">单价 USD</th>
                                      <th className="w-12 px-2 py-1.5" />
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {item.priceTiers.map((tier, tierIndex) => (
                                      <tr key={tierIndex} className="border-t border-black/[0.04]">
                                        <td className="px-2 py-1 text-[11px] text-zinc-400">
                                          {tierIndex + 1}
                                        </td>
                                        <td className="px-2 py-1">
                                          <input
                                            className={`${cellInput} text-right tabular-nums`}
                                            inputMode="decimal"
                                            placeholder={tierIndex === 0 ? "MOQ" : "最低数量"}
                                            value={tier.minQty}
                                            onChange={(event) =>
                                              updateTier(index, tierIndex, { minQty: event.target.value })
                                            }
                                          />
                                        </td>
                                        <td className="px-2 py-1">
                                          <input
                                            className={`${cellInput} text-right tabular-nums`}
                                            inputMode="decimal"
                                            placeholder="留空表示以上"
                                            value={tier.maxQty}
                                            onChange={(event) =>
                                              updateTier(index, tierIndex, { maxQty: event.target.value })
                                            }
                                          />
                                        </td>
                                        <td className="px-2 py-1 text-center text-[12px] text-zinc-500">
                                          {item.unit || "—"}
                                        </td>
                                        <td className="px-2 py-1">
                                          <input
                                            className={`${cellInput} text-right tabular-nums`}
                                            inputMode="decimal"
                                            placeholder="0.00"
                                            value={tier.unitPrice}
                                            onChange={(event) =>
                                              updateTier(index, tierIndex, { unitPrice: event.target.value })
                                            }
                                          />
                                        </td>
                                        <td className="px-2 py-1 text-center">
                                          <button
                                            type="button"
                                            aria-label="删除该档"
                                            title="删除该档"
                                            className="flex h-6 w-6 items-center justify-center rounded-md text-rose-500 transition-colors hover:bg-rose-50"
                                            onClick={() => removeTier(index, tierIndex)}
                                          >
                                            <Trash2 className="h-3 w-3" />
                                          </button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              <div className="mt-3 grid gap-2 md:grid-cols-2">
                                <label className="block">
                                  <span className="mb-1 block text-[11px] text-zinc-500">
                                    包装方式（合同用，不在报价单展示）
                                  </span>
                                  <input
                                    className={cellInput}
                                    maxLength={40}
                                    placeholder="Standard Packaging / Private Label Packaging"
                                    value={item.packagingType}
                                    onChange={(event) =>
                                      updateItem(index, { packagingType: event.target.value })
                                    }
                                  />
                                </label>
                                <label className="block">
                                  <span className="mb-1 block text-[11px] text-zinc-500">
                                    包装要求（合同用，不在报价单展示）
                                  </span>
                                  <input
                                    className={cellInput}
                                    maxLength={500}
                                    placeholder="Customer's Logo / Customized Label ..."
                                    value={item.packagingNote}
                                    onChange={(event) =>
                                      updateItem(index, { packagingNote: event.target.value })
                                    }
                                  />
                                </label>
                              </div>
                              <p className="mt-2 text-[11px] text-zinc-400">
                                参考金额：{header.currency} {lineAmount(item).toFixed(2)}
                                （MOQ × 首档价，仅内部参考，不进入报价单 PDF）
                              </p>
                            </div>
                          </td>
                        </tr>
                      ) : null,
                    )}
                  </tbody>
                </table>
              </div>

                <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
                  <span className="text-[11px] text-zinc-400">
                    {canPrice ? "" : "当前账号没有成本与毛利率权限，利润率列不展示；已有利润率不会被覆盖。"}
                  </span>
                  <div className="pb-1 text-right">
                    <p className="text-[11px] text-zinc-500">
                      内部参考金额（MOQ × 首档价，不进入报价单 PDF）
                    </p>
                    <p className="text-[15px] font-semibold tabular-nums text-zinc-900">
                      {header.currency} {total.toFixed(2)}
                    </p>
                  </div>
                </div>
                </div>
              </section>

              {notice ? (
                <p className="mt-3 rounded-2xl bg-rose-50 px-4 py-2.5 text-[12px] text-rose-600">
                  {notice}
                </p>
              ) : null}

              {detail ? (
                <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                  <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                    <h3 className="text-[13px] font-semibold text-zinc-900">相关文档</h3>
                    <span className={meta}>{documents.length} 个</span>
                    <label
                      className={`ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-medium transition-colors ${
                        documentBusy
                          ? "pointer-events-none bg-apple-canvas text-zinc-400"
                          : "bg-apple-canvas text-zinc-700 hover:bg-apple-hover-tint"
                      }`}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      上传文档
                      <input
                        type="file"
                        className="hidden"
                        disabled={documentBusy}
                        onChange={async (event) => {
                          const file = event.target.files?.[0];
                          event.target.value = "";
                          if (file) {
                            await uploadDocument(file);
                          }
                        }}
                      />
                    </label>
                  </div>
                  {documents.length === 0 ? (
                    <p className="px-4 py-4 text-[12px] text-zinc-400">
                      还没有相关文档。可上传客户询价单、图纸、包装确认件等；发送报价邮件时可一并附上。
                    </p>
                  ) : (
                    <ul className="divide-y divide-black/[0.04]">
                      {documents.map((document) => (
                        <li key={document.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                          <Paperclip className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                          <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-800">
                            {document.name}
                          </span>
                          <span className="shrink-0 text-[11px] tabular-nums text-zinc-400">
                            {(document.sizeBytes / 1024).toFixed(0)} KB
                          </span>
                          <a
                            href={`/api/crm/quotes/documents/${document.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-apple-blue transition-colors hover:bg-apple-blue-soft"
                          >
                            <Download className="mr-1 inline h-3 w-3" />
                            下载
                          </a>
                          <button
                            type="button"
                            disabled={documentBusy}
                            className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-40"
                            onClick={() => void removeDocument(document.id)}
                          >
                            删除
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : null}

              {confirmations.length > 0 ? (
                <section className="mt-3 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                  <div className="flex items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                    <Eye className="h-3.5 w-3.5 text-zinc-400" />
                    <h3 className="text-[13px] font-semibold text-zinc-900">客户确认证据</h3>
                    <span className={meta}>{confirmations.length} 条</span>
                  </div>
                  <ul className="divide-y divide-black/[0.04]">
                    {confirmations.map((confirmation) => (
                      <li key={confirmation.id} className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                          <span className="rounded-full bg-apple-canvas px-2 py-0.5 text-zinc-600">
                            {EVIDENCE_LABEL[confirmation.evidenceType] ?? confirmation.evidenceType}
                          </span>
                          <span>{new Date(confirmation.createdAt).toLocaleString("zh-CN", { hour12: false })}</span>
                          <span>{confirmation.createdByName || "—"}</span>
                        </div>
                        {confirmation.note ? (
                          <p className="mt-1 whitespace-pre-wrap break-words text-[12px] text-zinc-700">
                            {confirmation.note}
                          </p>
                        ) : null}
                        {confirmation.fileName ? (
                          <a
                            href={`/api/crm/quotes/evidence/${confirmation.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1 inline-flex items-center gap-1 text-[11px] text-apple-blue hover:underline"
                          >
                            <Download className="h-3 w-3" />
                            {confirmation.fileName}
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          )}
    </Drawer>
  );
}
