"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { ChevronRight } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  badge,
  btnBlue,
  btnGhost,
  cardSurface,
  fieldLabel,
  formGrid,
  headerRow,
  input,
  inputInvalid,
  meta,
  pageSubtitle,
  pageTitle,
  segmented,
  segmentedActive,
  segmentedIdle,
} from "@/components/knowledge/tokens";
import { toast } from "@/components/ui/toast";
import { CRM_DICTIONARY_CODE_MAX, CRM_DICTIONARY_TYPES, CRM_DOCUMENT_DICTIONARY_TYPES, CRM_PRODUCT_DICTIONARY_TYPES, crmDictionaryCodePrefix, crmDictionaryLabel } from "@/lib/crm/dictionary";
import {
  DEDUP_DOMAIN_MAX_LENGTH,
  normalizeDedupDomain,
  validateDedupDomain,
} from "@/lib/crm/dedup";
import type { ReminderRuleConfig } from "@/lib/crm/reminder-rules";

import { ReminderRulesClient } from "../reminders/rules/ReminderRulesClient";
import {
  ContractTradeSettings,
  type PaymentAccountView,
  type TermTemplateView,
} from "./ContractTradeSettings";
import {
  deleteDedupDomain,
  deleteDictionaryItem,
  disableDictionaryItem,
  removeHolderCap,
  saveCodeRule,
  saveDedupDomain,
  saveDictionaryItem,
  saveHolderCap,
  savePoolPolicy,
} from "./actions";

export interface CodeRuleRow {
  codeType: string;
  label: string;
  prefix: string;
  configured: boolean;
}

export interface DictionaryItem {
  id: string;
  dictType: string;
  code: string;
  label: string;
  /** 对外单据使用的英文名称 */
  labelEn: string;
  sort: number;
  enabled: boolean;
  /** 客户档案里引用该编码的记录数 */
  usage: number;
}

export interface PolicyRow {
  departmentId: string;
  departmentName: string;
  holderCap: number;
  managerHolderCap: number;
  keyGradeThreshold: number;
  keyPendingTtlDays: number;
  claimMode: string;
  configured: boolean;
  canWrite: boolean;
}

export interface HolderCapRow {
  userId: string;
  userName: string;
  holderCap: number | null;
  reason: string;
  validUntil: string | null;
}

export interface SettingsMember {
  id: string;
  name: string;
  departmentName: string;
}

export interface DedupDomainRow {
  id: string;
  domain: string;
  enabled: boolean;
}

const CLAIM_MODE_LABEL: Record<string, string> = {
  self: "自助领用",
  assign: "主管分配",
};

function formatDay(value: string | null): string {
  if (!value) {
    return "长期有效";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }
  return date.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

/** Bento 模块卡片：独立白色模块，内部纵向排布，高度随内容自适应 */
const bentoCard =
  `flex flex-col ${cardSurface} p-4`;

/** Bento 网格：items-start 让同一行卡片不被拉齐到最高的一张 */
const bentoGrid = "mt-3 grid items-start gap-3";

/**
 * 自定义选项条目：板块内一行一条、固定 46px 高；
 * 板块最多展示 6 条后纵向滚动（6×46 + 5 条分隔线 = 281px）。
 */
const dictRowList = "divide-y divide-black/[0.04]";
const dictRowScroll = "max-h-[281px] overflow-y-auto";
const dictRowButton =
  "group flex h-[46px] w-full items-center gap-3 px-4 text-left transition-colors hover:bg-apple-canvas/70 active:bg-apple-canvas";
const dictRowChevron =
  "ml-1 h-4 w-4 shrink-0 text-zinc-300 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-500";

const sectionHead = "flex flex-wrap items-end justify-between gap-3";
const sectionTitle = "text-[13px] font-semibold tracking-tight text-zinc-900";
const sectionDesc = "mt-1 max-w-3xl text-[12px] leading-relaxed text-zinc-500";

/** 卡片内次级按钮：浅灰胶囊，右侧操作区统一用它对齐 */
const ghostAction =
  "shrink-0 whitespace-nowrap rounded-xl bg-apple-canvas px-3 py-1.5 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-apple-hover-tint disabled:cursor-not-allowed disabled:opacity-40";

/** 编号规则卡片底部：前缀输入框占满剩余宽度，保存按钮固定右侧（配色随统一控件变量） */
const codePrefixInput =
  "ui-control h-auto min-h-[2.75rem] flex-1 py-2.5 text-center text-[15px] font-semibold tracking-[0.12em] tabular-nums";

/** 部门策略内的指标格：浅灰小块，数值与说明分层 */
function PolicyStat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl bg-apple-canvas px-3 py-2">
      <dt className="text-[10px] font-medium text-zinc-400">{label}</dt>
      <dd className="mt-0.5 text-[15px] font-semibold tabular-nums tracking-tight text-zinc-900">{value}</dd>
    </div>
  );
}

type DictDialog = { mode: "create" } | { mode: "edit"; item: DictionaryItem } | null;
type PolicyDialog = PolicyRow | null;
type CapDialog = { userId: string; holderCap: string; reason: string; validUntil: string } | null;

type SettingsTab = "dict" | "code" | "policy" | "reminder";

export function CrmSettingsClient({
  dictionaries,
  policies,
  caps,
  members,
  dictTypes,
  codeRules,
  dedupDomains,
  paymentAccounts,
  termTemplates,
  paymentMethodOptions,
  currencyOptions,
  reminderRules,
  reminderDepartmentName,
  canDict,
  canPool,
  canCap,
  canReminderManage,
  isL1,
  initialTab,
}: {
  dictionaries: DictionaryItem[];
  policies: PolicyRow[];
  caps: HolderCapRow[];
  members: SettingsMember[];
  dictTypes: string[];
  codeRules: CodeRuleRow[];
  dedupDomains: DedupDomainRow[];
  paymentAccounts: PaymentAccountView[];
  termTemplates: TermTemplateView[];
  paymentMethodOptions: Array<{ value: string; label: string }>;
  currencyOptions: Array<{ value: string; label: string }>;
  reminderRules: ReminderRuleConfig[];
  reminderDepartmentName: string;
  canDict: boolean;
  canPool: boolean;
  canCap: boolean;
  canReminderManage: boolean;
  isL1: boolean;
  initialTab?: SettingsTab;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  /** 弹窗未关闭时的错误提示；弹窗关闭后的结果统一走顶部 toast */
  const [inline, setInline] = useState<string | null>(null);
  /** 右侧抽屉：当前正在维护的选项分类 */
  const [dictSheetType, setDictSheetType] = useState<string | null>(null);

  const tabs: { key: SettingsTab; label: string }[] = [
    ...(canDict
      ? [
          { key: "dict" as const, label: "自定义选项" },
          { key: "code" as const, label: "编号规则" },
        ]
      : []),
    ...(canPool || canCap ? [{ key: "policy" as const, label: "策略" }] : []),
    ...(canReminderManage ? [{ key: "reminder" as const, label: "提醒规则" }] : []),
  ];
  const [tab, setTab] = useState<SettingsTab>(() =>
    initialTab && tabs.some((item) => item.key === initialTab) ? initialTab : (tabs[0]?.key ?? "dict"),
  );

  const [dictDialog, setDictDialog] = useState<DictDialog>(null);
  const [dictType, setDictType] = useState("");
  const [dictCode, setDictCode] = useState("");
  const [dictLabel, setDictLabel] = useState("");
  const [dictLabelEn, setDictLabelEn] = useState("");
  const [dictSort, setDictSort] = useState("0");
  const [dictEnabled, setDictEnabled] = useState(true);
  const [dictDeleteTarget, setDictDeleteTarget] = useState<DictionaryItem | null>(null);
  const [dictDisableTarget, setDictDisableTarget] = useState<DictionaryItem | null>(null);
  const [dictMigrateTo, setDictMigrateTo] = useState("");

  const [policyDialog, setPolicyDialog] = useState<PolicyDialog>(null);
  const [policyHolderCap, setPolicyHolderCap] = useState("150");
  const [policyManagerCap, setPolicyManagerCap] = useState("500");
  const [policyThreshold, setPolicyThreshold] = useState("80");
  const [policyTtl, setPolicyTtl] = useState("7");
  const [policyClaimMode, setPolicyClaimMode] = useState("self");

  const [capDialog, setCapDialog] = useState<CapDialog>(null);
  const [removeTarget, setRemoveTarget] = useState<HolderCapRow | null>(null);

  const [codePrefixes, setCodePrefixes] = useState<Record<string, string>>(() =>
    Object.fromEntries(codeRules.map((rule) => [rule.codeType, rule.prefix])),
  );

  /** 免尾缀域名：抽屉、新增输入、错误态与删除确认 */
  const [dedupSheetOpen, setDedupSheetOpen] = useState(false);
  const [domainDraft, setDomainDraft] = useState("");
  const [domainDraftInvalid, setDomainDraftInvalid] = useState(false);
  const [domainDeleteTarget, setDomainDeleteTarget] = useState<DedupDomainRow | null>(null);
  const dedupEnabledCount = dedupDomains.filter((item) => item.enabled).length;

  function saveDomain(input: { id?: string; domain: string; enabled: boolean }) {
    startTransition(async () => {
      const result = await saveDedupDomain(input);
      if (!result.ok) {
        if (!input.id) {
          setDomainDraftInvalid(true);
        }
        toast(result.message, "error");
        return;
      }
      setDomainDraft("");
      setDomainDraftInvalid(false);
      toast(result.message);
      router.refresh();
    });
  }

  function addDomain() {
    const error = validateDedupDomain(domainDraft);
    if (error) {
      setDomainDraftInvalid(true);
      toast(error, "error");
      return;
    }
    saveDomain({ domain: normalizeDedupDomain(domainDraft), enabled: true });
  }

  function toggleDomain(item: DedupDomainRow) {
    saveDomain({ id: item.id, domain: item.domain, enabled: !item.enabled });
  }

  function removeDomain() {
    const target = domainDeleteTarget;
    if (!target) {
      return;
    }
    startTransition(async () => {
      const result = await deleteDedupDomain({ id: target.id });
      setDomainDeleteTarget(null);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  /** 字典抽屉的滚动锁定与 Esc 收起统一由共享 Drawer（overlay 栈）处理 */

  const dictEditable = canDict && isL1;

  const editingDict = dictDialog?.mode === "edit" ? dictDialog.item : null;
  const dictCodeTouched = editingDict ? dictCode.trim() !== editingDict.code : false;
  const dictUsage = editingDict?.usage ?? 0;
  // 换类型但没手动改编码时，服务端会按新别名换前缀，这里同步给个预览
  const editingOldPrefix = editingDict ? crmDictionaryCodePrefix(editingDict.dictType) : "";
  const editingRest =
    editingDict && editingDict.code.startsWith(editingOldPrefix)
      ? editingDict.code.slice(editingOldPrefix.length)
      : (editingDict?.code ?? "");
  const nextTypeCode =
    editingDict && dictType !== editingDict.dictType && !dictCodeTouched
      ? `${crmDictionaryCodePrefix(dictType)}${editingRest}`
      : "";

  const typeOptions = [
    ...CRM_DICTIONARY_TYPES.map((type) => ({
      value: type.key,
      label: `${type.label}（${type.key}）`,
    })),
    ...CRM_PRODUCT_DICTIONARY_TYPES.map((type) => ({
      value: type.key,
      label: `${type.label}（${type.key}）`,
    })),
    ...CRM_DOCUMENT_DICTIONARY_TYPES.map((type) => ({
      value: type.key,
      label: `${type.label}（${type.key}）`,
    })),
    ...dictTypes
      .filter(
        (type) =>
          !CRM_DICTIONARY_TYPES.some((item) => item.key === type) &&
          !CRM_PRODUCT_DICTIONARY_TYPES.some((item) => item.key === type) &&
          !CRM_DOCUMENT_DICTIONARY_TYPES.some((item) => item.key === type),
      )
      .map((type) => ({ value: type, label: type })),
  ];

  const grouped = new Map<string, DictionaryItem[]>();
  for (const item of dictionaries) {
    const bucket = grouped.get(item.dictType);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(item.dictType, [item]);
    }
  }

  /** 客户管理板块：5 个客户字典类型，外加历史遗留的未知类型（不丢弃数据） */
  const customerDictTypes = [
    ...CRM_DICTIONARY_TYPES.map((type) => type.key),
    ...[...grouped.keys()].filter(
      (key) =>
        !CRM_DICTIONARY_TYPES.some((type) => type.key === key) &&
        !CRM_PRODUCT_DICTIONARY_TYPES.some((type) => type.key === key) &&
        !CRM_DOCUMENT_DICTIONARY_TYPES.some((type) => type.key === key),
    ),
  ].filter((key) => grouped.has(key));
  /** 产品管理板块：产品、产品名称、规格等 8 个产品字典类型 */
  const productDictTypes = CRM_PRODUCT_DICTIONARY_TYPES.map((type) => type.key).filter((key) =>
    grouped.has(key),
  );
  /** 报价合同管理板块：价格条款、付款方式、起运港等 11 个贸易条款字典类型 */
  const documentDictTypes = CRM_DOCUMENT_DICTIONARY_TYPES.map((type) => type.key).filter((key) =>
    grouped.has(key),
  );

  const sheetItems = dictSheetType ? (grouped.get(dictSheetType) ?? []) : [];
  const sheetLabel = dictSheetType ? crmDictionaryLabel(dictSheetType) : "";
  const sheetEnabled = sheetItems.filter((item) => item.enabled).length;
  /** 停用迁移的候选：同类型下其他启用项 */
  const dictMigrateOptions = dictDisableTarget
    ? sheetItems.filter((item) => item.enabled && item.id !== dictDisableTarget.id)
    : [];

  function openDictSheet(type: string) {
    setInline(null);
    setDictDialog(null);
    setDictSheetType(type);
  }

  function closeDictSheet() {
    setDictSheetType(null);
    setDictDialog(null);
    setInline(null);
    setDictDisableTarget(null);
    setDictMigrateTo("");
  }

  function openCreateDict() {
    setInline(null);
    setDictType(dictSheetType ?? CRM_DICTIONARY_TYPES[0]?.key ?? "");
    setDictCode("");
    setDictLabel("");
    setDictLabelEn("");
    setDictSort("0");
    setDictEnabled(true);
    setDictDialog({ mode: "create" });
  }

  /** 抽屉内直接切换启用状态：停用且有引用时先让管理员选择迁移目标 */
  function toggleDictEnabled(item: DictionaryItem) {
    if (item.enabled && item.usage > 0) {
      setInline(null);
      setDictMigrateTo("");
      setDictDisableTarget(item);
      return;
    }
    startTransition(async () => {
      const result = await saveDictionaryItem({
        id: item.id,
        dictType: item.dictType,
        code: "",
        label: item.label,
        labelEn: item.labelEn,
        sort: item.sort,
        enabled: !item.enabled,
      });
      if (result.ok) {
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function openEditDict(item: DictionaryItem) {
    setInline(null);
    setDictType(item.dictType);
    setDictCode(item.code);
    setDictLabel(item.label);
    setDictLabelEn(item.labelEn);
    setDictSort(String(item.sort));
    setDictEnabled(item.enabled);
    setDictDialog({ mode: "edit", item });
  }

  function submitDict() {
    const editing = dictDialog?.mode === "edit" ? dictDialog.item : null;
    startTransition(async () => {
      const result = await saveDictionaryItem({
        id: editing?.id,
        dictType,
        // 编码没动过就留空，交给服务端沿用旧值（换类型时自动换前缀）
        code: editing && dictCode.trim() === editing.code ? "" : dictCode,
        label: dictLabel,
        labelEn: dictLabelEn,
        sort: Number(dictSort || 0),
        enabled: dictEnabled,
      });
      if (result.ok) {
        setDictDialog(null);
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function confirmDeleteDict() {
    const target = dictDeleteTarget;
    if (!target) {
      return;
    }
    startTransition(async () => {
      const result = await deleteDictionaryItem({ id: target.id });
      if (result.ok) {
        setDictDeleteTarget(null);
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  /** 停用选项：migrate=true 时先批量迁移客户引用，false 表示仅停用 */
  function confirmDisableDict(migrate: boolean) {
    const target = dictDisableTarget;
    if (!target) {
      return;
    }
    startTransition(async () => {
      const result = await disableDictionaryItem({
        id: target.id,
        migrateToCode: migrate ? dictMigrateTo : "",
      });
      if (result.ok) {
        setDictDisableTarget(null);
        setDictMigrateTo("");
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function submitCodeRule(rule: CodeRuleRow) {
    startTransition(async () => {
      const result = await saveCodeRule({
        codeType: rule.codeType,
        prefix: codePrefixes[rule.codeType] ?? "",
      });
      setInline(null);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function openPolicy(row: PolicyRow) {
    setInline(null);
    setPolicyHolderCap(String(row.holderCap));
    setPolicyManagerCap(String(row.managerHolderCap));
    setPolicyThreshold(String(row.keyGradeThreshold));
    setPolicyTtl(String(row.keyPendingTtlDays));
    setPolicyClaimMode(row.claimMode);
    setPolicyDialog(row);
  }

  function submitPolicy() {
    if (!policyDialog) {
      return;
    }
    startTransition(async () => {
      const result = await savePoolPolicy({
        departmentId: policyDialog.departmentId,
        holderCap: Number(policyHolderCap || 0),
        managerHolderCap: Number(policyManagerCap || 0),
        keyGradeThreshold: Number(policyThreshold || 0),
        keyPendingTtlDays: Number(policyTtl || 1),
        claimMode: policyClaimMode,
      });
      if (result.ok) {
        setPolicyDialog(null);
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function openCap(row?: HolderCapRow) {
    setInline(null);
    setCapDialog({
      userId: row?.userId ?? members[0]?.id ?? "",
      holderCap: row?.holderCap === null || row?.holderCap === undefined ? "" : String(row.holderCap),
      reason: row?.reason ?? "",
      validUntil: row?.validUntil ? row.validUntil.slice(0, 10) : "",
    });
  }

  function submitCap() {
    if (!capDialog) {
      return;
    }
    startTransition(async () => {
      const result = await saveHolderCap({
        userId: capDialog.userId,
        holderCap: capDialog.holderCap.trim() === "" ? null : Number(capDialog.holderCap),
        reason: capDialog.reason,
        validUntil: capDialog.validUntil,
      });
      if (result.ok) {
        setCapDialog(null);
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  function confirmRemoveCap() {
    if (!removeTarget) {
      return;
    }
    const userId = removeTarget.userId;
    startTransition(async () => {
      const result = await removeHolderCap({ userId });
      if (result.ok) {
        setRemoveTarget(null);
        setInline(null);
        toast(result.message, "success");
        router.refresh();
      } else {
        setInline(result.message);
      }
    });
  }

  /** 三个板块共用同一行结构：名称 + 右侧项数/启用数 + 箭头 */
  function renderDictionaryRows(types: string[]) {
    return types.map((type) => {
      const items = grouped.get(type) ?? [];
      return (
        <li key={type}>
          <button
            type="button"
            onClick={() => openDictSheet(type)}
            aria-haspopup="dialog"
            className={dictRowButton}
          >
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-zinc-900">
              {crmDictionaryLabel(type)}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-zinc-400">
              {items.length} 项 · {items.filter((item) => item.enabled).length} 启用
            </span>
            <ChevronRight className={dictRowChevron} />
          </button>
        </li>
      );
    });
  }

  return (
    <div className="w-full">
        <div className={headerRow}>
          <div>
            <h1 className={pageTitle}>CRM 设置</h1>
            <p className={pageSubtitle}>
              自定义选项、编号规则、策略与提醒规则的唯一入口 · 自定义选项仅 L1 可改，策略与提醒规则由 L1 或本部门 L2 维护
            </p>
          </div>
        </div>

        <div className="mt-5">
          <div className={segmented}>
            {tabs.map((item) => (
              <button
                key={item.key}
                type="button"
                className={tab === item.key ? segmentedActive : segmentedIdle}
                aria-current={tab === item.key ? "page" : undefined}
                onClick={() => setTab(item.key)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {tab === "dict" && canDict ? (
          <section className="mt-6">
            <div className={sectionHead}>
              <div>
                <h2 className={sectionTitle}>自定义选项</h2>
                <p className={sectionDesc}>
                  客户等级、来源、区域、客户类型、置公原因等下拉选项都取自这里；停用后不再出现在新建表单中。
                </p>
              </div>
            </div>

            {!dictEditable ? (
              <p className={`${meta} mt-2`}>自定义选项是租户级配置，当前账号只有查看权限。</p>
            ) : null}

            <div className="mt-3 grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <section className={`${cardSurface} overflow-hidden`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.05] px-4 py-3">
                  <div className="min-w-0">
                    <h3 className={sectionTitle}>客户管理</h3>
                    <p className={`${meta} mt-0.5`}>客户档案相关的下拉选项</p>
                  </div>
                  <span className={`${badge("muted")} shrink-0`}>{customerDictTypes.length + 1} 项</span>
                </div>
                <div className={dictRowScroll}>
                  <ul className={dictRowList}>
                    {renderDictionaryRows(customerDictTypes)}
                    <li>
                      <button
                        type="button"
                        onClick={() => setDedupSheetOpen(true)}
                        aria-haspopup="dialog"
                        className={dictRowButton}
                      >
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-zinc-900">
                          邮箱免尾缀查重
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-zinc-400">
                          {dedupDomains.length} 项 · {dedupEnabledCount} 启用
                        </span>
                        <ChevronRight className={dictRowChevron} />
                      </button>
                    </li>
                  </ul>
                </div>
              </section>

              <section className={`${cardSurface} overflow-hidden`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.05] px-4 py-3">
                  <div className="min-w-0">
                    <h3 className={sectionTitle}>产品管理</h3>
                    <p className={`${meta} mt-0.5`}>产品档案相关的下拉选项</p>
                  </div>
                  <span className={`${badge("muted")} shrink-0`}>{productDictTypes.length} 项</span>
                </div>
                {productDictTypes.length > 0 ? (
                  <div className={dictRowScroll}>
                    <ul className={dictRowList}>{renderDictionaryRows(productDictTypes)}</ul>
                  </div>
                ) : (
                  <p className="px-4 py-10 text-center text-[12px] leading-relaxed text-zinc-500">
                    产品相关自定义选项暂未维护，创建后在此展示。
                  </p>
                )}
              </section>

              <section className={`${cardSurface} overflow-hidden`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.05] px-4 py-3">
                  <div className="min-w-0">
                    <h3 className={sectionTitle}>报价合同管理</h3>
                    <p className={`${meta} mt-0.5`}>报价单与合同共用的下拉选项</p>
                  </div>
                  <span className={`${badge("muted")} shrink-0`}>{documentDictTypes.length} 项</span>
                </div>
                {documentDictTypes.length > 0 ? (
                  <div className={dictRowScroll}>
                    <ul className={dictRowList}>{renderDictionaryRows(documentDictTypes)}</ul>
                  </div>
                ) : (
                  <p className="px-4 py-10 text-center text-[12px] leading-relaxed text-zinc-500">
                    报价合同相关自定义选项暂未维护，创建后在此展示。
                  </p>
                )}
              </section>
            </div>

            {isL1 ? (
              <div className="mt-6 space-y-4">
                <div className={sectionHead}>
                  <div>
                    <h2 className={sectionTitle}>收款账户与合同条款模板</h2>
                    <p className={sectionDesc}>
                      合同对外 PDF 的固定收款信息与英文条款来源；仅 L1 可维护，保存后新合同生效。
                    </p>
                  </div>
                </div>
                <ContractTradeSettings
                  accounts={paymentAccounts}
                  templates={termTemplates}
                  paymentMethods={paymentMethodOptions}
                  currencies={currencyOptions}
                />
              </div>
            ) : null}

          </section>
        ) : null}

        {tab === "code" && canDict ? (
        <section className="mt-6">
          <div className={sectionHead}>
            <div>
              <h2 className={sectionTitle}>编号规则</h2>
              <p className={sectionDesc}>
                编号格式为「前缀 + 年月 + 4 位序号」；保存后只影响之后生成的新编号，历史编号不变。
              </p>
            </div>
          </div>
          <div className={`${bentoGrid} sm:grid-cols-2 lg:grid-cols-4`}>
            {codeRules.map((rule) => (
              <div key={rule.codeType} className={bentoCard}>
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[13px] font-semibold text-zinc-900">{rule.label}</span>
                  <span className={`${badge(rule.configured ? "blue" : "muted")} shrink-0`}>
                    {rule.configured ? "已自定义" : "默认前缀"}
                  </span>
                </div>
                <p className="mt-5 truncate text-lg font-semibold tabular-nums tracking-tight text-zinc-700">
                  {(codePrefixes[rule.codeType] || rule.prefix) + "2026110001"}
                </p>
                <p className="mt-1 text-[11px] text-zinc-400">前缀 + 年月 + 4 位序号</p>
                <div className="mt-auto pt-5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-400">
                      前缀
                    </span>
                    <span className="text-[10px] text-zinc-300">最多 4 位</span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      className={codePrefixInput}
                      value={codePrefixes[rule.codeType] ?? ""}
                      maxLength={4}
                      disabled={!dictEditable || pending}
                      onChange={(event) =>
                        setCodePrefixes((current) => ({
                          ...current,
                          [rule.codeType]: event.target.value.toUpperCase(),
                        }))
                      }
                      aria-label={`${rule.label}前缀`}
                    />
                    <button
                      type="button"
                      className={ghostAction}
                      onClick={() => submitCodeRule(rule)}
                      disabled={!dictEditable || pending}
                    >
                      保存
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tab === "policy" && canPool ? (
        <section className="mt-6">
          <div className={sectionHead}>
            <div>
              <h2 className={sectionTitle}>公共池策略</h2>
              <p className={sectionDesc}>
                按部门配置私海上限、重点池阈值与候选有效期；成员个体上限优先于这里。
              </p>
            </div>
          </div>

          <div className={`${bentoGrid} md:grid-cols-2 lg:grid-cols-3`}>
            {policies.map((row) => (
              <div key={row.departmentId} className={bentoCard}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[14px] font-semibold tracking-tight text-zinc-900">
                        {row.departmentName}
                      </span>
                      <span className={`${badge(row.configured ? "blue" : "muted")} shrink-0`}>
                        {row.configured ? "已配置" : "默认值"}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      领取方式 · {CLAIM_MODE_LABEL[row.claimMode] ?? row.claimMode}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={ghostAction}
                    onClick={() => openPolicy(row)}
                    disabled={!row.canWrite || pending}
                  >
                    配置
                  </button>
                </div>

                <dl className="mt-4 grid grid-cols-2 gap-2">
                  <PolicyStat label="成员上限" value={row.holderCap} />
                  <PolicyStat label="主管上限" value={row.managerHolderCap} />
                  <PolicyStat label="重点池阈值" value={`≥ ${row.keyGradeThreshold}`} />
                  <PolicyStat label="候选期（天）" value={row.keyPendingTtlDays} />
                </dl>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tab === "policy" && canCap ? (
        <section className="mt-6">
          <div className={sectionHead}>
            <div>
              <h2 className={sectionTitle}>个体私海上限</h2>
              <p className={sectionDesc}>
                单独覆盖某个成员的持有上限，留空表示沿用部门策略；可带失效时间，到期自动回落。
              </p>
            </div>
            <button type="button" className={btnBlue} onClick={() => openCap()} disabled={pending}>
              新增覆盖
            </button>
          </div>

          {caps.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-dashed border-black/[0.08] bg-white/70 px-4 py-8 text-center text-[12px] leading-relaxed text-zinc-500">
              还没有个体上限覆盖，所有成员都按部门策略计算。
            </p>
          ) : (
            <div className={`${bentoGrid} md:grid-cols-2 lg:grid-cols-3`}>
              {caps.map((row) => (
                <div key={row.userId} className={bentoCard}>
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 truncate text-[14px] font-semibold tracking-tight text-zinc-900">
                      {row.userName}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className="rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-apple-canvas disabled:opacity-40"
                        onClick={() => openCap(row)}
                        disabled={pending}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        onClick={() => {
                          setInline(null);
                          setRemoveTarget(row);
                        }}
                        disabled={pending}
                      >
                        清除
                      </button>
                    </div>
                  </div>

                  <p className="mt-4 text-[24px] font-semibold tabular-nums tracking-tight text-zinc-900">
                    {row.holderCap === null ? "按部门" : row.holderCap}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {row.holderCap === null ? "沿用部门策略，不单独覆盖" : "私海上限"}
                  </p>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-black/[0.04] pt-2.5">
                    <span className="shrink-0 text-[11px] text-zinc-400">
                      {formatDay(row.validUntil)}
                    </span>
                    <span className="min-w-0 truncate text-[11px] text-zinc-500">
                      {row.reason || "无备注"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ) : null}

      {tab === "reminder" && canReminderManage ? (
        <section className="mt-6">
          <h2 className={sectionTitle}>提醒规则</h2>
          <ReminderRulesClient
            rules={reminderRules}
            canManage={canReminderManage}
            departmentName={reminderDepartmentName}
          />
        </section>
      ) : null}

      {dictSheetType ? (
        <Drawer
          title={`${sheetLabel}（${sheetItems.length} 项）`}
          description={dictSheetType}
          onClose={closeDictSheet}
          pending={pending}
          size="xs"
          zClassName="z-drawer"
          animated
          shadowClassName="shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)]"
        >

            {inline ? (
              <p className="border-b border-rose-100 bg-rose-50 px-5 py-2 text-[12px] leading-relaxed text-rose-600">
                {inline}
              </p>
            ) : null}

            {dictDialog ? (
              <>
                <div className="flex-1 overflow-y-auto px-5 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13px] font-semibold text-zinc-900">
                      {dictDialog.mode === "edit" ? "编辑选项" : "新增选项"}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setDictDialog(null)}
                      disabled={pending}
                      className="rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-800 disabled:opacity-40"
                    >
                      返回列表
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-500">
                    同一类型下编码唯一；改编码会把客户档案里的旧编码一并改掉
                  </p>

                  <div className="mt-4 grid gap-3.5">
                    <label>
                      <span className={fieldLabel}>选项类型 *</span>
                      <Select
                        value={dictType}
                        onValueChange={setDictType}
                        className="w-full"
                        disabled={dictUsage > 0}
                        options={typeOptions}
                      />
                      <span className={meta}>
                        {dictUsage > 0
                          ? `已有 ${dictUsage} 条客户档案使用该选项，不能更换类型`
                          : editingDict
                            ? nextTypeCode
                              ? `改类型后编码会自动变为 ${nextTypeCode}`
                              : "改类型会把该选项移到另一组"
                            : "决定这组选项用在哪里；括号里是程序内部标识"}
                      </span>
                    </label>
                    <label>
                      <span className={fieldLabel}>编码</span>
                      <input
                        className={input}
                        value={dictCode}
                        onChange={(event) => setDictCode(event.target.value.toLowerCase())}
                        maxLength={CRM_DICTIONARY_CODE_MAX}
                        placeholder="留空自动生成，如 ct_jxs"
                      />
                      <span className={meta}>
                        {editingDict && dictUsage > 0 && dictCodeTouched
                          ? `保存后这 ${dictUsage} 条客户档案的编码会一并改为 ${dictCode.trim() || "新编码"}`
                          : editingDict
                            ? `当前 ${dictUsage} 条客户档案使用该编码；建议 2~8 位，改动会同步档案`
                            : "存进数据库的值，建议 2~8 位短码；留空按「类型别名_拼音首字母」生成"}
                      </span>
                    </label>
                    <label>
                      <span className={fieldLabel}>显示名称 *</span>
                      <input
                        className={input}
                        value={dictLabel}
                        onChange={(event) => setDictLabel(event.target.value)}
                        maxLength={80}
                        placeholder="如：A 级（重点客户）"
                      />
                    </label>
                    <label>
                      <span className={fieldLabel}>英文名称</span>
                      <input
                        className={input}
                        value={dictLabelEn}
                        onChange={(event) => setDictLabelEn(event.target.value)}
                        maxLength={120}
                        placeholder="如：Grade A；用于报价单 / 合同 PDF"
                      />
                      <span className={meta}>对外单据优先使用英文名称，留空则使用显示名称。</span>
                    </label>
                    <label>
                      <span className={fieldLabel}>排序</span>
                      <input
                        className={input}
                        type="number"
                        min={0}
                        max={9999}
                        value={dictSort}
                        onChange={(event) => setDictSort(event.target.value)}
                      />
                    </label>
                    <div className="flex items-center justify-between gap-3 rounded-xl bg-apple-canvas px-3.5 py-2.5">
                      <div>
                        <p className="text-[12px] font-medium text-zinc-900">启用该选项</p>
                        <p className="mt-0.5 text-[11px] text-zinc-500">停用后不再出现在新建表单</p>
                      </div>
                      <Switch checked={dictEnabled} onChange={setDictEnabled} label="启用该选项" />
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2.5 border-t border-black/[0.05] px-5 py-3.5">
                  <button
                    type="button"
                    className={btnGhost}
                    onClick={() => setDictDialog(null)}
                    disabled={pending}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className={btnBlue}
                    onClick={submitDict}
                    disabled={pending || !dictType.trim() || !dictLabel.trim()}
                  >
                    {pending ? "保存中…" : "保存"}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3 px-5 py-3">
                  <p className="text-[11px] text-zinc-500">
                    {sheetEnabled} 启用 · {sheetItems.length - sheetEnabled} 停用
                  </p>
                  <button
                    type="button"
                    className={btnBlue}
                    onClick={openCreateDict}
                    disabled={!dictEditable || pending}
                  >
                    新增选项
                  </button>
                </div>
                <ul className="flex-1 divide-y divide-black/[0.04] overflow-y-auto border-t border-black/[0.05]">
                  {sheetItems.length === 0 ? (
                    <li className="px-5 py-12 text-center text-[12px] text-zinc-500">
                      该分类下还没有选项。
                    </li>
                  ) : (
                    sheetItems.map((item) => (
                      <li key={item.id} className="flex items-center gap-3 px-5 py-3">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] text-zinc-900">{item.label}</p>
                          <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                            {item.code} · {item.usage > 0 ? `${item.usage} 条在用` : "未使用"}
                          </p>
                        </div>
                        <Switch
                          checked={item.enabled}
                          onChange={() => toggleDictEnabled(item)}
                          disabled={!dictEditable || pending}
                          label={`${item.enabled ? "停用" : "启用"} ${item.label}`}
                        />
                        <button
                          type="button"
                          onClick={() => openEditDict(item)}
                          disabled={!dictEditable || pending}
                          className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:opacity-40"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setInline(null);
                            setDictDeleteTarget(item);
                          }}
                          disabled={!dictEditable || pending || item.usage > 0}
                          className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                        >
                          删除
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              </>
            )}
          </Drawer>
      ) : null}

      {dedupSheetOpen ? (
        <Drawer
          title={`邮箱免尾缀查重（${dedupDomains.length} 项）`}
          description="email_dedup_domains"
          onClose={() => {
            if (!pending) {
              setDedupSheetOpen(false);
              setDomainDraftInvalid(false);
            }
          }}
          pending={pending}
          size="xs"
          zClassName="z-drawer"
          animated
          shadowClassName="shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)]"
        >
          <div className="flex items-center justify-between gap-3 px-5 py-3">
            <p className="text-[11px] text-zinc-500">
              {dedupEnabledCount} 启用 · {dedupDomains.length - dedupEnabledCount} 停用
            </p>
          </div>

          <div className="border-t border-black/[0.05] px-5 py-3">
            {dictEditable ? (
              <div className="flex items-end gap-2">
                <label className="min-w-0 flex-1">
                  <span className={fieldLabel}>新增域名</span>
                  <input
                    className={domainDraftInvalid ? `${input} ${inputInvalid}` : input}
                    aria-invalid={domainDraftInvalid || undefined}
                    value={domainDraft}
                    maxLength={DEDUP_DOMAIN_MAX_LENGTH + 20}
                    onChange={(event) => {
                      setDomainDraft(event.target.value);
                      setDomainDraftInvalid(false);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        addDomain();
                      }
                    }}
                    placeholder="如 gmail.com，可粘贴 https://gmail.com/"
                  />
                </label>
                <button
                  type="button"
                  className={btnBlue}
                  onClick={addDomain}
                  disabled={pending || !domainDraft.trim()}
                >
                  添加
                </button>
              </div>
            ) : (
              <p className={meta}>免尾缀清单是租户级配置，当前账号只有查看权限。</p>
            )}
            <p className={`${meta} mt-2`}>
              这些公共邮箱域不参与跨客户查重；企业域仍会硬拦截。停用或删除后重新参与查重，历史数据不受影响。
            </p>
          </div>

          <ul className="flex-1 divide-y divide-black/[0.04] overflow-y-auto border-t border-black/[0.05]">
            {dedupDomains.length === 0 ? (
              <li className="px-5 py-12 text-center text-[12px] text-zinc-500">
                清单为空：所有邮箱域都会参与查重。
              </li>
            ) : (
              dedupDomains.map((item) => (
                <li key={item.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] text-zinc-900">{item.domain}</p>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                      {item.enabled ? "启用 · 不参与查重" : "停用 · 参与查重"}
                    </p>
                  </div>
                  <Switch
                    checked={item.enabled}
                    onChange={() => toggleDomain(item)}
                    disabled={!dictEditable || pending}
                    label={`${item.enabled ? "停用" : "启用"} ${item.domain}`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setDomainDraftInvalid(false);
                      setDomainDeleteTarget(item);
                    }}
                    disabled={!dictEditable || pending}
                    className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                  >
                    删除
                  </button>
                </li>
              ))
            )}
          </ul>
        </Drawer>
      ) : null}

      <Modal
        open={policyDialog !== null}
        title={`${policyDialog?.departmentName ?? ""} · 公共池策略`}
        description="0 表示不限；重点池阈值按 ICP 分数 0-100 判定"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setPolicyDialog(null);
          }
        }}
        footer={
          <>
            {inline ? (
              <p className="mr-auto max-w-[62%] text-[12px] leading-relaxed text-rose-600">{inline}</p>
            ) : null}
            <button type="button" className={btnGhost} onClick={() => setPolicyDialog(null)} disabled={pending}>
              取消
            </button>
            <button type="button" className={btnBlue} onClick={submitPolicy} disabled={pending}>
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <div className={formGrid}>
          <label>
            <span className={fieldLabel}>成员私海上限</span>
            <input
              className={input}
              type="number"
              min={0}
              value={policyHolderCap}
              onChange={(event) => setPolicyHolderCap(event.target.value)}
            />
          </label>
          <label>
            <span className={fieldLabel}>主管私海上限</span>
            <input
              className={input}
              type="number"
              min={0}
              value={policyManagerCap}
              onChange={(event) => setPolicyManagerCap(event.target.value)}
            />
          </label>
          <label>
            <span className={fieldLabel}>重点池阈值</span>
            <input
              className={input}
              type="number"
              min={0}
              max={100}
              value={policyThreshold}
              onChange={(event) => setPolicyThreshold(event.target.value)}
            />
          </label>
          <label>
            <span className={fieldLabel}>候选有效期（天）</span>
            <input
              className={input}
              type="number"
              min={1}
              max={90}
              value={policyTtl}
              onChange={(event) => setPolicyTtl(event.target.value)}
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>领取方式</span>
            <Select
              className="w-full"
              value={policyClaimMode}
              onValueChange={setPolicyClaimMode}
              options={[
                { value: "self", label: "自助领用（成员自己从公共池领取）" },
                { value: "assign", label: "主管分配（仅主管分配）" },
              ]}
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={capDialog !== null}
        title="个体私海上限"
        description="优先于部门策略；留空表示不覆盖"
        pending={pending}
        onClose={() => {
          if (!pending) {
            setCapDialog(null);
          }
        }}
        footer={
          <>
            {inline ? (
              <p className="mr-auto max-w-[62%] text-[12px] leading-relaxed text-rose-600">{inline}</p>
            ) : null}
            <button type="button" className={btnGhost} onClick={() => setCapDialog(null)} disabled={pending}>
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={submitCap}
              disabled={pending || !capDialog?.userId}
            >
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        {capDialog ? (
          <div className={formGrid}>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>成员 *</span>
              <Select
                className="w-full"
                value={capDialog.userId}
                onValueChange={(value) => setCapDialog((current) => current && { ...current, userId: value })}
                options={[
                  { value: "", label: "请选择成员" },
                  ...members.map((member) => ({
                    value: member.id,
                    label: `${member.name}（${member.departmentName}）`,
                  })),
                ]}
              />
            </label>
            <label>
              <span className={fieldLabel}>私海上限</span>
              <input
                className={input}
                type="number"
                min={0}
                value={capDialog.holderCap}
                onChange={(event) =>
                  setCapDialog((current) => current && { ...current, holderCap: event.target.value })
                }
                placeholder="留空 = 按部门策略"
              />
            </label>
            <label>
              <span className={fieldLabel}>失效日期</span>
              <input
                className={input}
                type="date"
                value={capDialog.validUntil}
                onChange={(event) =>
                  setCapDialog((current) => current && { ...current, validUntil: event.target.value })
                }
              />
            </label>
            <label className="sm:col-span-2">
              <span className={fieldLabel}>原因</span>
              <input
                className={input}
                value={capDialog.reason}
                maxLength={200}
                onChange={(event) =>
                  setCapDialog((current) => current && { ...current, reason: event.target.value })
                }
                placeholder="如：新客户攻坚期临时扩容"
              />
            </label>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={removeTarget !== null}
        title="清除个体上限？"
        description={`「${removeTarget?.userName ?? ""}」将回落到部门策略计算私海上限。`}
        confirmLabel="清除"
        danger
        pending={pending}
        onConfirm={confirmRemoveCap}
        onCancel={() => {
          if (!pending) {
            setRemoveTarget(null);
          }
        }}
      >
        {inline ? (
          <p className="mt-1 text-[12px] leading-relaxed text-rose-600">{inline}</p>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={dictDeleteTarget !== null}
        title={`删除选项「${dictDeleteTarget?.label ?? ""}」？`}
        description={`编码 ${dictDeleteTarget?.code ?? ""} 未被客户档案引用，删除后不可恢复；只是不想再选到它时用「停用」即可。`}
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={confirmDeleteDict}
        onCancel={() => {
          if (!pending) {
            setDictDeleteTarget(null);
          }
        }}
      >
        {inline ? (
          <p className="mt-1 text-[12px] leading-relaxed text-rose-600">{inline}</p>
        ) : null}
      </ConfirmDialog>

      {/* 停用选项：有引用时先选择迁移目标，也可明确选择仅停用 */}
      <ConfirmDialog
        open={dictDisableTarget !== null}
        title={`停用选项「${dictDisableTarget?.label ?? ""}」？`}
        description={`有 ${dictDisableTarget?.usage ?? 0} 条客户档案正在使用该选项。可先迁移到其他启用项再停用；仅停用会保留历史客户的旧编码。`}
        confirmLabel="停用并迁移"
        confirmDisabled={!dictMigrateTo}
        pending={pending}
        onConfirm={() => confirmDisableDict(true)}
        onCancel={() => {
          if (!pending) {
            setDictDisableTarget(null);
            setDictMigrateTo("");
            setInline(null);
          }
        }}
      >
        <div className="mt-3 grid gap-2">
          <label>
            <span className={fieldLabel}>迁移到</span>
            <Select
              value={dictMigrateTo}
              onValueChange={setDictMigrateTo}
              className="w-full"
              options={[
                {
                  value: "",
                  label:
                    dictMigrateOptions.length > 0 ? "请选择目标选项" : "没有其他启用项可用",
                },
                ...dictMigrateOptions.map((item) => ({
                  value: item.code,
                  label: `${item.label}（${item.code}）`,
                })),
              ]}
            />
          </label>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] leading-relaxed text-zinc-500">
              报价单/合同的历史等级快照不会随之改变。
            </p>
            <button
              type="button"
              className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
              onClick={() => confirmDisableDict(false)}
              disabled={pending}
            >
              仅停用
            </button>
          </div>
          {inline ? <p className="text-[11px] leading-relaxed text-rose-600">{inline}</p> : null}
        </div>
      </ConfirmDialog>

      {/* 免尾缀域名删除：删除后该域名邮箱重新参与查重 */}
      <ConfirmDialog
        open={domainDeleteTarget !== null}
        title={`删除免尾缀域名「${domainDeleteTarget?.domain ?? ""}」？`}
        description="删除后来自该域名的邮箱会重新参与跨客户查重，历史数据不受影响。"
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={removeDomain}
        onCancel={() => {
          if (!pending) {
            setDomainDeleteTarget(null);
          }
        }}
      />

    </div>
  );
}
