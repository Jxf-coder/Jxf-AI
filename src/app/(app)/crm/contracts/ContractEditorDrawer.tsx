"use client";

import { useEffect, useMemo, useState, useTransition } from "react";

import {
  ArrowDown,
  ArrowUp,
  Download,
  History,
  PackageCheck,
  Paperclip,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";

import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, fieldLabel, input, meta } from "@/components/knowledge/tokens";

import {
  deleteContractDocument,
  saveContract,
  saveContractPlans,
  updateContractStatus,
  type ContractItemInput,
  type ContractMilestoneInput,
  type ContractPaymentPlanInput,
} from "./actions";
import { ContractHistoryModal } from "./ContractHistoryModal";
import { ContractShipmentModal } from "./ContractShipmentModal";
import {
  loadContractContacts,
  loadContractDetail,
  loadContractDocuments,
  loadContractFormOptions,
  searchContractProducts,
} from "./form-actions";
import type {
  ContractContactOption,
  ContractDetail,
  ContractFormOptions,
  ContractProductOption,
} from "./types";

const CURRENCY_OPTIONS = ["USD", "EUR", "CNY", "GBP", "JPY", "AUD", "CAD", "HKD"];
const PRICE_TERM_OPTIONS = ["FOB", "CIF", "CFR", "EXW", "FCA", "DDP", "DAP"];
const TRANSPORT_OPTIONS = ["海运", "空运", "陆运", "快递", "多式联运"];
const EXECUTION_LABEL: Record<string, string> = {
  not_started: "未执行",
  partial: "部分出运",
  completed: "出运完成",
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
  shippedQty: string;
  remainingQty: string;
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
  contractDate: string;
  latestShipDate: string;
  accountId: string;
  contactId: string;
  salesUserId: string;
  accountAddress: string;
  exporter: string;
  exporterAddress: string;
  exporterPhone: string;
  transportMode: string;
  customsCode: string;
  portLoading: string;
  portDestination: string;
  currency: string;
  fxRate: string;
  internalFxRate: string;
  priceTerm: string;
  priceTermNote: string;
  paymentTerm: string;
  bankAccount: string;
  bankName: string;
  shippingDeadline: string;
  documentsNote: string;
  inspectionNote: string;
  specialNote: string;
  remark: string;
  expectedRatio: string;
  exporterSignature: string;
  importerSignature: string;
  approvalRequired: boolean;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function emptyHeader(): HeaderState {
  return {
    contractDate: today(),
    latestShipDate: "",
    accountId: "",
    contactId: "",
    salesUserId: "",
    accountAddress: "",
    exporter: "",
    exporterAddress: "",
    exporterPhone: "",
    transportMode: "海运",
    customsCode: "",
    portLoading: "",
    portDestination: "",
    currency: "USD",
    fxRate: "",
    internalFxRate: "",
    priceTerm: "FOB",
    priceTermNote: "",
    paymentTerm: "",
    bankAccount: "",
    bankName: "",
    shippingDeadline: "",
    documentsNote: "",
    inspectionNote: "",
    specialNote: "",
    remark: "",
    expectedRatio: "",
    exporterSignature: "",
    importerSignature: "",
    approvalRequired: true,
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
    shippedQty: "0",
    remainingQty: "1",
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

function toEditable(detail: ContractDetail): EditableItem[] {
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
    shippedQty: item.shippedQty,
    remainingQty: item.remainingQty,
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

export function ContractEditorDrawer({
  open,
  contractId,
  onClose,
  onSaved,
  canApprove = false,
}: {
  open: boolean;
  contractId: string | null;
  onClose: () => void;
  onSaved: () => void;
  canApprove?: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [approvalPending, startApproval] = useTransition();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingError, setLoadingError] = useState("");
  const [notice, setNotice] = useState("");
  const [header, setHeader] = useState<HeaderState>(emptyHeader);
  const [items, setItems] = useState<EditableItem[]>([emptyItem()]);
  const [options, setOptions] = useState<ContractFormOptions>({ accounts: [], members: [] });
  const [contacts, setContacts] = useState<ContractContactOption[]>([]);
  const [showExtra, setShowExtra] = useState(false);
  const [productPickerOpen, setProductPickerOpen] = useState(false);
  const [productKeyword, setProductKeyword] = useState("");
  const [productResults, setProductResults] = useState<ContractProductOption[]>([]);
  const [productSearching, setProductSearching] = useState(false);
  const [detail, setDetail] = useState<ContractDetail | null>(null);
  const [documents, setDocuments] = useState<ContractDetail["documents"]>([]);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shipmentOpen, setShipmentOpen] = useState(false);
  const [tab, setTab] = useState<"items" | "display" | "terms" | "other" | "plans" | "paymentPlans" | "docs" | "shipments">("items");
  const [displayInfo, setDisplayInfo] = useState<Record<string, string>>({});
  const [termsInfo, setTermsInfo] = useState<Record<string, string>>({});
  const [otherInfo, setOtherInfo] = useState<Record<string, string>>({});
  const [milestones, setMilestones] = useState<ContractMilestoneInput[]>([]);
  const [paymentPlans, setPaymentPlans] = useState<ContractPaymentPlanInput[]>([]);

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
    setProductPickerOpen(false);
    setTab("items");
    setLoading(true);

    (async () => {
      try {
        const [formOptions, contractDetail] = await Promise.all([
          loadContractFormOptions(),
          contractId ? loadContractDetail(contractId) : Promise.resolve(null),
        ]);
        if (cancelled) {
          return;
        }
        setOptions(formOptions);
        if (contractId) {
          if (!contractDetail) {
            setLoadingError("合同不存在或你无权查看");
            setDetail(null);
            setLoading(false);
            return;
          }
          setDetail(contractDetail);
          setDocuments(contractDetail.documents);
          setDisplayInfo(contractDetail.displayInfo);
          setTermsInfo(contractDetail.terms);
          setOtherInfo(contractDetail.otherInfo);
          setMilestones(
            contractDetail.milestones.map((item) => ({
              name: item.name,
              plannedDate: item.plannedDate,
              actualDate: item.actualDate,
              status: item.status,
              remark: item.remark,
            })),
          );
          setPaymentPlans(
            contractDetail.paymentPlans.map((item) => ({
              name: item.name,
              dueDate: item.dueDate,
              ratio: item.ratio,
              amount: item.amount,
              status: item.status,
              remark: item.remark,
            })),
          );
          setHeader({
            contractDate: contractDetail.contractDate,
            latestShipDate: contractDetail.latestShipDate,
            accountId: contractDetail.accountId,
            contactId: contractDetail.contactId,
            salesUserId: contractDetail.salesUserId,
            accountAddress: contractDetail.accountAddress,
            exporter: contractDetail.exporter,
            exporterAddress: contractDetail.exporterAddress,
            exporterPhone: contractDetail.exporterPhone,
            transportMode: contractDetail.transportMode || "海运",
            customsCode: contractDetail.customsCode,
            portLoading: contractDetail.portLoading,
            portDestination: contractDetail.portDestination,
            currency: contractDetail.currency,
            fxRate: contractDetail.fxRate,
            internalFxRate: contractDetail.internalFxRate,
            priceTerm: contractDetail.priceTerm,
            priceTermNote: contractDetail.priceTermNote,
            paymentTerm: contractDetail.paymentTerm,
            bankAccount: contractDetail.bankAccount,
            bankName: contractDetail.bankName,
            shippingDeadline: contractDetail.shippingDeadline,
            documentsNote: contractDetail.documentsNote,
            inspectionNote: contractDetail.inspectionNote,
            specialNote: contractDetail.specialNote,
            remark: contractDetail.remark,
            expectedRatio: contractDetail.expectedRatio,
            exporterSignature: contractDetail.exporterSignature,
            importerSignature: contractDetail.importerSignature,
            approvalRequired: contractDetail.approvalRequired,
          });
          setItems(contractDetail.items.length > 0 ? toEditable(contractDetail) : [emptyItem()]);
          const contactList = await loadContractContacts(contractDetail.accountId).catch(() => []);
          if (!cancelled) {
            setContacts(contactList);
          }
        } else {
          setDetail(null);
          setDocuments([]);
          setDisplayInfo({});
          setTermsInfo({});
          setOtherInfo({});
          setMilestones([]);
          setPaymentPlans([]);
          setHeader(emptyHeader());
          setItems([emptyItem()]);
          setContacts([]);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadingError(error instanceof Error ? error.message : "加载合同失败");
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
  }, [open, contractId]);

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
  // 预计收汇比例仅做内部估算：合同金额 × 比例，不参与应收与收款计划的自动计算
  const expectedCollection = useMemo(() => {
    const ratio = Number(header.expectedRatio);
    if (!header.expectedRatio.trim() || !Number.isFinite(ratio) || ratio <= 0) {
      return 0;
    }
    return Math.round(total * ratio) / 100;
  }, [header.expectedRatio, total]);

  function updateItem(index: number, patch: Partial<EditableItem>) {
    setItems((current) => current.map((item, rowIndex) => (rowIndex === index ? { ...item, ...patch } : item)));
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
      setContacts(await loadContractContacts(accountId));
    } catch {
      setContacts([]);
    }
  }

  async function searchProducts() {
    setProductSearching(true);
    try {
      setProductResults(await searchContractProducts(productKeyword));
    } catch (error) {
      toast(error instanceof Error ? error.message : "产品搜索失败", "error");
      setProductResults([]);
    } finally {
      setProductSearching(false);
    }
  }

  function appendProduct(product: ContractProductOption) {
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

  function exportItems() {
    const rows = items.filter((item) => item.productCode || item.nameCn || item.unitPrice);
    if (rows.length === 0) {
      toast("没有可导出的产品明细", "error");
      return;
    }
    const header = ["产品代码", "客户方货号", "海关代码", "中文品名", "英文品名", "中文规格", "单位", "单价", "数量", "金额", "备注"];
    const lines = rows.map((item) => [
      item.productCode,
      item.customerSku,
      item.hsCode,
      item.nameCn,
      item.nameEn,
      item.specCn,
      item.unit,
      item.unitPrice,
      item.qty,
      lineAmount(item).toFixed(2),
      item.remark,
    ]);
    const csv = [header, ...lines]
      .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\r\n");
    const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${detail?.code ?? "contract"}-items.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copyItems() {
    const rows = items.filter((item) => item.productCode || item.nameCn || item.unitPrice);
    if (rows.length === 0) {
      toast("没有可复制的产品明细", "error");
      return;
    }
    const text = rows
      .map((item) =>
        [item.productCode, item.customerSku, item.hsCode, item.nameCn, item.nameEn, item.specCn, item.unit, item.unitPrice, item.qty].join("\t"),
      )
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast("产品明细已复制到剪贴板");
    } catch {
      toast("浏览器不允许访问剪贴板", "error");
    }
  }

  async function importItems(file: File) {
    const raw = await file.text();
    const lines = raw.split(/\r?\n/).filter((line) => line.trim());
    if (lines.length === 0) {
      toast("文件为空", "error");
      return;
    }
    const delimiter = lines[0].includes("\t") ? "\t" : ",";
    const start = /产品代码|product/i.test(lines[0]) ? 1 : 0;
    const parsed: EditableItem[] = [];
    for (const line of lines.slice(start)) {
      const cells = line.split(delimiter).map((cell) => cell.replace(/^"|"$/g, "").trim());
      const next = emptyItem();
      next.productCode = cells[0] ?? "";
      next.customerSku = cells[1] ?? "";
      next.hsCode = cells[2] ?? "";
      next.nameCn = cells[3] ?? "";
      next.nameEn = cells[4] ?? "";
      next.specCn = cells[5] ?? "";
      next.unit = cells[6] ?? "";
      next.unitPrice = cells[7] ?? "";
      next.qty = cells[8] ?? "1";
      if (next.productCode || next.nameCn) {
        parsed.push(next);
      }
    }
    if (parsed.length === 0) {
      toast("没有识别到有效明细", "error");
      return;
    }
    setItems((current) => {
      const blank = current.length === 1 && !current[0].productCode && !current[0].nameCn;
      return blank ? parsed : [...current, ...parsed];
    });
    toast(`已导入 ${parsed.length} 行明细`);
  }

  async function uploadDocument(file: File) {
    if (!detail?.id) {
      return;
    }
    setDocumentBusy(true);
    try {
      const form = new FormData();
      form.set("contractId", detail.id);
      form.set("file", file);
      const response = await fetch("/api/crm/contracts/documents/upload", { method: "POST", body: form });
      const payload = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || payload.message || "上传失败");
      }
      toast(payload.message || "文件已上传");
      setDocuments(await loadContractDocuments(detail.id));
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
      const result = await deleteContractDocument(documentId);
      if (!result.ok) {
        throw new Error(result.message);
      }
      toast(result.message);
      setDocuments(await loadContractDocuments(detail.id));
    } catch (error) {
      toast(error instanceof Error ? error.message : "删除失败", "error");
    } finally {
      setDocumentBusy(false);
    }
  }

  async function refreshShips() {
    if (!detail?.id) {
      return;
    }
    try {
      const loaded = await loadContractDetail(detail.id);
      if (loaded) {
        setDetail(loaded);
        setDocuments(loaded.documents);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : "刷新出货记录失败", "error");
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
      displayInfo,
      terms: termsInfo,
      otherInfo,
      items: filled.map<ContractItemInput>((item) => ({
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
      })),
    };

    startTransition(async () => {
      const result = await saveContract(payload);
      if (!result.ok) {
        setNotice(result.message);
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      onSaved();
    });
  }

  function decide(action: "approve" | "reject", reason = "") {
    if (!detail) {
      return;
    }
    startApproval(async () => {
      const result = await updateContractStatus(detail.id, action, action === "reject" ? reason : "");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setRejectOpen(false);
        onSaved();
      }
    });
  }

  function openReject() {
    setRejectReason("");
    setRejectOpen(true);
  }

  function savePlans() {
    if (!detail) {
      return;
    }
    startTransition(async () => {
      const result = await saveContractPlans(detail.id, milestones, paymentPlans);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        const loaded = await loadContractDetail(detail.id);
        if (loaded) {
          setDetail(loaded);
          setMilestones(
            loaded.milestones.map((item) => ({
              name: item.name,
              plannedDate: item.plannedDate,
              actualDate: item.actualDate,
              status: item.status,
              remark: item.remark,
            })),
          );
          setPaymentPlans(
            loaded.paymentPlans.map((item) => ({
              name: item.name,
              dueDate: item.dueDate,
              ratio: item.ratio,
              amount: item.amount,
              status: item.status,
              remark: item.remark,
            })),
          );
        }
      }
    });
  }

  if (!open) {
    return null;
  }

  const cellInput =
    "w-full rounded-lg border-0 bg-transparent px-1.5 py-1 text-[12px] text-zinc-900 outline-none transition-colors hover:bg-apple-canvas focus:bg-white focus:ring-2 focus:ring-apple-blue/20";
  const th =
    "whitespace-nowrap border-b border-black/[0.06] bg-white px-2 py-2 text-left text-[11px] font-semibold text-zinc-500";
  const readonly = Boolean(
    detail && !["draft", "rejected", "revising"].includes(detail.status),
  );
  // 计划与收款计划属于执行期数据：审批通过、出货中、已完成都可继续维护实际进度
  const planReadonly = Boolean(
    detail && !["draft", "rejected", "revising", "approved", "shipping", "completed"].includes(detail.status),
  );

  return (
    <div className="fixed inset-0 z-[95]" role="dialog" aria-modal="true" aria-label="合同编辑">
      <button
        type="button"
        aria-label="关闭合同编辑"
        className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
        onClick={() => {
          if (!pending) onClose();
        }}
      />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-6xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] motion-reduce:animate-none sm:rounded-l-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
              {detail ? `合同 ${detail.code}` : "新建合同"}
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              {detail
                ? `状态 ${detail.status} · 执行 ${EXECUTION_LABEL[detail.executionStatus] ?? detail.executionStatus} · 第 ${detail.revisionNo} 版${readonly ? " · 非草稿只读" : ""}`
                : "保存后生成合同号；金额与明细为合同快照，不回写报价或产品档案"}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {detail ? (
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-800"
              >
                <History className="h-3.5 w-3.5" />
                修改历史
              </button>
            ) : null}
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
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="animate-pulse space-y-3" role="status" aria-label="正在加载合同">
              <div className="grid gap-3 sm:grid-cols-4">
                {Array.from({ length: 8 }).map((_, index) => (
                  <span key={index} className="h-9 rounded-xl bg-black/[0.05]" />
                ))}
              </div>
              <span className="block h-40 rounded-xl bg-black/[0.04]" />
            </div>
          ) : loadingError ? (
            <p className="rounded-2xl bg-rose-50 px-4 py-3 text-[13px] text-rose-600">{loadingError}</p>
          ) : (
            <>
              <div className="grid gap-3.5 md:grid-cols-2 xl:grid-cols-4">
                <label>
                  <span className={fieldLabel}>合同号</span>
                  <div className={`${input} flex items-center text-zinc-500`}>{detail?.code ?? "保存后自动生成"}</div>
                </label>
                <label>
                  <span className={fieldLabel}>签约日期 *</span>
                  <input
                    type="date"
                    className={input}
                    disabled={readonly}
                    value={header.contractDate}
                    onChange={(event) => setHeader((current) => ({ ...current, contractDate: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>最迟出口日期</span>
                  <input
                    type="date"
                    className={input}
                    disabled={readonly}
                    value={header.latestShipDate}
                    onChange={(event) => setHeader((current) => ({ ...current, latestShipDate: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>客户 *</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly}
                    value={header.accountId}
                    onValueChange={changeAccount}
                    options={[
                      { value: "", label: "请选择客户" },
                      ...options.accounts.map((account) => ({
                        value: account.id,
                        label: `${account.name}${account.code ? ` · ${account.code}` : ""}`,
                      })),
                    ]}
                  />
                </label>
                <label className="md:col-span-2">
                  <span className={fieldLabel}>客户地址</span>
                  <input
                    className={input}
                    maxLength={300}
                    disabled={readonly}
                    value={header.accountAddress}
                    onChange={(event) => setHeader((current) => ({ ...current, accountAddress: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>联系人</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly}
                    value={header.contactId}
                    onValueChange={(value) => setHeader((current) => ({ ...current, contactId: value }))}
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
                    disabled={readonly}
                    value={header.salesUserId}
                    onValueChange={(value) => setHeader((current) => ({ ...current, salesUserId: value }))}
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
                  <span className={fieldLabel}>运输方式</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly}
                    value={header.transportMode}
                    onValueChange={(value) => setHeader((current) => ({ ...current, transportMode: value }))}
                    options={TRANSPORT_OPTIONS.map((mode) => ({ value: mode, label: mode }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>合同海关编码</span>
                  <input
                    className={input}
                    maxLength={40}
                    disabled={readonly}
                    value={header.customsCode}
                    onChange={(event) => setHeader((current) => ({ ...current, customsCode: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>出口公司</span>
                  <input
                    className={input}
                    maxLength={160}
                    disabled={readonly}
                    value={header.exporter}
                    onChange={(event) => setHeader((current) => ({ ...current, exporter: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>出口公司电话</span>
                  <input
                    className={input}
                    maxLength={60}
                    disabled={readonly}
                    value={header.exporterPhone}
                    onChange={(event) => setHeader((current) => ({ ...current, exporterPhone: event.target.value }))}
                  />
                </label>
                <label className="md:col-span-2">
                  <span className={fieldLabel}>出口公司地址</span>
                  <input
                    className={input}
                    maxLength={300}
                    disabled={readonly}
                    value={header.exporterAddress}
                    onChange={(event) => setHeader((current) => ({ ...current, exporterAddress: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>装运口岸</span>
                  <input
                    className={input}
                    maxLength={120}
                    disabled={readonly}
                    value={header.portLoading}
                    onChange={(event) => setHeader((current) => ({ ...current, portLoading: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>目的口岸</span>
                  <input
                    className={input}
                    maxLength={120}
                    disabled={readonly}
                    value={header.portDestination}
                    onChange={(event) => setHeader((current) => ({ ...current, portDestination: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>币种</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly}
                    value={header.currency}
                    onValueChange={(value) => setHeader((current) => ({ ...current, currency: value }))}
                    options={CURRENCY_OPTIONS.map((currency) => ({ value: currency, label: currency }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>预计收汇比例（%）</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    placeholder="0-100"
                    disabled={readonly}
                    value={header.expectedRatio}
                    onChange={(event) => setHeader((current) => ({ ...current, expectedRatio: event.target.value }))}
                  />
                  <span className="mt-1 block text-[11px] leading-4 text-zinc-400">
                    内部估算，不打印在对外合同上
                    {expectedCollection > 0 ? `；预计收汇 ${header.currency} ${expectedCollection.toFixed(2)}` : ""}
                  </span>
                </label>
                <label>
                  <span className={fieldLabel}>合同总金额</span>
                  <div className={`${input} flex items-center tabular-nums text-zinc-500`}>
                    {header.currency} {total.toFixed(2)}
                  </div>
                </label>
                <label>
                  <span className={fieldLabel}>汇率（折人民币）</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    disabled={readonly}
                    value={header.fxRate}
                    onChange={(event) => setHeader((current) => ({ ...current, fxRate: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>内部锁汇汇率（敏感）</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    disabled={readonly}
                    value={header.internalFxRate}
                    onChange={(event) => setHeader((current) => ({ ...current, internalFxRate: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>价格条款</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly}
                    value={header.priceTerm}
                    onValueChange={(value) => setHeader((current) => ({ ...current, priceTerm: value }))}
                    options={[{ value: "", label: "不指定" }, ...PRICE_TERM_OPTIONS.map((term) => ({ value: term, label: term }))]}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>价格条款说明</span>
                  <input
                    className={input}
                    maxLength={500}
                    disabled={readonly}
                    value={header.priceTermNote}
                    onChange={(event) => setHeader((current) => ({ ...current, priceTermNote: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>付款方式</span>
                  <input
                    className={input}
                    maxLength={120}
                    disabled={readonly}
                    value={header.paymentTerm}
                    onChange={(event) => setHeader((current) => ({ ...current, paymentTerm: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>装运期限</span>
                  <input
                    className={input}
                    maxLength={120}
                    disabled={readonly}
                    value={header.shippingDeadline}
                    onChange={(event) => setHeader((current) => ({ ...current, shippingDeadline: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>收款账号</span>
                  <input
                    className={input}
                    maxLength={160}
                    disabled={readonly}
                    value={header.bankAccount}
                    onChange={(event) => setHeader((current) => ({ ...current, bankAccount: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>开户行</span>
                  <input
                    className={input}
                    maxLength={160}
                    disabled={readonly}
                    value={header.bankName}
                    onChange={(event) => setHeader((current) => ({ ...current, bankName: event.target.value }))}
                  />
                </label>
                <label className="md:col-span-2">
                  <span className={fieldLabel}>出口运输单据</span>
                  <input
                    className={input}
                    maxLength={500}
                    disabled={readonly}
                    value={header.documentsNote}
                    onChange={(event) => setHeader((current) => ({ ...current, documentsNote: event.target.value }))}
                  />
                </label>
                <label className="md:col-span-2">
                  <span className={fieldLabel}>货物质检单</span>
                  <input
                    className={input}
                    maxLength={500}
                    disabled={readonly}
                    value={header.inspectionNote}
                    onChange={(event) => setHeader((current) => ({ ...current, inspectionNote: event.target.value }))}
                  />
                </label>
                <label className="md:col-span-2 xl:col-span-4">
                  <span className={fieldLabel}>合同特殊说明</span>
                  <textarea
                    className={`${input} min-h-[64px] resize-y`}
                    maxLength={2000}
                    disabled={readonly}
                    value={header.specialNote}
                    onChange={(event) => setHeader((current) => ({ ...current, specialNote: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>出口公司签章</span>
                  <input
                    className={input}
                    maxLength={120}
                    disabled={readonly}
                    value={header.exporterSignature}
                    onChange={(event) => setHeader((current) => ({ ...current, exporterSignature: event.target.value }))}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>进口公司签章</span>
                  <input
                    className={input}
                    maxLength={120}
                    disabled={readonly}
                    value={header.importerSignature}
                    onChange={(event) => setHeader((current) => ({ ...current, importerSignature: event.target.value }))}
                  />
                </label>
                {canApprove ? (
                  <label className="flex items-center gap-2 md:col-span-2 xl:col-span-4">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                      checked={!header.approvalRequired}
                      disabled={readonly}
                      onChange={(event) =>
                        setHeader((current) => ({ ...current, approvalRequired: !event.target.checked }))
                      }
                    />
                    <span className="text-[12px] text-zinc-600">无需审批（提交后直接生效）</span>
                  </label>
                ) : null}
                <label className="md:col-span-2 xl:col-span-4">
                  <span className={fieldLabel}>备注</span>
                  <textarea
                    className={`${input} min-h-[64px] resize-y`}
                    maxLength={2000}
                    disabled={readonly}
                    value={header.remark}
                    onChange={(event) => setHeader((current) => ({ ...current, remark: event.target.value }))}
                  />
                </label>
              </div>

              <div className="mt-5 flex flex-wrap items-center gap-1.5 border-b border-black/[0.06] pb-2">
                {[
                  { key: "items", label: "产品明细" },
                  { key: "display", label: "显示信息" },
                  { key: "terms", label: "合同条款" },
                  { key: "plans", label: "合同计划" },
                  { key: "paymentPlans", label: "收款计划" },
                  { key: "other", label: "其它" },
                  { key: "docs", label: "相关文件" },
                  { key: "shipments", label: "出货记录" },
                ].map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setTab(item.key as typeof tab)}
                    className={`rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                      tab === item.key
                        ? "bg-apple-blue-soft text-apple-blue"
                        : "text-zinc-500 hover:bg-apple-canvas hover:text-zinc-800"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {tab === "items" ? (
                <>
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <h3 className="text-[13px] font-semibold text-zinc-900">产品明细</h3>
                <span className={meta}>{items.length} 行</span>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint disabled:opacity-40"
                    disabled={readonly}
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
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint disabled:opacity-40"
                    disabled={readonly}
                    onClick={() => setItems((current) => [...current, emptyItem()])}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加空行
                  </button>
                  <label
                    className={`inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium transition-colors ${
                      readonly ? "pointer-events-none text-zinc-400" : "text-zinc-700 hover:bg-apple-hover-tint"
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    导入明细
                    <input
                      type="file"
                      accept=".csv,.tsv,.txt"
                      className="hidden"
                      disabled={readonly}
                      onChange={async (event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (file) {
                          await importItems(file);
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                    onClick={exportItems}
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出明细
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                    onClick={() => void copyItems()}
                  >
                    复制明细
                  </button>
                  <label className="inline-flex items-center gap-1.5 text-[12px] text-zinc-600">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                      checked={showExtra}
                      onChange={(event) => setShowExtra(event.target.checked)}
                    />
                    包装与扩展列
                  </label>
                </div>
              </div>

              <div className="mt-2 overflow-x-auto rounded-xl border border-black/[0.06]">
                <table className="w-full min-w-[1800px] table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th className={`${th} w-9 text-center`}>#</th>
                      <th className={`${th} w-[110px]`}>产品代码</th>
                      <th className={`${th} w-14 text-center`}>图片</th>
                      <th className={`${th} w-[110px]`}>客户方货号</th>
                      <th className={`${th} w-[100px]`}>海关代码</th>
                      <th className={`${th} w-[150px]`}>中文品名</th>
                      <th className={`${th} w-[140px]`}>英文品名</th>
                      <th className={`${th} w-[130px]`}>中文规格</th>
                      <th className={`${th} w-[90px]`}>包装数量</th>
                      <th className={`${th} w-[80px]`}>箱数</th>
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
                      <th className={`${th} w-[120px]`}>备注</th>
                      <th className={`${th} sticky right-0 z-[1] w-[86px] bg-white text-center shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.25)]`}>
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
                            disabled={readonly}
                            value={item.productCode}
                            onChange={(event) => updateItem(index, { productCode: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1 text-center">
                          {item.productId && item.imageKey ? (
                            <img
                              src={`/api/crm/products/image/${item.productId}`}
                              alt=""
                              className="mx-auto h-8 w-8 rounded-lg object-cover"
                            />
                          ) : (
                            <span className="text-[10px] text-zinc-300">—</span>
                          )}
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={80}
                            disabled={readonly}
                            value={item.customerSku}
                            onChange={(event) => updateItem(index, { customerSku: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={40}
                            disabled={readonly}
                            value={item.hsCode}
                            onChange={(event) => updateItem(index, { hsCode: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={200}
                            disabled={readonly}
                            value={item.nameCn}
                            onChange={(event) => updateItem(index, { nameCn: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={200}
                            disabled={readonly}
                            value={item.nameEn}
                            onChange={(event) => updateItem(index, { nameEn: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            maxLength={200}
                            disabled={readonly}
                            value={item.specCn}
                            onChange={(event) => updateItem(index, { specCn: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            inputMode="decimal"
                            disabled={readonly}
                            value={item.packQty}
                            onChange={(event) => updateItem(index, { packQty: event.target.value })}
                          />
                        </td>
                        <td className="px-1 py-1">
                          <input
                            className={cellInput}
                            inputMode="decimal"
                            disabled={readonly}
                            value={item.cartonQty}
                            onChange={(event) => updateItem(index, { cartonQty: event.target.value })}
                          />
                        </td>
                        {showExtra ? (
                          <>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={120} disabled={readonly} value={item.model} onChange={(event) => updateItem(index, { model: event.target.value })} />
                            </td>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={120} disabled={readonly} value={item.material} onChange={(event) => updateItem(index, { material: event.target.value })} />
                            </td>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={120} disabled={readonly} value={item.brand} onChange={(event) => updateItem(index, { brand: event.target.value })} />
                            </td>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={80} disabled={readonly} value={item.leadTime} onChange={(event) => updateItem(index, { leadTime: event.target.value })} />
                            </td>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={80} disabled={readonly} value={item.moq} onChange={(event) => updateItem(index, { moq: event.target.value })} />
                            </td>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={120} disabled={readonly} value={item.cartonSpec} onChange={(event) => updateItem(index, { cartonSpec: event.target.value })} />
                            </td>
                          </>
                        ) : null}
                        <td className="px-1 py-1">
                          <input className={cellInput} maxLength={24} disabled={readonly} value={item.unit} onChange={(event) => updateItem(index, { unit: event.target.value })} />
                        </td>
                        <td className="px-1 py-1">
                          <input className={`${cellInput} text-right tabular-nums`} inputMode="decimal" disabled={readonly} value={item.unitPrice} onChange={(event) => updateItem(index, { unitPrice: event.target.value })} />
                        </td>
                        <td className="px-1 py-1">
                          <input className={`${cellInput} text-right tabular-nums`} inputMode="decimal" disabled={readonly} value={item.qty} onChange={(event) => updateItem(index, { qty: event.target.value })} />
                        </td>
                        <td className="px-2 py-1 text-right text-[12px] tabular-nums text-zinc-900">{lineAmount(item).toFixed(2)}</td>
                        <td className="px-1 py-1">
                          <input className={cellInput} maxLength={500} disabled={readonly} value={item.remark} onChange={(event) => updateItem(index, { remark: event.target.value })} />
                        </td>
                        <td className="sticky right-0 z-[1] bg-white px-2 py-1 shadow-[-10px_0_12px_-12px_rgba(0,0,0,0.25)]">
                          <div className="flex items-center justify-center gap-0.5">
                            <button
                              type="button"
                              aria-label="上移"
                              title="上移"
                              disabled={readonly || index === 0}
                              onClick={() => moveItem(index, index - 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas disabled:opacity-30"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label="下移"
                              title="下移"
                              disabled={readonly || index === items.length - 1}
                              onClick={() => moveItem(index, index + 1)}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas disabled:opacity-30"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label="删除该行"
                              title="删除该行"
                              disabled={readonly}
                              onClick={() =>
                                setItems((current) =>
                                  current.length === 1 ? [emptyItem()] : current.filter((_, rowIndex) => rowIndex !== index),
                                )
                              }
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-rose-500 transition-colors hover:bg-rose-50 disabled:opacity-30"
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
                <span className="text-[11px] text-zinc-400">合同金额为转合同时的签约快照。</span>
                <span className="text-[13px] text-zinc-600">
                  合计：
                  <span className="ml-1 text-[15px] font-semibold tabular-nums text-zinc-900">
                    {header.currency} {total.toFixed(2)}
                  </span>
                </span>
              </div>
                </>
              ) : null}

              {tab === "display" ? (
                <div className="mt-4 grid gap-3.5 md:grid-cols-2">
                  {[
                    { key: "consignee", label: "收货人" },
                    { key: "notifyParty", label: "通知人" },
                    { key: "deliveryAddress", label: "收货地址" },
                    { key: "shippingMarks", label: "唛头" },
                    { key: "packingNote", label: "包装说明" },
                    { key: "displayNote", label: "其它显示信息" },
                  ].map((field) => (
                    <label key={field.key} className={field.key === "displayNote" ? "md:col-span-2" : ""}>
                      <span className={fieldLabel}>{field.label}</span>
                      <input
                        className={input}
                        maxLength={500}
                        disabled={readonly}
                        value={displayInfo[field.key] ?? ""}
                        onChange={(event) =>
                          setDisplayInfo((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      />
                    </label>
                  ))}
                </div>
              ) : null}

              {tab === "terms" ? (
                <div className="mt-4 grid gap-3.5 md:grid-cols-2">
                  {[
                    { key: "quality", label: "质量条款" },
                    { key: "packing", label: "包装条款" },
                    { key: "insurance", label: "保险条款" },
                    { key: "inspection", label: "检验条款" },
                    { key: "forceMajeure", label: "不可抗力" },
                    { key: "arbitration", label: "仲裁与争议" },
                  ].map((field) => (
                    <label key={field.key}>
                      <span className={fieldLabel}>{field.label}</span>
                      <textarea
                        className={`${input} min-h-[64px] resize-y`}
                        maxLength={2000}
                        disabled={readonly}
                        value={termsInfo[field.key] ?? ""}
                        onChange={(event) =>
                          setTermsInfo((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      />
                    </label>
                  ))}
                </div>
              ) : null}

              {tab === "plans" ? (
                <div className="mt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[13px] font-semibold text-zinc-900">合同计划</h3>
                    <span className={meta}>{milestones.length} 条</span>
                    <div className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        className="rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint disabled:opacity-40"
                        disabled={planReadonly}
                        onClick={() =>
                          setMilestones((current) => [
                            ...current,
                            { name: "", plannedDate: "", actualDate: "", status: "pending", remark: "" },
                          ])
                        }
                      >
                        <Plus className="mr-1 inline h-3.5 w-3.5" />
                        添加计划
                      </button>
                      <button type="button" className={btnBlue} disabled={planReadonly || pending} onClick={savePlans}>
                        {pending ? "保存中…" : "保存计划"}
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 overflow-x-auto rounded-xl border border-black/[0.06]">
                    <table className="w-full min-w-[860px] table-fixed border-collapse text-[12px]">
                      <thead>
                        <tr className="bg-apple-canvas text-left text-zinc-500">
                          <th className="w-10 px-2 py-2 font-medium">#</th>
                          <th className="px-2 py-2 font-medium">计划名称</th>
                          <th className="w-36 px-2 py-2 font-medium">计划日期</th>
                          <th className="w-36 px-2 py-2 font-medium">实际日期</th>
                          <th className="w-28 px-2 py-2 font-medium">状态</th>
                          <th className="px-2 py-2 font-medium">备注</th>
                          <th className="w-12 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {milestones.map((item, index) => (
                          <tr key={index} className="border-t border-black/[0.04]">
                            <td className="px-2 py-1 text-zinc-400">{index + 1}</td>
                            <td className="px-2 py-1">
                              <input
                                className={`${input} h-8`}
                                maxLength={120}
                                disabled={planReadonly}
                                value={item.name}
                                onChange={(event) =>
                                  setMilestones((current) =>
                                    current.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                type="date"
                                className={`${input} h-8`}
                                disabled={planReadonly}
                                value={item.plannedDate}
                                onChange={(event) =>
                                  setMilestones((current) =>
                                    current.map((row, i) =>
                                      i === index ? { ...row, plannedDate: event.target.value } : row,
                                    ),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                type="date"
                                className={`${input} h-8`}
                                disabled={planReadonly}
                                value={item.actualDate}
                                onChange={(event) =>
                                  setMilestones((current) =>
                                    current.map((row, i) =>
                                      i === index ? { ...row, actualDate: event.target.value } : row,
                                    ),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <Select
                                field
                                className="w-full"
                                disabled={planReadonly}
                                value={item.status}
                                onValueChange={(value) =>
                                  setMilestones((current) =>
                                    current.map((row, i) => (i === index ? { ...row, status: value } : row)),
                                  )
                                }
                                options={[
                                  { value: "pending", label: "待完成" },
                                  { value: "done", label: "已完成" },
                                  { value: "delayed", label: "已延期" },
                                ]}
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                className={`${input} h-8`}
                                maxLength={500}
                                disabled={planReadonly}
                                value={item.remark}
                                onChange={(event) =>
                                  setMilestones((current) =>
                                    current.map((row, i) => (i === index ? { ...row, remark: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1 text-center">
                              <button
                                type="button"
                                className="rounded-lg p-1 text-rose-500 hover:bg-rose-50 disabled:opacity-30"
                                disabled={planReadonly}
                                onClick={() =>
                                  setMilestones((current) => current.filter((_, i) => i !== index))
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                        {milestones.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="px-2 py-6 text-center text-zinc-400">
                              还没有合同计划。
                            </td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {tab === "paymentPlans" ? (
                <div className="mt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[13px] font-semibold text-zinc-900">收款计划</h3>
                    <span className={meta}>{paymentPlans.length} 条</span>
                    <div className="ml-auto flex items-center gap-2">
                      <button
                        type="button"
                        className="rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint disabled:opacity-40"
                        disabled={planReadonly}
                        onClick={() =>
                          setPaymentPlans((current) => [
                            ...current,
                            { name: "", dueDate: "", ratio: "", amount: "", status: "planned", remark: "" },
                          ])
                        }
                      >
                        <Plus className="mr-1 inline h-3.5 w-3.5" />
                        添加收款
                      </button>
                      <button type="button" className={btnBlue} disabled={planReadonly || pending} onClick={savePlans}>
                        {pending ? "保存中…" : "保存收款计划"}
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 overflow-x-auto rounded-xl border border-black/[0.06]">
                    <table className="w-full min-w-[980px] table-fixed border-collapse text-[12px]">
                      <thead>
                        <tr className="bg-apple-canvas text-left text-zinc-500">
                          <th className="w-10 px-2 py-2 font-medium">#</th>
                          <th className="px-2 py-2 font-medium">收款名称</th>
                          <th className="w-36 px-2 py-2 font-medium">收款日期</th>
                          <th className="w-24 px-2 py-2 font-medium">比例 %</th>
                          <th className="w-32 px-2 py-2 font-medium">金额</th>
                          <th className="w-28 px-2 py-2 font-medium">状态</th>
                          <th className="px-2 py-2 font-medium">备注</th>
                          <th className="w-12 px-2 py-2" />
                        </tr>
                      </thead>
                      <tbody>
                        {paymentPlans.map((item, index) => (
                          <tr key={index} className="border-t border-black/[0.04]">
                            <td className="px-2 py-1 text-zinc-400">{index + 1}</td>
                            <td className="px-2 py-1">
                              <input
                                className={`${input} h-8`}
                                maxLength={120}
                                disabled={planReadonly}
                                value={item.name}
                                onChange={(event) =>
                                  setPaymentPlans((current) =>
                                    current.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                type="date"
                                className={`${input} h-8`}
                                disabled={planReadonly}
                                value={item.dueDate}
                                onChange={(event) =>
                                  setPaymentPlans((current) =>
                                    current.map((row, i) => (i === index ? { ...row, dueDate: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                className={`${input} h-8 text-right`}
                                inputMode="decimal"
                                disabled={planReadonly}
                                value={item.ratio}
                                onChange={(event) =>
                                  setPaymentPlans((current) =>
                                    current.map((row, i) => (i === index ? { ...row, ratio: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                className={`${input} h-8 text-right`}
                                inputMode="decimal"
                                disabled={planReadonly}
                                value={item.amount}
                                onChange={(event) =>
                                  setPaymentPlans((current) =>
                                    current.map((row, i) => (i === index ? { ...row, amount: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1">
                              <Select
                                field
                                className="w-full"
                                disabled={planReadonly}
                                value={item.status}
                                onValueChange={(value) =>
                                  setPaymentPlans((current) =>
                                    current.map((row, i) => (i === index ? { ...row, status: value } : row)),
                                  )
                                }
                                options={[
                                  { value: "planned", label: "计划中" },
                                  { value: "invoiced", label: "已开票" },
                                  { value: "received", label: "已收款" },
                                  { value: "overdue", label: "已逾期" },
                                ]}
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                className={`${input} h-8`}
                                maxLength={500}
                                disabled={planReadonly}
                                value={item.remark}
                                onChange={(event) =>
                                  setPaymentPlans((current) =>
                                    current.map((row, i) => (i === index ? { ...row, remark: event.target.value } : row)),
                                  )
                                }
                              />
                            </td>
                            <td className="px-2 py-1 text-center">
                              <button
                                type="button"
                                className="rounded-lg p-1 text-rose-500 hover:bg-rose-50 disabled:opacity-30"
                                disabled={planReadonly}
                                onClick={() =>
                                  setPaymentPlans((current) => current.filter((_, i) => i !== index))
                                }
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                        {paymentPlans.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-2 py-6 text-center text-zinc-400">
                              还没有收款计划。
                            </td>
                          </tr>
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              {tab === "other" ? (
                <div className="mt-4 grid gap-3.5 md:grid-cols-2">
                  {[
                    { key: "internalNote", label: "内部备注" },
                    { key: "sampleNote", label: "样品与打样" },
                    { key: "productionNote", label: "生产安排" },
                    { key: "customsNote", label: "报关与单证" },
                  ].map((field) => (
                    <label key={field.key}>
                      <span className={fieldLabel}>{field.label}</span>
                      <textarea
                        className={`${input} min-h-[64px] resize-y`}
                        maxLength={2000}
                        disabled={readonly}
                        value={otherInfo[field.key] ?? ""}
                        onChange={(event) =>
                          setOtherInfo((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      />
                    </label>
                  ))}
                </div>
              ) : null}

              {detail && tab === "docs" ? (
                <>
                  <section className="mt-3 rounded-2xl border border-black/[0.06]">
                    <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                      <Paperclip className="h-3.5 w-3.5 text-zinc-400" />
                      <h3 className="text-[13px] font-semibold text-zinc-900">相关文件</h3>
                      <span className={meta}>{documents.length} 个</span>
                      <label
                        className={`ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-medium transition-colors ${
                          documentBusy
                            ? "pointer-events-none bg-apple-canvas text-zinc-400"
                            : "bg-apple-canvas text-zinc-700 hover:bg-apple-hover-tint"
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        上传文件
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
                        还没有相关文件。可上传合同扫描件、客户确认件、单据等，作为合同附件留存。
                      </p>
                    ) : (
                      <ul className="divide-y divide-black/[0.04]">
                        {documents.map((document) => (
                          <li key={document.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                            <Paperclip className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                            <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-800">{document.name}</span>
                            <span className="shrink-0 text-[11px] tabular-nums text-zinc-400">
                              {(document.sizeBytes / 1024).toFixed(0)} KB
                            </span>
                            <a
                              href={`/api/crm/contracts/documents/${document.id}`}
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
                </>
              ) : null}

              {detail && tab === "shipments" ? (
                <>
                  <section className="mt-3 rounded-2xl border border-black/[0.06]">
                    <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                      <PackageCheck className="h-3.5 w-3.5 text-zinc-400" />
                      <h3 className="text-[13px] font-semibold text-zinc-900">出货记录</h3>
                      <span className={meta}>{detail.shipments.length} 条</span>
                      <span className="rounded-full bg-apple-canvas px-2 py-0.5 text-[11px] text-zinc-600">
                        {EXECUTION_LABEL[detail.executionStatus] ?? detail.executionStatus}
                      </span>
                      {detail.status === "approved" || detail.status === "shipping" ? (
                        <button
                          type="button"
                          className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-apple-hover-tint"
                          onClick={() => setShipmentOpen(true)}
                        >
                          <PackageCheck className="h-3.5 w-3.5" />
                          登记出货
                        </button>
                      ) : null}
                    </div>
                    {detail.shipments.length === 0 ? (
                      <p className="px-4 py-4 text-[12px] text-zinc-400">
                        还没有出货记录。审批通过后可在这里登记出货，系统自动回写未出数量与执行进度。
                      </p>
                    ) : (
                      <ul className="divide-y divide-black/[0.04]">
                        {detail.shipments.map((shipment) => (
                          <li key={shipment.id} className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-2 text-[12px]">
                              <span className="font-medium tabular-nums text-zinc-900">{shipment.shipDate || "—"}</span>
                              {shipment.invoiceNo ? <span className="text-zinc-600">发票 {shipment.invoiceNo}</span> : null}
                              {shipment.blNo ? <span className="text-zinc-600">提单 {shipment.blNo}</span> : null}
                              <span className={`${meta} ml-auto`}>{shipment.items.length} 行</span>
                            </div>
                            <p className="mt-1 truncate text-[11px] text-zinc-500">
                              {shipment.items
                                .map((item) => `${item.productCode || item.nameCn || "明细"} × ${item.qty}`)
                                .join("；") || "—"}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              ) : null}

              {notice ? (
                <p className="mt-3 rounded-2xl bg-rose-50 px-4 py-2.5 text-[12px] text-rose-600">{notice}</p>
              ) : null}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-black/[0.05] px-5 py-3.5">
          <button type="button" className={btnGhost} onClick={onClose} disabled={pending}>
            关闭
          </button>
          {canApprove && detail?.status === "pending_approval" ? (
            <>
              <button
                type="button"
                className={btnGhost}
                onClick={openReject}
                disabled={approvalPending || pending}
              >
                审批退回
              </button>
              <button
                type="button"
                className={btnBlue}
                onClick={() => decide("approve")}
                disabled={approvalPending || pending}
              >
                {approvalPending ? "处理中…" : "审批通过"}
              </button>
            </>
          ) : null}
          {!readonly ? (
            <button
              type="button"
              className={btnBlue}
              onClick={submit}
              disabled={pending || loading || Boolean(loadingError)}
            >
              {pending ? "保存中…" : "保存合同"}
            </button>
          ) : null}
        </div>
      </aside>

      <Modal
        open={productPickerOpen}
        title="从产品库选择"
        description="点击「添加」把产品带入合同明细，可连续添加多个"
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
            <p className="px-4 py-6 text-center text-[12px] text-zinc-400">没有匹配的产品，换个关键词再试。</p>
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

      {detail ? (
        <>
          <ContractShipmentModal
            open={shipmentOpen}
            contractId={detail.id}
            contractCode={detail.code}
            onClose={() => setShipmentOpen(false)}
            onSaved={() => void refreshShips()}
          />
          <ContractHistoryModal
            open={historyOpen}
            contractId={detail.id}
            contractCode={detail.code}
            onClose={() => setHistoryOpen(false)}
          />
        </>
      ) : null}

      <ConfirmDialog
        open={rejectOpen}
        title="审批退回"
        description={
          detail
            ? `「${detail.code}」将退回修改中，业务员可修改后重新提交。请填写退回原因。`
            : "请填写退回原因。"
        }
        confirmLabel="确认退回"
        danger
        pending={approvalPending}
        confirmDisabled={rejectReason.trim().length === 0}
        onCancel={() => {
          if (!approvalPending) {
            setRejectOpen(false);
          }
        }}
        onConfirm={() => decide("reject", rejectReason.trim())}
      >
        <textarea
          className={`${input} mt-3 min-h-[72px] resize-y`}
          maxLength={500}
          placeholder="填写退回原因（必填，最多 500 字）"
          value={rejectReason}
          onChange={(event) => setRejectReason(event.target.value)}
          disabled={approvalPending}
        />
      </ConfirmDialog>
    </div>
  );
}
