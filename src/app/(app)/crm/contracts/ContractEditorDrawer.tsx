"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Download,
  FileSpreadsheet,
  FileSignature,
  History,
  PackageCheck,
  Paperclip,
  Plus,
  Search,
  Send,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";

import { ComboInput } from "@/components/ui/combo-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select } from "@/components/ui/select";
import { Modal } from "@/components/ui/modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { SkeletonGroup } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { badge, btnBlue, btnGhost, fieldLabel, input, meta, type Tone } from "@/components/knowledge/tokens";
import { formatInputNumber, formatMoneyInput } from "@/lib/crm/outward-format";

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
  loadContractAudit,
  loadContractContactMembers,
  loadContractContacts,
  loadContractDetail,
  loadContractDocuments,
  loadContractFormOptions,
  loadContractLetterheads,
  searchContractProducts,
} from "./form-actions";
import type {
  ContractAuditItem,
  ContractContactOption,
  ContractDetail,
  ContractFormOptions,
  ContractLetterheadContactOption,
  ContractLetterheadOption,
  ContractProductOption,
} from "./types";

/** 字典选项超过该数量才启用可搜索下拉，少量选项用普通下拉即可 */
const SEARCHABLE_DICTIONARY_MIN = 10;
/** 选项未加载完成时的空字典，避免每个下拉各自判空 */
const EMPTY_DICTIONARIES: ContractFormOptions["dictionaries"] = {
  currency: [],
  priceTerm: [],
  portLoading: [],
  portDestination: [],
  paymentTerm: [],
  paymentMethod: [],
  transportMode: [],
  packagingType: [],
};
const EXECUTION_LABEL: Record<string, string> = {
  not_started: "未执行",
  partial: "部分出运",
  completed: "出运完成",
};

/** 英文合同条款段落：新模板 15 段 + 历史合同的旧字段，保证旧数据仍可编辑 */
const TERM_FIELDS: Array<{ key: string; label: string }> = [
  { key: "payment", label: "付款" },
  { key: "deliveryTime", label: "交货时间" },
  { key: "packing", label: "包装" },
  { key: "transshipment", label: "转运" },
  { key: "partialShipment", label: "分批装运" },
  { key: "portAndTradeTerms", label: "装运口岸与贸易术语" },
  { key: "qualityInspectionClaims", label: "质量检验与异议" },
  { key: "paymentDefault", label: "逾期付款" },
  { key: "retentionOfTitle", label: "所有权保留与风险转移" },
  { key: "buyerIntellectualProperty", label: "买方设计与知识产权" },
  { key: "orderCancellation", label: "订单取消与修改" },
  { key: "delayedShipment", label: "买方延迟提货" },
  { key: "governingLawDispute", label: "适用法律与争议解决" },
  { key: "forceMajeure", label: "不可抗力" },
  { key: "amendmentsLanguage", label: "合同修改与语言" },
  { key: "productSpecsQuality", label: "产品规格与质量（历史）" },
  { key: "quantityTolerance", label: "数量与溢短装（历史）" },
  { key: "pricePayment", label: "价格与付款（历史）" },
  { key: "deliveryShipment", label: "交货与装运（历史）" },
  { key: "packagingMarking", label: "包装与唛头（历史）" },
  { key: "inspectionAcceptance", label: "检验与验收（历史）" },
  { key: "claimsLiability", label: "索赔与责任（历史）" },
  { key: "governingLaw", label: "适用法律（历史）" },
  { key: "disputeResolution", label: "争议解决（历史）" },
  { key: "otherAgreements", label: "其他约定（历史）" },
  { key: "quality", label: "质量条款（历史）" },
  { key: "insurance", label: "保险条款（历史）" },
  { key: "inspection", label: "检验条款（历史）" },
  { key: "arbitration", label: "仲裁与争议（历史）" },
];

/** 历史快照在下拉框里的哨兵值：快照对应的抬头已被删除时仍可展示 */
const SNAPSHOT_LETTERHEAD = "__snapshot__";

const CONTRACT_BADGE: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "草稿", tone: "muted" },
  revising: { label: "修改中", tone: "warn" },
  pending_approval: { label: "待审批", tone: "warn" },
  approved: { label: "已审批", tone: "ok" },
  signed: { label: "已签署", tone: "ok" },
  rejected: { label: "审批退回", tone: "error" },
  shipping: { label: "出货中", tone: "blue" },
  completed: { label: "已完成", tone: "ok" },
  cancelled: { label: "已作废", tone: "muted" },
  archived: { label: "已归档", tone: "muted" },
};

/** 审批记录只展示状态流转类事件 */
const APPROVAL_ACTIONS = new Set([
  "trade.contract.submit",
  "trade.contract.approve",
  "trade.contract.reject",
  "trade.contract.reopen",
]);

/** 可对外发送合同的审批状态，与服务端发送校验一致 */
const CONTRACT_SENDABLE_STATUSES = new Set(["approved", "approved_group", "signed", "shipping", "completed"]);

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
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
  packagingType: string;
  packagingNote: string;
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
  buyerCompanyName: string;
  buyerAddressEn: string;
  letterheadId: string;
  contactUserId: string;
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
  paymentMethod: string;
  paymentAccountId: string;
  subtotalAmount: string;
  discountAmount: string;
  freightAmount: string;
  otherChargesAmount: string;
  termsTemplateId: string;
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
    buyerCompanyName: "",
    buyerAddressEn: "",
    letterheadId: "",
    contactUserId: "",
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
    paymentMethod: "",
    paymentAccountId: "",
    subtotalAmount: "",
    discountAmount: "",
    freightAmount: "",
    otherChargesAmount: "",
    termsTemplateId: "",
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
    color: "",
    packagingType: "",
    packagingNote: "",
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
    color: item.color,
    packagingType: item.packagingType,
    packagingNote: item.packagingNote,
    // 金额类回显保留 2 位小数；数量/包装/重量等非金额数值按录入值原样展示（不补 .000）
    unitPrice: formatMoneyInput(item.unitPrice),
    qty: formatInputNumber(item.qty),
    shippedQty: formatInputNumber(item.shippedQty),
    remainingQty: formatInputNumber(item.remainingQty),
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

function lineAmount(item: EditableItem): number {
  const price = Number(item.unitPrice);
  const qty = Number(item.qty);
  if (!Number.isFinite(price) || !Number.isFinite(qty)) {
    return 0;
  }
  return Math.round(price * qty * 100) / 100;
}

/** 整页模式用来判断是否有未保存修改：表单所有可编辑部分一起参与比较 */
function contractSignature(
  header: HeaderState,
  items: EditableItem[],
  displayInfo: Record<string, string>,
  termsInfo: Record<string, string>,
  otherInfo: Record<string, string>,
  milestones: ContractMilestoneInput[],
  paymentPlans: ContractPaymentPlanInput[],
): string {
  return JSON.stringify({ header, items, displayInfo, termsInfo, otherInfo, milestones, paymentPlans });
}

export function ContractEditorDrawer({
  open,
  contractId,
  onClose,
  onSaved,
  canApprove = false,
  currentUserLevel = "",
  currentUserId = "",
  page = false,
}: {
  open: boolean;
  contractId: string | null;
  onClose?: () => void;
  onSaved?: () => void;
  canApprove?: boolean;
  /** 当前用户等级：仅用于 L1 放开「未审批也可发送」的入口提示，服务端仍会复核 */
  currentUserLevel?: string;
  /** 当前用户 id：对外联系方式默认选中本人 */
  currentUserId?: string;
  /** 整页模式：与报价单编辑器一致，返回列表而非关闭抽屉 */
  page?: boolean;
}) {
  const router = useRouter();
  const baselineRef = useRef("");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [approvalPending, startApproval] = useTransition();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingError, setLoadingError] = useState("");
  const [notice, setNotice] = useState("");
  const [header, setHeader] = useState<HeaderState>(emptyHeader);
  const [items, setItems] = useState<EditableItem[]>([emptyItem()]);
  const [options, setOptions] = useState<ContractFormOptions>({
    accounts: [],
    members: [],
    dictionaries: EMPTY_DICTIONARIES,
    paymentAccounts: [],
    termTemplates: [],
  });
  const [letterheads, setLetterheads] = useState<ContractLetterheadOption[]>([]);
  const [letterheadLoading, setLetterheadLoading] = useState(false);
  const [contactMembers, setContactMembers] = useState<ContractLetterheadContactOption[]>([]);
  const [contactKeyword, setContactKeyword] = useState("");
  const [auditLogs, setAuditLogs] = useState<ContractAuditItem[]>([]);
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
    setContactKeyword("");
    setLoading(true);
    setLetterheadLoading(true);

    (async () => {
      try {
        const [formOptions, letterheadOptions, contractDetail, contactMemberList] = await Promise.all([
          loadContractFormOptions(),
          loadContractLetterheads().catch(() => ({ letterheads: [], defaultId: null })),
          contractId ? loadContractDetail(contractId) : Promise.resolve(null),
          loadContractContactMembers().catch(() => [] as ContractLetterheadContactOption[]),
        ]);
        if (cancelled) {
          return;
        }
        setOptions(formOptions);
        setLetterheads(letterheadOptions.letterheads);
        setContactMembers(contactMemberList);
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
          // 抬头：已有快照优先；快照抬头已从抬头库删除时用哨兵值保留原快照展示
          const snapshotLetterheadId = contractDetail.letterhead?.letterheadId ?? "";
          const snapshotStillExists =
            snapshotLetterheadId !== "" &&
            letterheadOptions.letterheads.some((item) => item.id === snapshotLetterheadId);
          const initialLetterheadId = contractDetail.letterhead
            ? snapshotStillExists
              ? snapshotLetterheadId
              : SNAPSHOT_LETTERHEAD
            : (letterheadOptions.defaultId ?? "");
          // 对外联系方式：优先已固化成员，其次本人，最后回退第一个可选项
          const snapshotContactId = contractDetail.letterhead?.contactUserId ?? "";
          const initialContactUserId =
            [snapshotContactId, currentUserId, contactMemberList[0]?.id ?? ""].find(
              (id) => Boolean(id) && contactMemberList.some((member) => member.id === id),
            ) ?? "";
          setHeader({
            contractDate: contractDetail.contractDate,
            latestShipDate: contractDetail.latestShipDate,
            accountId: contractDetail.accountId,
            contactId: contractDetail.contactId,
            salesUserId: contractDetail.salesUserId,
            accountAddress: contractDetail.accountAddress,
            buyerCompanyName: contractDetail.buyerSnapshot?.companyName ?? "",
            buyerAddressEn: contractDetail.buyerSnapshot?.address ?? "",
            letterheadId: initialLetterheadId,
            contactUserId: initialContactUserId,
            exporter: contractDetail.exporter,
            exporterAddress: contractDetail.exporterAddress,
            exporterPhone: contractDetail.exporterPhone,
            transportMode: contractDetail.transportMode || "海运",
            customsCode: contractDetail.customsCode,
            portLoading: contractDetail.portLoading,
            portDestination: contractDetail.portDestination,
            currency: contractDetail.currency,
            fxRate: formatInputNumber(contractDetail.fxRate),
            internalFxRate: formatInputNumber(contractDetail.internalFxRate),
            priceTerm: contractDetail.priceTerm,
            priceTermNote: contractDetail.priceTermNote,
            paymentTerm: contractDetail.paymentTerm,
            paymentMethod: contractDetail.paymentMethod,
            paymentAccountId: contractDetail.paymentAccountId,
            subtotalAmount: formatMoneyInput(contractDetail.subtotalAmount),
            discountAmount: formatMoneyInput(contractDetail.discountAmount),
            freightAmount: formatMoneyInput(contractDetail.freightAmount),
            otherChargesAmount: formatMoneyInput(contractDetail.otherChargesAmount),
            termsTemplateId: contractDetail.termsTemplateId,
            bankAccount: contractDetail.bankAccount,
            bankName: contractDetail.bankName,
            shippingDeadline: contractDetail.shippingDeadline,
            documentsNote: contractDetail.documentsNote,
            inspectionNote: contractDetail.inspectionNote,
            specialNote: contractDetail.specialNote,
            remark: contractDetail.remark,
            expectedRatio: formatInputNumber(contractDetail.expectedRatio),
            exporterSignature: contractDetail.exporterSignature,
            importerSignature: contractDetail.importerSignature,
            approvalRequired: contractDetail.approvalRequired,
          });
          setItems(contractDetail.items.length > 0 ? toEditable(contractDetail) : [emptyItem()]);
          const contactList = await loadContractContacts(contractDetail.accountId).catch(() => []);
          if (!cancelled) {
            setContacts(contactList);
          }
          const audit = await loadContractAudit(contractDetail.id).catch(() => []);
          if (!cancelled) {
            setAuditLogs(audit);
          }
        } else {
          setDetail(null);
          setDocuments([]);
          setDisplayInfo({});
          setTermsInfo({});
          setOtherInfo({});
          setMilestones([]);
          setPaymentPlans([]);
          const defaultContactUserId =
            [currentUserId, contactMemberList[0]?.id ?? ""].find(
              (id) => Boolean(id) && contactMemberList.some((member) => member.id === id),
            ) ?? "";
          setHeader({
            ...emptyHeader(),
            letterheadId: letterheadOptions.defaultId ?? "",
            contactUserId: defaultContactUserId,
          });
          setItems([emptyItem()]);
          setContacts([]);
          setAuditLogs([]);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadingError(error instanceof Error ? error.message : "加载合同失败");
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
  }, [open, contractId, currentUserId]);

  const total = useMemo(
    () => Math.round(items.reduce((sum, item) => sum + lineAmount(item), 0) * 100) / 100,
    [items],
  );

  // 金额区：小计取明细合计，折扣/运费/其他费用在合同上单独列示
  const amountSummary = useMemo(() => {
    const subtotal = total;
    const discount = Number(header.discountAmount) || 0;
    const freight = Number(header.freightAmount) || 0;
    const other = Number(header.otherChargesAmount) || 0;
    return {
      subtotal,
      discount,
      freight,
      other,
      grandTotal: Math.round((subtotal - discount + freight + other) * 100) / 100,
    };
  }, [total, header.discountAmount, header.freightAmount, header.otherChargesAmount]);

  // 收款账户按付款方式过滤；切换付款方式时自动带出该方式的默认账户
  const methodPaymentAccounts = useMemo(
    () =>
      options.paymentAccounts.filter(
        (account) => !header.paymentMethod || account.method === header.paymentMethod,
      ),
    [options.paymentAccounts, header.paymentMethod],
  );
  const selectedPaymentAccount = useMemo(
    () => options.paymentAccounts.find((account) => account.id === header.paymentAccountId) ?? null,
    [options.paymentAccounts, header.paymentAccountId],
  );
  const termFields = useMemo(() => {
    const known = new Set(TERM_FIELDS.map((field) => field.key));
    const extras = Object.keys(termsInfo)
      .filter((key) => key && !known.has(key))
      .map((key) => ({ key, label: key }));
    return [...TERM_FIELDS, ...extras];
  }, [termsInfo]);

  function changePaymentMethod(method: string) {
    setHeader((current) => {
      const candidates = options.paymentAccounts.filter((account) => account.method === method);
      const next = candidates.find((account) => account.isDefault) ?? candidates[0];
      return { ...current, paymentMethod: method, paymentAccountId: next?.id ?? "" };
    });
  }

  function applyTermTemplate(templateId: string) {
    setHeader((current) => ({ ...current, termsTemplateId: templateId }));
    const template = options.termTemplates.find((item) => item.id === templateId);
    if (template && Object.keys(template.sections).length > 0) {
      setTermsInfo({ ...template.sections });
    }
  }

  const dirtySignature = useMemo(
    () =>
      contractSignature(header, items, displayInfo, termsInfo, otherInfo, milestones, paymentPlans),
    [header, items, displayInfo, termsInfo, otherInfo, milestones, paymentPlans],
  );
  const dirty =
    page && !loading && !loadingError && baselineRef.current !== "" && baselineRef.current !== dirtySignature;

  // 整页模式：加载完成后的首次状态作为基线；关闭后清空，避免下次新建沿用旧基线
  useEffect(() => {
    if (!open) {
      baselineRef.current = "";
      return;
    }
    if (!page || loading || loadingError) {
      return;
    }
    if (baselineRef.current === "") {
      baselineRef.current = dirtySignature;
    }
  }, [open, page, loading, loadingError, dirtySignature]);

  // 审批状态实时同步：无未保存修改时定时拉取详情，其他审批人操作后自动更新状态与只读态
  useEffect(() => {
    if (!open || !detail?.id || loading) {
      return;
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || pending || approvalPending || dirty) {
        return;
      }
      void refreshDetail().catch(() => undefined);
    }, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, detail?.id, loading, pending, approvalPending, dirty]);

  // 整页模式：有未保存改动时拦截浏览器刷新 / 关闭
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

  function requestClose() {
    if (pending) {
      return;
    }
    if (page) {
      if (dirty) {
        setDiscardOpen(true);
        return;
      }
      router.push("/crm/contracts");
      return;
    }
    onClose?.();
  }
  // 预计收汇比例仅做内部估算：合同金额 × 比例，不参与应收与收款计划的自动计算
  const expectedCollection = useMemo(() => {
    const ratio = Number(header.expectedRatio);
    if (!header.expectedRatio.trim() || !Number.isFinite(ratio) || ratio <= 0) {
      return 0;
    }
    return Math.round(amountSummary.grandTotal * ratio) / 100;
  }, [header.expectedRatio, amountSummary.grandTotal]);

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
    next.nameEn = product.name;
    next.specCn = product.specCn;
    next.unit = product.unit;
    next.hsCode = product.hsCode;
    next.unitPrice = formatMoneyInput(product.refPrice);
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

  function exportItems() {
    const rows = items.filter((item) => item.productCode || item.nameEn || item.unitPrice);
    if (rows.length === 0) {
      toast("没有可导出的产品明细", "error");
      return;
    }
    const header = ["产品代码", "客户方货号", "海关代码", "英文品名", "规格", "单位", "单价", "数量", "金额", "备注"];
    const lines = rows.map((item) => [
      item.productCode,
      item.customerSku,
      item.hsCode,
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
    const rows = items.filter((item) => item.productCode || item.nameEn || item.unitPrice);
    if (rows.length === 0) {
      toast("没有可复制的产品明细", "error");
      return;
    }
    const text = rows
      .map((item) =>
        [item.productCode, item.customerSku, item.hsCode, item.nameEn, item.specCn, item.unit, item.unitPrice, item.qty].join("\t"),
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
      next.nameEn = cells[3] ?? "";
      next.specCn = cells[4] ?? "";
      next.unit = cells[5] ?? "";
      next.unitPrice = cells[6] ?? "";
      next.qty = cells[7] ?? "1";
      if (next.productCode || next.nameEn) {
        parsed.push(next);
      }
    }
    if (parsed.length === 0) {
      toast("没有识别到有效明细", "error");
      return;
    }
    setItems((current) => {
      const blank = current.length === 1 && !current[0].productCode && !current[0].nameEn;
      return blank ? parsed : [...current, ...parsed];
    });
    toast(`已导入 ${parsed.length} 行明细`);
  }

  async function uploadDocument(file: File, kind: "attachment" | "signed" = "attachment") {
    if (!detail?.id) {
      return;
    }
    setDocumentBusy(true);
    try {
      const form = new FormData();
      form.set("contractId", detail.id);
      form.set("file", file);
      form.set("kind", kind);
      const response = await fetch("/api/crm/contracts/documents/upload", { method: "POST", body: form });
      const payload = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || payload.message || "上传失败");
      }
      toast(payload.message || "文件已上传");
      await refreshDetail();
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
      (item) => item.productCode.trim() || item.nameEn.trim() || item.unitPrice.trim(),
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
      // 哨兵值表示沿用历史快照：传空串让服务端回退当前默认抬头重新固化
      letterheadId: header.letterheadId === SNAPSHOT_LETTERHEAD ? "" : header.letterheadId,
      buyerSnapshot: {
        companyName: header.buyerCompanyName,
        address: header.buyerAddressEn,
      },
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
        color: item.color,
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
      baselineRef.current = dirtySignature;
      if (page) {
        router.push("/crm/contracts");
        router.refresh();
        return;
      }
      onSaved?.();
    });
  }

  /** 审批/保存后重新拉取详情与审批记录，保证状态徽章与历史同步 */
  async function refreshDetail() {
    if (!detail) {
      return;
    }
    const loaded = await loadContractDetail(detail.id);
    if (loaded) {
      setDetail(loaded);
      setDocuments(loaded.documents);
    }
    const audit = await loadContractAudit(detail.id).catch(() => []);
    setAuditLogs(audit);
  }

  function submitApproval() {
    if (!detail) {
      return;
    }
    startApproval(async () => {
      const result = await updateContractStatus(detail.id, "submit");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        await refreshDetail();
        onSaved?.();
        router.refresh();
      }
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
        await refreshDetail();
        onSaved?.();
        router.refresh();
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

  /** 表格单元格：紧凑尺寸 + 行内编辑外观，配色与状态取自统一控件变量 */
  const cellInput =
    "ui-control ui-control-sm ui-control-inline h-auto w-full py-1";
  const th =
    "whitespace-nowrap border-b border-black/[0.06] bg-white px-2 py-2 text-left text-[11px] font-semibold text-zinc-500";
  const readonly = Boolean(
    detail && !["draft", "rejected", "revising"].includes(detail.status),
  );
  // 计划与收款计划属于执行期数据：审批通过、出货中、已完成都可继续维护实际进度
  const planReadonly = Boolean(
    detail && !["draft", "rejected", "revising", "approved", "signed", "shipping", "completed"].includes(detail.status),
  );

  // 审批状态与可用入口（服务端仍会再次校验身份与等级）
  const approvalBadge = CONTRACT_BADGE[detail?.status ?? "draft"] ?? CONTRACT_BADGE.draft;
  const canSubmitApproval = Boolean(detail) && ["draft", "rejected", "revising"].includes(detail!.status);
  const canDecideApproval = canApprove && detail?.status === "pending_approval";
  const approvalLogs = auditLogs.filter((item) => APPROVAL_ACTIONS.has(item.action));
  const lastRejectReason =
    approvalLogs.find((item) => item.action === "trade.contract.reject")?.note ?? "";

  // 抬头预览：历史快照优先（哨兵值），其次当前下拉选中的抬头
  const snapshotLetterhead = detail?.letterhead ?? null;
  const selectedLetterhead = letterheads.find((item) => item.id === header.letterheadId) ?? null;
  const previewLetterhead =
    header.letterheadId === SNAPSHOT_LETTERHEAD && snapshotLetterhead
      ? snapshotLetterhead
      : (selectedLetterhead ?? snapshotLetterhead);
  const letterheadSelectOptions: { value: string; label: string }[] = [];
  if (snapshotLetterhead) {
    letterheadSelectOptions.push({
      value: SNAPSHOT_LETTERHEAD,
      label: `原抬头快照 · ${snapshotLetterhead.companyName || snapshotLetterhead.name}`,
    });
  }
  for (const item of letterheads) {
    letterheadSelectOptions.push({
      value: item.id,
      label: `${item.name}${item.companyName && item.companyName !== item.name ? ` · ${item.companyName}` : ""}${
        item.status === "active" ? "" : "（停用）"
      }`,
    });
  }
  if (letterheadSelectOptions.length === 0) {
    letterheadSelectOptions.push({ value: "", label: "暂无可用抬头" });
  }

  // 对外联系方式：候选按等级收敛，L1 支持按姓名 / 邮箱 / 部门检索
  const selectedContact = contactMembers.find((item) => item.id === header.contactUserId) ?? null;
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
  if (header.contactUserId && !contactSelectOptions.some((item) => item.value === header.contactUserId)) {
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
  const previewContact = selectedContact
    ? {
        contactName: selectedContact.name,
        contactEmail: selectedContact.email,
        contactPhone: selectedContact.phone,
      }
    : {
        contactName: snapshotLetterhead?.contactName ?? "",
        contactEmail: snapshotLetterhead?.contactEmail ?? "",
        contactPhone: snapshotLetterhead?.contactPhone ?? "",
      };

  // 整页/抽屉共用的对外入口：未保存先提示保存，未审批通过禁止发送（L1 例外）
  const exportContractFile = (kind: "pdf" | "xlsx") => {
    const id = detail?.id ?? contractId ?? "";
    if (!id) {
      toast("请先保存合同后再导出", "error");
      return;
    }
    window.open(`/api/crm/contracts/${id}/export/${kind}`, "_blank", "noopener,noreferrer");
  };
  const canSendContract = Boolean(detail)
    ? CONTRACT_SENDABLE_STATUSES.has(detail!.status) || currentUserLevel === "L1"
    : false;
  const openContractMailCompose = () => {
    const id = detail?.id ?? contractId ?? "";
    if (!id) {
      toast("请先保存合同后再发送合同邮件", "error");
      return;
    }
    if (!canSendContract) {
      toast("合同尚未审批通过，请先提交审批并通过后再发送（L1 可直接发送）", "error");
      return;
    }
    window.open(`/crm/mail/compose?contractId=${id}`, "_blank", "noopener,noreferrer");
  };
  // 与报价单一致：未保存也显示入口，点击时提示先保存
  const outwardActions = (
    <>
      <button type="button" className={btnGhost} onClick={() => exportContractFile("pdf")}>
        <Download className="h-3.5 w-3.5" />
        导出 PDF
      </button>
      <button type="button" className={btnGhost} onClick={() => exportContractFile("xlsx")}>
        <FileSpreadsheet className="h-3.5 w-3.5" />
        导出 Excel
      </button>
      <button
        type="button"
        className={`${btnBlue} ${canSendContract ? "" : "cursor-not-allowed opacity-50"}`}
        aria-disabled={!canSendContract}
        title={canSendContract ? "打开写邮件页发送合同" : "未通过审批不可发送（L1 例外）"}
        onClick={openContractMailCompose}
      >
        <Send className="h-3.5 w-3.5" />
        发送合同邮件
      </button>
    </>
  );

  /** 抽屉内嵌套的弹层：必须渲染在 Drawer 的遮罩层内，才能盖住 z-editor 面板 */
  const overlayChildren = (
    <>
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

      {/* 整页模式离开确认：放弃未保存的修改 */}
      <ConfirmDialog
        open={discardOpen}
        title="放弃未保存的修改"
        description="当前合同有未保存的修改，返回列表后将丢失这些内容。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        danger
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          toast("已放弃未保存的修改", "info");
          router.push("/crm/contracts");
        }}
      />
    </>
  );

  /** 整页模式的页头：返回列表、标题与说明，与新建报价单保持一致 */
  const pageHeader = (
    <header className="flex flex-wrap items-start justify-between gap-3 border-b border-black/[0.05] pb-4">
      <div className="min-w-0">
        <Link
          href="/crm/contracts"
          onClick={(event) => {
            if (dirty) {
              event.preventDefault();
              setDiscardOpen(true);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-lg px-1 py-1 text-[12px] font-medium text-zinc-500 transition-colors hover:text-zinc-900"
        >
          <ArrowLeft className="h-4 w-4" />
          返回合同列表
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
            {detail ? `编辑合同 ${detail.code}` : contractId ? "编辑合同" : "新建合同"}
          </h1>
          <span className={badge(approvalBadge.tone)}>{approvalBadge.label}</span>
        </div>
        <p className="mt-1 text-[12px] text-zinc-500">
          {detail
            ? `状态 ${approvalBadge.label} · 执行 ${EXECUTION_LABEL[detail.executionStatus] ?? detail.executionStatus} · 第 ${detail.revisionNo} 版${readonly ? " · 非草稿只读" : ""}`
            : contractId
              ? "正在加载合同…"
              : "保存后生成合同号；金额与明细为合同快照，不回写报价或产品档案"}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{outwardActions}</div>
    </header>
  );

  return (
    <Drawer
      {...(page
        ? {
            presentation: "inline" as const,
            header: pageHeader,
            inlineClassName: "mx-auto w-full max-w-[1560px] px-4 py-4",
            panelClassName: "min-w-0",
            contentClassName: "pt-4",
            footerClassName:
              "sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2.5 rounded-2xl border border-black/[0.06] bg-white/95 px-4 py-3 shadow-card backdrop-blur",
          }
        : {
            title: detail ? `合同 ${detail.code}` : "新建合同",
            description: detail
              ? `状态 ${approvalBadge.label} · 执行 ${EXECUTION_LABEL[detail.executionStatus] ?? detail.executionStatus} · 第 ${detail.revisionNo} 版${readonly ? " · 非草稿只读" : ""}`
              : "保存后生成合同号；金额与明细为合同快照，不回写报价或产品档案",
            headerActions: detail ? (
              <div className="flex flex-wrap items-center justify-end gap-1">
                {outwardActions}
                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-800"
                >
                  <History className="h-3.5 w-3.5" />
                  修改历史
                </button>
              </div>
            ) : null,
            size: "2xl" as const,
            zClassName: "z-editor",
            shadowClassName: "shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)]",
            animated: true,
          })}
      onClose={requestClose}
      pending={pending}
      overlayChildren={overlayChildren}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2.5">
          <button type="button" className={btnGhost} onClick={requestClose} disabled={pending}>
            {page ? "取消" : "关闭"}
          </button>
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
      }
    >
          {loading ? (
            <SkeletonGroup label="正在加载合同" className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-4">
                {Array.from({ length: 8 }).map((_, index) => (
                  <span key={index} className="h-9 rounded-xl bg-black/[0.05]" />
                ))}
              </div>
              <span className="block h-40 rounded-xl bg-black/[0.04]" />
            </SkeletonGroup>
          ) : loadingError ? (
            <p className="rounded-2xl bg-rose-50 px-4 py-3 text-[13px] text-rose-600">{loadingError}</p>
          ) : (
            <>
              <section className="mb-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">审批状态</h3>
                  <span className={badge(approvalBadge.tone)}>{approvalBadge.label}</span>
                  {detail?.status === "signed" && detail.signedAt ? (
                    <span className={meta}>签署时间 {formatDateTime(detail.signedAt)}</span>
                  ) : null}
                  {detail?.status === "rejected" ? (
                    <span className="text-[11px] text-rose-600">
                      退回原因：{lastRejectReason || "未填写"}
                    </span>
                  ) : null}
                  {!detail ? <span className={meta}>保存合同后可提交审批</span> : null}
                  <div className="ml-auto flex flex-wrap items-center gap-2">
                    {canSubmitApproval ? (
                      <button
                        type="button"
                        className={btnBlue}
                        disabled={approvalPending || pending}
                        onClick={submitApproval}
                      >
                        <Send className="h-3.5 w-3.5" />
                        提交审批
                      </button>
                    ) : null}
                    {canDecideApproval ? (
                      <>
                        <button
                          type="button"
                          className={btnBlue}
                          disabled={approvalPending || pending}
                          onClick={() => decide("approve")}
                        >
                          <Check className="h-3.5 w-3.5" />
                          通过
                        </button>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-4 py-2 text-[13px] font-medium text-rose-600 transition-colors hover:bg-rose-100 disabled:opacity-40"
                          disabled={approvalPending || pending}
                          onClick={openReject}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          退回
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
                {detail ? (
                  <div className="px-4 py-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                      审批记录
                    </p>
                    {approvalLogs.length === 0 ? (
                      <p className="mt-1 text-[12px] text-zinc-400">还没有审批记录。</p>
                    ) : (
                      <ul className="mt-2 space-y-2">
                        {approvalLogs.map((log) => (
                          <li key={log.id} className="text-[12px] text-zinc-700">
                            <span className="font-medium text-zinc-900">{log.actionLabel}</span>
                            {log.actorName ? ` · ${log.actorName}` : ""}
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
                  <span className={meta}>保存时固化到本单据快照 · 历史合同不受抬头库后续修改影响</span>
                </div>
                <div className="grid gap-3 px-3.5 py-3.5 xl:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
                  <div>
                    <label className="block">
                      <span className={fieldLabel}>公司抬头</span>
                      <Select
                        field
                        className="w-full"
                        value={header.letterheadId}
                        onValueChange={(value) => setHeader((current) => ({ ...current, letterheadId: value }))}
                        disabled={readonly || letterheadLoading}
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
                          disabled={readonly}
                        />
                      ) : null}
                      <Select
                        field
                        className="w-full"
                        value={header.contactUserId}
                        onValueChange={(value) =>
                          setHeader((current) => ({ ...current, contactUserId: value }))
                        }
                        disabled={readonly || contactMembers.length === 0}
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
                      仅固化到本合同快照，不修改公司抬头与员工主档。
                    </p>
                    <p className={`${meta} mt-1 leading-relaxed`}>
                      {currentUserLevel === "L1"
                        ? "L1 可选择当前租户全部在岗成员。"
                        : currentUserLevel === "L2"
                          ? "L2 可选择本人或同部门的 L3 成员。"
                          : "L3 仅可选择本人。"}
                    </p>
                    <p className={`${meta} mt-2 leading-relaxed`}>
                      页面预览、导出 PDF / Excel 与邮件附件使用同一份抬头与联系方式；未选择时按当前默认抬头兜底。
                    </p>
                  </div>
                  <div className="min-w-0">
                    {previewLetterhead ? (
                      <div className="rounded-xl border border-black/[0.06] bg-white p-4">
                        <div className="flex items-start gap-3">
                          {previewLetterhead.logoKey ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={`/api/crm/quotes/letterhead-logo?key=${encodeURIComponent(previewLetterhead.logoKey)}`}
                              alt=""
                              className="h-10 w-10 shrink-0 rounded-lg object-contain"
                            />
                          ) : null}
                          <div className="min-w-0">
                            <p className="text-[14px] font-semibold text-zinc-900">
                              {previewLetterhead.companyName || previewLetterhead.name || "未填写公司名称"}
                            </p>
                            {previewLetterhead.address ? (
                              <p className="mt-0.5 text-[11px] text-zinc-500">{previewLetterhead.address}</p>
                            ) : null}
                            {previewLetterhead.website ? (
                              <p className="mt-0.5 text-[11px] text-zinc-500">{previewLetterhead.website}</p>
                            ) : null}
                            {previewContact.contactName ||
                            previewContact.contactPhone ||
                            previewContact.contactEmail ? (
                              <p className="mt-0.5 text-[11px] text-zinc-500">
                                {[
                                  previewContact.contactName ? `Contact: ${previewContact.contactName}` : "",
                                  previewContact.contactPhone ? `Tel: ${previewContact.contactPhone}` : "",
                                  previewContact.contactEmail ? `Email: ${previewContact.contactEmail}` : "",
                                ]
                                  .filter(Boolean)
                                  .join("   ")}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <p className="mt-3 border-t border-black/[0.05] pt-2 text-[11px] text-zinc-400">
                          对外信纸抬头预览：仅展示抬头与联系方式，成本、利润率等内部字段不会出现在对外单据上。
                        </p>
                      </div>
                    ) : (
                      <p className="rounded-xl bg-amber-50 px-4 py-3 text-[12px] text-amber-700">
                        还没有可用的公司抬头，请先在组织架构-企业设置配置。
                      </p>
                    )}
                  </div>
                </div>
              </section>

              <section className="overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">合同基本信息与贸易条款</h3>
                  <span className={meta}>录单信息 · 金额与明细为签约快照</span>
                </div>
                <div className="px-4 py-4">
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
                  <span className={fieldLabel}>买方英文名称（合同用）</span>
                  <input
                    className={input}
                    maxLength={200}
                    placeholder="留空时取客户档案英文名称"
                    disabled={readonly}
                    value={header.buyerCompanyName}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, buyerCompanyName: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>买方英文地址（合同用）</span>
                  <input
                    className={input}
                    maxLength={300}
                    placeholder="留空时取客户档案英文地址"
                    disabled={readonly}
                    value={header.buyerAddressEn}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, buyerAddressEn: event.target.value }))
                    }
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
                    options={[
                      ...(header.transportMode &&
                      !options.dictionaries.transportMode.some(
                        (option) => option.value === header.transportMode,
                      )
                        ? [{ value: header.transportMode, label: `${header.transportMode}（历史值）` }]
                        : []),
                      ...options.dictionaries.transportMode,
                    ]}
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
                  {options.dictionaries.portLoading.length > SEARCHABLE_DICTIONARY_MIN ? (
                    <SearchableSelect
                      className="w-full"
                      ariaLabel="装运口岸"
                      placeholder="搜索或选择装运口岸"
                      searchPlaceholder="搜索装运口岸"
                      emptyOptionsText="暂无装运口岸，请先在 CRM 设置-自定义选项-报价合同管理 中维护"
                      value={header.portLoading}
                      onValueChange={(value) =>
                        setHeader((current) => ({ ...current, portLoading: value }))
                      }
                      options={options.dictionaries.portLoading}
                      disabled={readonly}
                    />
                  ) : (
                    <Select
                      field
                      className="w-full"
                      disabled={readonly}
                      value={header.portLoading}
                      onValueChange={(value) =>
                        setHeader((current) => ({ ...current, portLoading: value }))
                      }
                      options={[
                        ...(header.portLoading &&
                        !options.dictionaries.portLoading.some(
                          (option) => option.value === header.portLoading,
                        )
                          ? [{ value: header.portLoading, label: `${header.portLoading}（历史值）` }]
                          : []),
                        ...options.dictionaries.portLoading,
                      ]}
                    />
                  )}
                </label>
                <label>
                  <span className={fieldLabel}>目的口岸</span>
                  <ComboInput
                    value={header.portDestination}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, portDestination: value }))
                    }
                    options={options.dictionaries.portDestination}
                    ariaLabel="目的口岸"
                    placeholder="选择或输入目的口岸"
                    maxLength={120}
                    disabled={readonly}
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
                    options={[
                      ...(header.currency &&
                      !options.dictionaries.currency.some((option) => option.value === header.currency)
                        ? [{ value: header.currency, label: `${header.currency}（历史值）` }]
                        : []),
                      ...options.dictionaries.currency,
                    ]}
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
                  <span className={fieldLabel}>产品小计 Subtotal</span>
                  <div className={`${input} flex items-center tabular-nums text-zinc-500`}>
                    {header.currency} {amountSummary.subtotal.toFixed(2)}
                  </div>
                </label>
                <label>
                  <span className={fieldLabel}>折扣 Discount</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    placeholder="0"
                    disabled={readonly}
                    value={header.discountAmount}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, discountAmount: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>运费 Freight</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    placeholder="0"
                    disabled={readonly}
                    value={header.freightAmount}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, freightAmount: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>其他费用 Other Charges</span>
                  <input
                    className={input}
                    inputMode="decimal"
                    placeholder="0"
                    disabled={readonly}
                    value={header.otherChargesAmount}
                    onChange={(event) =>
                      setHeader((current) => ({ ...current, otherChargesAmount: event.target.value }))
                    }
                  />
                </label>
                <label>
                  <span className={fieldLabel}>合同总金额 Grand Total</span>
                  <div className={`${input} flex items-center tabular-nums text-zinc-500`}>
                    {header.currency} {amountSummary.grandTotal.toFixed(2)}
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
                    options={[
                      { value: "", label: "不指定" },
                      ...(header.priceTerm &&
                      !options.dictionaries.priceTerm.some((option) => option.value === header.priceTerm)
                        ? [{ value: header.priceTerm, label: `${header.priceTerm}（历史值）` }]
                        : []),
                      ...options.dictionaries.priceTerm,
                    ]}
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
                  <span className={fieldLabel}>付款条件 Payment Terms</span>
                  <ComboInput
                    value={header.paymentTerm}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, paymentTerm: value }))
                    }
                    options={options.dictionaries.paymentTerm}
                    ariaLabel="付款条件"
                    placeholder="如 T/T 30% deposit, balance before shipment"
                    maxLength={120}
                    disabled={readonly}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>付款方式 Payment Method</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly}
                    value={header.paymentMethod}
                    onValueChange={changePaymentMethod}
                    options={[
                      { value: "", label: "不指定" },
                      ...(header.paymentMethod &&
                      !options.dictionaries.paymentMethod.some(
                        (option) => option.value === header.paymentMethod,
                      )
                        ? [{ value: header.paymentMethod, label: `${header.paymentMethod}（历史值）` }]
                        : []),
                      ...options.dictionaries.paymentMethod,
                    ]}
                  />
                </label>
                <label>
                  <span className={fieldLabel}>收款账户（固定配置，只读）</span>
                  <Select
                    field
                    className="w-full"
                    disabled={readonly || methodPaymentAccounts.length === 0}
                    value={header.paymentAccountId}
                    onValueChange={(value) =>
                      setHeader((current) => ({ ...current, paymentAccountId: value }))
                    }
                    options={[
                      {
                        value: "",
                        label:
                          methodPaymentAccounts.length === 0
                            ? "该付款方式还没有配置收款账户"
                            : "请选择收款账户",
                      },
                      ...methodPaymentAccounts.map((account) => ({
                        value: account.id,
                        label:
                          [
                            account.beneficiary || account.method,
                            account.accountNumber || account.paypalEmail || account.wuReceiverName,
                          ]
                            .filter(Boolean)
                            .join(" · ") || account.method,
                      })),
                    ]}
                  />
                </label>
                {selectedPaymentAccount ? (
                  <div className="rounded-xl bg-apple-canvas px-3 py-2 text-[11px] leading-5 text-zinc-600 md:col-span-2 xl:col-span-4">
                    {[
                      selectedPaymentAccount.beneficiary
                        ? `Beneficiary: ${selectedPaymentAccount.beneficiary}`
                        : "",
                      selectedPaymentAccount.bankName ? `Bank: ${selectedPaymentAccount.bankName}` : "",
                      selectedPaymentAccount.bankAddress
                        ? `Bank Address: ${selectedPaymentAccount.bankAddress}`
                        : "",
                      selectedPaymentAccount.accountNumber
                        ? `Account No.: ${selectedPaymentAccount.accountNumber}`
                        : "",
                      selectedPaymentAccount.swiftCode
                        ? `SWIFT: ${selectedPaymentAccount.swiftCode}`
                        : "",
                      selectedPaymentAccount.paypalEmail
                        ? `PayPal: ${selectedPaymentAccount.paypalEmail}`
                        : "",
                      selectedPaymentAccount.wuReceiverName
                        ? `WU Receiver: ${selectedPaymentAccount.wuReceiverName}${
                            selectedPaymentAccount.wuReceiverCountry
                              ? ` · ${selectedPaymentAccount.wuReceiverCountry}`
                              : ""
                          }`
                        : "",
                    ]
                      .filter(Boolean)
                      .join("   ")}
                    <span className="ml-2 text-zinc-400">保存后固定写入合同 PDF，不允许手改。</span>
                  </div>
                ) : null}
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
                </div>
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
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
                <div className="px-4 py-4">
              <div className="overflow-x-auto rounded-xl border border-black/[0.06]">
                <table className="w-full min-w-[1800px] table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th className={`${th} w-9 text-center`}>#</th>
                      <th className={`${th} w-[110px]`}>产品代码</th>
                      <th className={`${th} w-14 text-center`}>图片</th>
                      <th className={`${th} w-[110px]`}>客户方货号</th>
                      <th className={`${th} w-[100px]`}>海关代码</th>
                      <th className={`${th} w-[90px]`}>颜色</th>
                      <th className={`${th} w-[140px]`}>英文品名</th>
                      <th className={`${th} w-[130px]`}>规格</th>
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
                          <th className={`${th} w-[140px]`}>包装方式</th>
                          <th className={`${th} w-[140px]`}>包装要求</th>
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
                            maxLength={80}
                            disabled={readonly}
                            value={item.color}
                            onChange={(event) => updateItem(index, { color: event.target.value })}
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
                            <td className="px-1 py-1">
                              <Select
                                field
                                className="w-full"
                                disabled={readonly}
                                value={item.packagingType}
                                onValueChange={(value) => updateItem(index, { packagingType: value })}
                                options={[
                                  { value: "", label: "不指定" },
                                  ...(item.packagingType &&
                                  !options.dictionaries.packagingType.some(
                                    (option) => option.value === item.packagingType,
                                  )
                                    ? [
                                        {
                                          value: item.packagingType,
                                          label: `${item.packagingType}（历史值）`,
                                        },
                                      ]
                                    : []),
                                  ...options.dictionaries.packagingType,
                                ]}
                              />
                            </td>
                            <td className="px-1 py-1">
                              <input className={cellInput} maxLength={500} disabled={readonly} value={item.packagingNote} onChange={(event) => updateItem(index, { packagingNote: event.target.value })} />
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
                <span className="text-[11px] text-zinc-400">明细合计为签约快照；折扣、运费与其他费用在金额区维护。</span>
                <span className="text-[13px] text-zinc-600">
                  合计 Grand Total：
                  <span className="ml-1 text-[15px] font-semibold tabular-nums text-zinc-900">
                    {header.currency} {amountSummary.grandTotal.toFixed(2)}
                  </span>
                </span>
              </div>
                </div>
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">显示信息</h3>
                  <span className={meta}>收货人、唛头等对外展示字段</span>
                </div>
                <div className="px-4 py-4">
                <div className="grid gap-3.5 md:grid-cols-2">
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
                </div>
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">合同条款</h3>
                  <span className={meta}>英文条款，随合同保存为快照</span>
                  <div className="ml-auto flex items-center gap-2">
                    <span className="text-[11px] text-zinc-500">条款模板</span>
                    <Select
                      field
                      className="w-[240px]"
                      disabled={readonly}
                      value={header.termsTemplateId}
                      onValueChange={applyTermTemplate}
                      options={[
                        { value: "", label: "不使用模板（手动编辑）" },
                        ...options.termTemplates.map((template) => ({
                          value: template.id,
                          label: `${template.name}${template.legalApproved ? "" : "（未法务审核）"}`,
                        })),
                      ]}
                    />
                  </div>
                </div>
                <div className="px-4 py-4">
                <div className="grid gap-3.5 md:grid-cols-2">
                  {termFields.map((field) => (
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
                </div>
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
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
                <div className="px-4 py-4">
                  <div className="overflow-x-auto rounded-xl border border-black/[0.06]">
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
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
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
                <div className="px-4 py-4">
                  <div className="overflow-x-auto rounded-xl border border-black/[0.06]">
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
              </section>

              <section className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06] bg-white shadow-card">
                <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                  <h3 className="text-[13px] font-semibold text-zinc-900">其它</h3>
                  <span className={meta}>内部备注、样品、生产与报关安排</span>
                </div>
                <div className="px-4 py-4">
                <div className="grid gap-3.5 md:grid-cols-2">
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
                </div>
              </section>

              {detail ? (
                  <section className="mt-4 rounded-2xl border border-black/[0.06] bg-white shadow-card">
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
                      {detail.status === "approved" || detail.status === "signed" ? (
                        <label
                          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12px] font-medium transition-colors ${
                            documentBusy
                              ? "pointer-events-none bg-apple-canvas text-zinc-400"
                              : "bg-apple-blue/10 text-apple-blue hover:bg-apple-blue/15"
                          }`}
                        >
                          <FileSignature className="h-3.5 w-3.5" />
                          上传签署件
                          <input
                            type="file"
                            className="hidden"
                            disabled={documentBusy}
                            onChange={async (event) => {
                              const file = event.target.files?.[0];
                              event.target.value = "";
                              if (file) {
                                await uploadDocument(file, "signed");
                              }
                            }}
                          />
                        </label>
                      ) : null}
                    </div>
                    <p className="px-4 pt-3 text-[11px] text-zinc-400">
                      上传签署件后合同转为「已签署」，内容与签署件均锁定不可修改；普通文件不影响状态。
                    </p>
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
                            {document.kind === "signed" ? (
                              <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                                签署件
                              </span>
                            ) : null}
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
                            {document.kind !== "signed" && detail.status !== "signed" ? (
                              <button
                                type="button"
                                disabled={documentBusy}
                                className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-rose-600 transition-colors hover:bg-rose-50 disabled:opacity-40"
                                onClick={() => void removeDocument(document.id)}
                              >
                                删除
                              </button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
              ) : null}

              {detail ? (
                  <section className="mt-4 rounded-2xl border border-black/[0.06] bg-white shadow-card">
                    <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.04] px-4 py-3">
                      <PackageCheck className="h-3.5 w-3.5 text-zinc-400" />
                      <h3 className="text-[13px] font-semibold text-zinc-900">出货记录</h3>
                      <span className={meta}>{detail.shipments.length} 条</span>
                      <span className="rounded-full bg-apple-canvas px-2 py-0.5 text-[11px] text-zinc-600">
                        {EXECUTION_LABEL[detail.executionStatus] ?? detail.executionStatus}
                      </span>
                      {detail.status === "approved" || detail.status === "signed" || detail.status === "shipping" ? (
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
                                .map((item) => `${item.productCode || "明细"} × ${item.qty}`)
                                .join("；") || "—"}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
              ) : null}

              {notice ? (
                <p className="mt-3 rounded-2xl bg-rose-50 px-4 py-2.5 text-[12px] text-rose-600">{notice}</p>
              ) : null}
            </>
          )}
    </Drawer>
  );
}
