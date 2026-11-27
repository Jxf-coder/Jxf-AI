"use client";

import { useEffect, useMemo, useState, useTransition } from "react";

import {
  ArrowDown,
  ArrowUp,
  ClipboardPaste,
  Download,
  Eye,
  Paperclip,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, fieldLabel, formGrid, input, meta } from "@/components/knowledge/tokens";
import { Modal } from "@/components/ui/modal";
import { SkeletonGroup } from "@/components/ui/skeleton";

import { deleteQuoteDocument, saveQuote, type QuoteItemInput } from "./actions";
import {
  loadQuoteContacts,
  loadQuoteDetail,
  loadQuoteDocuments,
  loadQuoteFormOptions,
  searchQuoteProducts,
} from "./form-actions";
import type {
  QuoteConfirmationItem,
  QuoteContactOption,
  QuoteDetail,
  QuoteDocumentItem,
  QuoteFormOptions,
  QuoteProductOption,
} from "./types";

const CURRENCY_OPTIONS = ["USD", "EUR", "CNY", "GBP", "JPY", "AUD", "CAD", "HKD"];
const PRICE_TERM_OPTIONS = ["FOB", "CIF", "CFR", "EXW", "FCA", "DDP", "DAP"];
const EVIDENCE_LABEL: Record<string, string> = {
  email: "客户邮件回复",
  signed: "客户签字 / 盖章回传",
  chat: "聊天记录",
  file: "附件证据",
  note: "文字说明",
};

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
    unitPrice: "",
    qty: "1",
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
    profitRate: item.profitRate,
    imageKey: item.imageKey,
    remark: item.remark,
  }));
}

function lineAmount(item: EditableItem): number {
  const price = Number(item.unitPrice);
  const qty = Number(item.qty);
  if (!Number.isFinite(price) || !Number.isFinite(qty)) {
    return 0;
  }
  return Math.round(price * qty * 100) / 100;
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
  "中文品名",
  "英文品名",
  "中文规格",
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
  onClose,
  onSaved,
}: {
  open: boolean;
  quoteId: string | null;
  canPrice: boolean;
  canFx: boolean;
  onClose: () => void;
  onSaved: (quoteId: string, message: string) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const [loadingError, setLoadingError] = useState("");
  const [notice, setNotice] = useState("");
  const [header, setHeader] = useState<HeaderState>(emptyHeader);
  const [items, setItems] = useState<EditableItem[]>([emptyItem()]);
  const [options, setOptions] = useState<QuoteFormOptions>({ accounts: [], members: [] });
  const [contacts, setContacts] = useState<QuoteContactOption[]>([]);
  const [showExtra, setShowExtra] = useState(false);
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
    setLoading(true);

    (async () => {
      try {
        const [formOptions, quoteDetail] = await Promise.all([
          loadQuoteFormOptions(),
          quoteId ? loadQuoteDetail(quoteId) : Promise.resolve(null),
        ]);
        if (cancelled) {
          return;
        }
        setOptions(formOptions);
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
          setHeader({
            quoteDate: quoteDetail.quoteDate,
            validUntil: quoteDetail.validUntil,
            accountId: quoteDetail.accountId,
            contactId: quoteDetail.contactId,
            salesUserId: quoteDetail.salesUserId,
            inquiryRef: quoteDetail.inquiryRef,
            exporter: quoteDetail.exporter,
            brand: quoteDetail.brand,
            currency: quoteDetail.currency,
            fxRate: quoteDetail.fxRate,
            internalFxRate: quoteDetail.internalFxRate,
            priceTerm: quoteDetail.priceTerm,
            priceTermNote: quoteDetail.priceTermNote,
            paymentTerm: quoteDetail.paymentTerm,
            portLoading: quoteDetail.portLoading,
            portDestination: quoteDetail.portDestination,
            bankAccount: quoteDetail.bankAccount,
            bankName: quoteDetail.bankName,
            remark: quoteDetail.remark,
          });
          setItems(quoteDetail.items.length > 0 ? toEditable(quoteDetail) : [emptyItem()]);
          const contactList = await loadQuoteContacts(quoteDetail.accountId).catch(() => []);
          if (!cancelled) {
            setContacts(contactList);
          }
        } else {
          setDetail(null);
          setDocuments([]);
          setConfirmations([]);
          setHeader(emptyHeader());
          setItems([emptyItem()]);
          setContacts([]);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadingError(error instanceof Error ? error.message : "加载报价失败");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, quoteId]);

  // 抽屉打开时锁定页面滚动
  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  // Esc 关闭（提交中不响应）
  useEffect(() => {
    if (!open) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !pending) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, pending, onClose]);

  const total = useMemo(
    () => Math.round(items.reduce((sum, item) => sum + lineAmount(item), 0) * 100) / 100,
    [items],
  );

  function updateItem(index: number, patch: Partial<EditableItem>) {
    setItems((current) =>
      current.map((item, rowIndex) => (rowIndex === index ? { ...item, ...patch } : item)),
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
    next.nameCn = product.nameCn || product.name;
    next.specCn = product.specCn;
    next.unit = product.unit;
    next.hsCode = product.hsCode;
    next.unitPrice = product.refPrice;
    next.packQty = product.packQty;
    next.packUnit = product.packUnit;
    next.grossWeight = product.cartonGross;
    next.volume = product.volume;
    next.imageKey = product.imageKey;
    setItems((current) => {
      const blank = current.length === 1 && !current[0].productCode && !current[0].nameCn;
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
      const [productCode, customerSku, hsCode, nameCn, nameEn, specCn, unit, unitPrice, qty, remark] =
        cells;
      if (!unitPrice || !qty || !Number.isFinite(Number(unitPrice)) || !Number.isFinite(Number(qty))) {
        skipped += 1;
        continue;
      }
      parsed.push({
        ...emptyItem(),
        productCode: productCode ?? "",
        customerSku: customerSku ?? "",
        hsCode: hsCode ?? "",
        nameCn: nameCn ?? "",
        nameEn: nameEn ?? "",
        specCn: specCn ?? "",
        model: "",
        material: "",
        brand: "",
        leadTime: "",
        moq: "",
        cartonSpec: "",
        unit: unit ?? "",
        unitPrice,
        qty,
        remark: remark ?? "",
      });
    }
    if (parsed.length === 0) {
      setImportError("没有识别到有效行：每行至少需要「单价、数量」");
      return;
    }
    setItems((current) => {
      const blank = current.length === 1 && !current[0].productCode && !current[0].nameCn;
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
      (item) => item.productCode.trim() || item.nameCn.trim() || item.unitPrice.trim(),
    );
    if (filled.length === 0) {
      setNotice("请至少添加一条产品明细");
      return;
    }
    for (const [index, item] of filled.entries()) {
      if (!item.unitPrice.trim() || !item.qty.trim()) {
        setNotice(`第 ${index + 1} 行需要填写单价与数量`);
        return;
      }
    }
    const payload = {
      id: detail?.id,
      ...header,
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
      toast(result.message);
      onSaved(result.quoteId ?? "", result.message);
    });
  }

  if (!open) {
    return null;
  }

  const cellInput =
    "w-full rounded-lg border-0 bg-transparent px-1.5 py-1 text-[12px] text-zinc-900 outline-none transition-colors hover:bg-apple-canvas focus:bg-white focus:ring-2 focus:ring-apple-blue/20";
  const th =
    "whitespace-nowrap border-b border-black/[0.06] bg-white px-2 py-2 text-left text-[11px] font-semibold text-zinc-500";

  return (
    <div className="fixed inset-0 z-editor" role="dialog" aria-modal="true" aria-label="报价单编辑">
      <button
        type="button"
        aria-label="关闭报价编辑"
        className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
        onClick={() => {
          if (!pending) onClose();
        }}
      />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-6xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] motion-reduce:animate-none sm:rounded-l-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
              {detail ? `编辑报价 ${detail.code}` : "新建报价"}
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {detail
                ? `状态 ${detail.status} · 第 ${detail.revisionNo} 版；非草稿保存会自动留存历史版本`
                : "保存后生成报价单号；明细价格只对当前报价单生效，不回写产品档案"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!pending) onClose();
            }}
            aria-label="关闭"
            className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-apple-canvas hover:text-zinc-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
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
                          account.grade ? ` · ${account.grade}` : ""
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
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, contactId: value }))
                    }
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
                  <Select
                    field
                    className="w-full"
                    value={header.currency}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, currency: value }))
                    }
                    options={CURRENCY_OPTIONS.map((currency) => ({
                      value: currency,
                      label: currency,
                    }))}
                  />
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
                <label>
                  <span className={fieldLabel}>价格条款</span>
                  <Select
                    field
                    className="w-full"
                    value={header.priceTerm}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, priceTerm: value }))
                    }
                    options={[
                      { value: "", label: "不指定" },
                      ...PRICE_TERM_OPTIONS.map((term) => ({ value: term, label: term })),
                    ]}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>价格条款说明</span>
                  <input
                    className={input}
                    maxLength={500}
                    value={header.priceTermNote}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, priceTermNote: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>付款方式</span>
                  <input
                    className={input}
                    maxLength={120}
                    value={header.paymentTerm}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, paymentTerm: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>起运港</span>
                  <input
                    className={input}
                    maxLength={120}
                    value={header.portLoading}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, portLoading: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>目的港</span>
                  <input
                    className={input}
                    maxLength={120}
                    value={header.portDestination}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, portDestination: event.target.value }))
                    }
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
                  <span className={fieldLabel}>备注</span>
                  <textarea
                    className={`${input} min-h-[64px] resize-y`}
                    maxLength={2000}
                    value={header.remark}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, remark: event.target.value }))
                    }
                  />
                </label>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-2">
                <h3 className="text-[13px] font-semibold text-zinc-900">产品明细</h3>
                <span className={meta}>{items.length} 行</span>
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

              <div className="mt-2 overflow-x-auto rounded-xl border border-black/[0.06]">
                <table className="w-full min-w-[1500px] table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th className={`${th} w-9 text-center`}>#</th>
                      <th className={`${th} w-[110px]`}>产品代码</th>
                      <th className={`${th} w-[110px]`}>客户方货号</th>
                      <th className={`${th} w-[100px]`}>海关代码</th>
                      <th className={`${th} w-[150px]`}>中文品名</th>
                      <th className={`${th} w-[130px]`}>英文品名</th>
                      <th className={`${th} w-[130px]`}>中文规格</th>
                      {showExtra ? (
                        <>
                          <th className={`${th} w-[96px]`}>型号</th>
                          <th className={`${th} w-[96px]`}>材质</th>
                          <th className={`${th} w-[96px]`}>品牌</th>
                          <th className={`${th} w-[92px]`}>交货期</th>
                          <th className={`${th} w-[80px]`}>起订量</th>
                          <th className={`${th} w-[96px]`}>箱规</th>
                        </>
                      ) : null}
                      <th className={`${th} w-[64px]`}>单位</th>
                      <th className={`${th} w-[86px]`}>单价</th>
                      <th className={`${th} w-[76px]`}>数量</th>
                      <th className={`${th} w-[92px] text-right`}>金额</th>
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
                      <th className={`${th} w-[120px]`}>备注</th>
                      <th
                        className={`${th} sticky right-0 z-[1] w-[96px] bg-white shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.25)] text-center`}
                      >
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item, index) => (
                      <tr key={item.id ?? `new-${index}`} className="border-b border-black/[0.04] last:border-0">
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
                            className={cellInput}
                            maxLength={200}
                            value={item.nameCn}
                            onChange={(event) => updateItem(index, { nameCn: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={200}
                            value={item.nameEn}
                            onChange={(event) => updateItem(index, { nameEn: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={200}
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
                                className={cellInput}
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
                                className={cellInput}
                                maxLength={80}
                                value={item.leadTime}
                                onChange={(event) => updateItem(index, { leadTime: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={cellInput}
                                maxLength={80}
                                value={item.moq}
                                onChange={(event) => updateItem(index, { moq: event.target.value })}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input
                                className={cellInput}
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
                            className={`${cellInput} text-right tabular-nums`}
                            inputMode="decimal"
                            value={item.unitPrice}
                            onChange={(event) => updateItem(index, { unitPrice: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={`${cellInput} text-right tabular-nums`}
                            inputMode="decimal"
                            value={item.qty}
                            onChange={(event) => updateItem(index, { qty: event.target.value })}
                          />
                        </td>
                        <td className="px-2 py-1 text-right text-[12px] tabular-nums text-zinc-900">
                          {lineAmount(item).toFixed(2)}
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
                            className={cellInput}
                            maxLength={500}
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
                  </tbody>
                </table>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-400">
                  {canPrice ? "" : "当前账号没有成本与毛利率权限，利润率列不展示；已有利润率不会被覆盖。"}
                </span>
                <span className="text-[13px] text-zinc-600">
                  合计：
                  <span className="ml-1 text-[15px] font-semibold tabular-nums text-zinc-900">
                    {header.currency} {total.toFixed(2)}
                  </span>
                </span>
              </div>

              {notice ? (
                <p className="mt-3 rounded-2xl bg-rose-50 px-4 py-2.5 text-[12px] text-rose-600">
                  {notice}
                </p>
              ) : null}

              {detail ? (
                <section className="mt-5 rounded-2xl border border-black/[0.06]">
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
                <section className="mt-3 rounded-2xl border border-black/[0.06]">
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
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-black/[0.05] px-5 py-3.5">
          <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
            取消
          </button>
          <button
            type="button"
            className={btnBlue}
            onClick={submit}
            disabled={pending || loading || Boolean(loadingError)}
          >
            {pending ? "保存中…" : "保存报价"}
          </button>
        </div>
      </aside>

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
                      {product.code} · {product.nameCn || product.name}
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
    </div>
  );
}
