"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import {
  ChevronDown,
  Filter,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";

import { Select } from "@/components/ui/select";
import { btnBlue, btnGhost } from "@/components/knowledge/tokens";
import type { CrmDictionaryFieldOptions } from "@/lib/crm/dictionary";

import { ColumnSettingsModal } from "./ColumnSettingsModal";
import { ACCOUNT_COLUMN_DEFINITIONS, type AccountColumnSetting } from "./accountColumns";
import {
  ADVANCED_FIELDS,
  advancedField,
  operatorNeedsValue,
  operatorsFor,
  parseAdvancedParam,
  serializeAdvancedParam,
  type AccountFilters,
  type AdvancedCondition,
  type AdvancedFieldKey,
  type AdvancedOperator,
} from "./query";

interface OwnerOption {
  id: string;
  name: string;
}

interface QueryDraft {
  code: string;
  name: string;
  region: string;
  source: string;
  customerType: string;
  grade: string;
  product: string;
  owner: string;
  createdFrom: string;
  createdTo: string;
}

const FILTER_INPUT =
  "h-9 w-full rounded-xl border-0 bg-[#F5F5F7] px-3 text-[12.5px] text-zinc-900 outline-none transition-all duration-200 placeholder:text-zinc-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";
const FIELD_LABEL = "mb-1 block text-[11px] font-medium text-zinc-500";
/** 下拉框与输入框等高：内层 select 由全局样式控制，这里用子选择器压到 h-9 */
const SELECT_COMPACT = "w-full [&>select]:!h-9 [&>select]:!rounded-xl";
const GHOST_ACTION =
  "inline-flex h-8 items-center gap-1.5 rounded-xl bg-apple-canvas px-3 text-[12px] font-medium text-zinc-800 transition-all duration-150 hover:bg-[#eef0f4] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";
const PRIMARY_ACTION =
  "inline-flex h-8 items-center gap-1.5 rounded-xl bg-apple-blue px-3.5 text-[12px] font-medium text-white transition-all duration-150 hover:bg-apple-blue-hover active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

function hasSecondaryFilters(value: QueryDraft): boolean {
  return Boolean(
    value.createdFrom || value.createdTo || value.source || value.customerType || value.product,
  );
}

function draftFromFilters(filters: AccountFilters): QueryDraft {
  return {
    code: filters.code,
    name: filters.name,
    region: filters.region,
    source: filters.source,
    customerType: filters.customerType,
    grade: filters.grade,
    product: filters.product,
    owner: filters.owner,
    createdFrom: filters.createdFrom,
    createdTo: filters.createdTo,
  };
}

/** 客户查询页专属的筛选、 高级查询与列配置模块（与公共池完全独立） */
export function AccountQueryControls({
  filters,
  dictOptions,
  productOptions,
  owners,
  columns,
  onColumnsChange,
}: {
  filters: AccountFilters;
  dictOptions: CrmDictionaryFieldOptions;
  productOptions: string[];
  owners: OwnerOption[];
  columns: AccountColumnSetting[];
  onColumnsChange: (next: AccountColumnSetting[]) => void;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<QueryDraft>(() => draftFromFilters(filters));
  const [advanced, setAdvanced] = useState<AdvancedCondition[]>(() =>
    parseAdvancedParam(filters.adv),
  );
  /** 次要筛选默认收起；已应用的次要条件会自动展开，避免被隐藏 */
  const [moreOpen, setMoreOpen] = useState(() => hasSecondaryFilters(draftFromFilters(filters)));
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);

  // 导航后（查询/重置/翻页）让草稿回到已生效的条件
  useEffect(() => {
    const next = draftFromFilters(filters);
    setDraft(next);
    setAdvanced(parseAdvancedParam(filters.adv));
    if (hasSecondaryFilters(next)) {
      setMoreOpen(true);
    }
  }, [filters]);

  useEffect(() => {
    if (!advancedOpen) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setAdvancedOpen(false);
      }
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [advancedOpen]);

  function buildUrl(nextDraft: QueryDraft, nextAdvanced: AdvancedCondition[]): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(nextDraft)) {
      const trimmed = value.trim();
      if (trimmed) {
        params.set(key, trimmed);
      }
    }
    // 未填值的条件不参与查询，避免把半成品带进 URL
    const usable = nextAdvanced.filter(
      (condition) => !operatorNeedsValue(condition.operator) || condition.value.trim() !== "",
    );
    if (usable.length > 0) {
      params.set("adv", serializeAdvancedParam(usable));
    }
    const query = params.toString();
    return query ? `/crm/accounts?${query}` : "/crm/accounts";
  }

  function submit() {
    router.push(buildUrl(draft, advanced));
  }

  function reset() {
    setDraft({
      code: "",
      name: "",
      region: "",
      source: "",
      customerType: "",
      grade: "",
      product: "",
      owner: "",
      createdFrom: "",
      createdTo: "",
    });
    setAdvanced([]);
    setMoreOpen(false);
    router.push("/crm/accounts");
  }

  function addCondition() {
    setAdvanced((current) => [
      ...current,
      {
        id: `adv-${Date.now()}-${current.length}`,
        logic: "and",
        field: "name",
        operator: "contains",
        value: "",
      },
    ]);
  }

  function updateCondition(id: string, patch: Partial<AdvancedCondition>) {
    setAdvanced((current) =>
      current.map((condition) => (condition.id === id ? { ...condition, ...patch } : condition)),
    );
  }

  function changeConditionField(id: string, field: AdvancedFieldKey) {
    const first = operatorsFor(advancedField(field).kind)[0]?.key ?? "contains";
    updateCondition(id, { field, operator: first, value: "" });
  }

  function applyAdvanced() {
    router.push(buildUrl(draft, advanced));
    setAdvancedOpen(false);
  }

  // 计数只反映已生效的查询（URL），不把未提交的草稿算进去
  const appliedAdvancedCount = parseAdvancedParam(filters.adv).length;
  const appliedBasicCount = [
    filters.code,
    filters.name,
    filters.region,
    filters.source,
    filters.customerType,
    filters.grade,
    filters.product,
    filters.owner,
  ].filter((value) => value.trim() !== "").length;
  const activeCount =
    appliedBasicCount +
    (filters.createdFrom || filters.createdTo ? 1 : 0) +
    appliedAdvancedCount;
  const secondaryActiveCount =
    (draft.createdFrom || draft.createdTo ? 1 : 0) +
    (draft.source ? 1 : 0) +
    (draft.customerType ? 1 : 0) +
    (draft.product ? 1 : 0);

  const selectOptions = (
    label: string,
    options: { code: string; label: string }[],
  ): { value: string; label: string }[] => [
    { value: "", label: `${label}：全部` },
    ...options.map((item) => ({ value: item.code, label: item.label })),
  ];

  function confirmColumns(next: AccountColumnSetting[]) {
    onColumnsChange(next);
    setColumnsOpen(false);
  }

  return (
    <>
      <section className="mt-4 rounded-2xl border border-black/5 bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:p-4">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {/* 第一行：最常用的检索条件，始终展示 */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            <label>
              <span className={FIELD_LABEL}>客户代码</span>
              <input
                className={FILTER_INPUT}
                value={draft.code}
                maxLength={40}
                placeholder="如 C2026110001"
                onChange={(event) =>
                  setDraft((current) => ({ ...current, code: event.target.value }))
                }
              />
            </label>
            <label>
              <span className={FIELD_LABEL}>客户名称</span>
              <input
                className={FILTER_INPUT}
                value={draft.name}
                maxLength={80}
                placeholder="公司或联系人名称"
                onChange={(event) =>
                  setDraft((current) => ({ ...current, name: event.target.value }))
                }
              />
            </label>
            <label>
              <span className={FIELD_LABEL}>所属区域</span>
              <Select
                className={SELECT_COMPACT}
                value={draft.region}
                onValueChange={(value) => setDraft((current) => ({ ...current, region: value }))}
                options={selectOptions("区域", dictOptions.region)}
              />
            </label>
            <label>
              <span className={FIELD_LABEL}>客户等级</span>
              <Select
                className={SELECT_COMPACT}
                value={draft.grade}
                onValueChange={(value) => setDraft((current) => ({ ...current, grade: value }))}
                options={selectOptions("等级", dictOptions.grade)}
              />
            </label>
            <label className="col-span-2 sm:col-span-1">
              <span className={FIELD_LABEL}>业务员</span>
              <Select
                className={SELECT_COMPACT}
                value={draft.owner}
                onValueChange={(value) => setDraft((current) => ({ ...current, owner: value }))}
                options={[
                  { value: "", label: "业务员：全部" },
                  ...owners.map((owner) => ({ value: owner.id, label: owner.name })),
                ]}
              />
            </label>
          </div>

          {/* 其余条件收纳进可折叠区域，按需展开 */}
          {moreOpen ? (
            <div className="mt-2.5 animate-[fade-in_0.18s_ease]">
              <div className="grid grid-cols-2 gap-2.5 pt-0.5 sm:grid-cols-3 lg:grid-cols-5">
                <label className="col-span-2">
                  <span className={FIELD_LABEL}>建档时间</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      className={FILTER_INPUT}
                      value={draft.createdFrom}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, createdFrom: event.target.value }))
                      }
                      aria-label="建档开始日期"
                    />
                    <span className="shrink-0 text-[11px] text-zinc-400">至</span>
                    <input
                      type="date"
                      className={FILTER_INPUT}
                      value={draft.createdTo}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, createdTo: event.target.value }))
                      }
                      aria-label="建档结束日期"
                    />
                  </div>
                </label>
                <label>
                  <span className={FIELD_LABEL}>客户来源</span>
                  <Select
                    className={SELECT_COMPACT}
                    value={draft.source}
                    onValueChange={(value) =>
                      setDraft((current) => ({ ...current, source: value }))
                    }
                    options={selectOptions("来源", dictOptions.source)}
                  />
                </label>
                <label>
                  <span className={FIELD_LABEL}>客户类型</span>
                  <Select
                    className={SELECT_COMPACT}
                    value={draft.customerType}
                    onValueChange={(value) =>
                      setDraft((current) => ({ ...current, customerType: value }))
                    }
                    options={selectOptions("类型", dictOptions.customerType)}
                  />
                </label>
                <label>
                  <span className={FIELD_LABEL}>核心产品</span>
                  <Select
                    className={SELECT_COMPACT}
                    value={draft.product}
                    onValueChange={(value) =>
                      setDraft((current) => ({ ...current, product: value }))
                    }
                    options={[
                      { value: "", label: "产品：全部" },
                      ...productOptions.map((name) => ({ value: name, label: name })),
                    ]}
                  />
                </label>
              </div>
            </div>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-black/[0.05] pt-2.5">
            <span className="text-[11px] text-zinc-400">
              {activeCount > 0 ? `已设置 ${activeCount} 项条件` : "未设置筛选条件"}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button type="button" className={GHOST_ACTION} onClick={reset}>
                重置
              </button>
              <button
                type="button"
                className={GHOST_ACTION}
                onClick={() => setMoreOpen((value) => !value)}
                aria-expanded={moreOpen}
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${moreOpen ? "rotate-180" : ""}`}
                />
                更多筛选
                {secondaryActiveCount > 0 ? (
                  <span className="rounded-full bg-black/[0.06] px-1.5 py-0.5 text-[10px] font-semibold text-zinc-600">
                    {secondaryActiveCount}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                className={GHOST_ACTION}
                onClick={() => setAdvancedOpen(true)}
                aria-haspopup="dialog"
              >
                <Filter className="h-3.5 w-3.5" />
                高级查询
                {appliedAdvancedCount > 0 ? (
                  <span className="rounded-full bg-apple-blue px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    {appliedAdvancedCount}
                  </span>
                ) : null}
              </button>
              <button
                type="button"
                className={GHOST_ACTION}
                onClick={() => setColumnsOpen(true)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                列显示设置
              </button>
              <button type="submit" className={PRIMARY_ACTION}>
                <Search className="h-3.5 w-3.5" />
                查询
              </button>
            </div>
          </div>
        </form>
      </section>

      {advancedOpen ? (
        <div className="fixed inset-0 z-[80]" role="dialog" aria-modal="true" aria-label="高级查询">
          <button
            type="button"
            aria-label="关闭"
            className="absolute inset-0 animate-[fade-in_0.18s_ease] bg-zinc-900/25 backdrop-blur-[2px]"
            onClick={() => setAdvancedOpen(false)}
          />
          <aside className="absolute inset-y-0 right-0 flex w-full max-w-xl animate-sheet-in flex-col bg-white shadow-[-24px_0_60px_-24px_rgba(0,0,0,0.35)] sm:rounded-l-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-black/[0.05] px-5 py-4">
              <div>
                <h2 className="text-[15px] font-semibold tracking-tight text-zinc-900">
                  高级查询
                  <span className="ml-1.5 text-[12px] font-normal text-zinc-400">
                    （{advanced.length} 条条件）
                  </span>
                </h2>
                <p className="mt-0.5 text-[11px] text-zinc-500">
                  条件按顺序组合，可用「并且 / 或者」连接；多条条件按先后顺序逐步收窄。
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setAdvancedOpen(false)}
                className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-apple-canvas hover:text-zinc-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">
              {advanced.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-black/10 bg-[#F5F5F7]/60 px-4 py-10 text-center">
                  <p className="text-[12px] text-zinc-500">还没有高级条件</p>
                  <p className="mt-1 text-[11px] text-zinc-400">
                    添加一条条件后，可与顶部基础检索一起生效。
                  </p>
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {advanced.map((condition, index) => {
                    const info = advancedField(condition.field);
                    const operators = operatorsFor(info.kind);
                    return (
                      <li
                        key={condition.id}
                        className="rounded-2xl border border-black/[0.05] bg-[#F5F5F7] p-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          {index === 0 ? (
                            <span className="w-[84px] shrink-0 text-center text-[11px] font-medium text-zinc-400">
                              条件
                            </span>
                          ) : (
                            <Select
                              className="w-[84px] shrink-0"
                              value={condition.logic}
                              onValueChange={(value) =>
                                updateCondition(condition.id, {
                                  logic: value === "or" ? "or" : "and",
                                })
                              }
                              options={[
                                { value: "and", label: "并且" },
                                { value: "or", label: "或者" },
                              ]}
                            />
                          )}
                          <Select
                            className="min-w-[128px] flex-1"
                            value={condition.field}
                            onValueChange={(value) =>
                              changeConditionField(condition.id, value as AdvancedFieldKey)
                            }
                            options={ADVANCED_FIELDS.map((item) => ({
                              value: item.key,
                              label: item.label,
                            }))}
                          />
                          <Select
                            className="w-[108px] shrink-0"
                            value={condition.operator}
                            onValueChange={(value) =>
                              updateCondition(condition.id, {
                                operator: value as AdvancedOperator,
                              })
                            }
                            options={operators.map((item) => ({
                              value: item.key,
                              label: item.label,
                            }))}
                          />
                          {operatorNeedsValue(condition.operator) ? (
                            <input
                              className={`${FILTER_INPUT} min-w-[140px] flex-1 bg-white`}
                              type={info.kind === "date" ? "date" : "text"}
                              value={condition.value}
                              maxLength={120}
                              placeholder="输入匹配值"
                              onChange={(event) =>
                                updateCondition(condition.id, { value: event.target.value })
                              }
                            />
                          ) : (
                            <span className="min-w-[140px] flex-1 text-[11px] text-zinc-400">
                              无需填写值
                            </span>
                          )}
                          <button
                            type="button"
                            aria-label="删除条件"
                            title="删除条件"
                            onClick={() =>
                              setAdvanced((current) =>
                                current.filter((item) => item.id !== condition.id),
                              )
                            }
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              <button
                type="button"
                onClick={addCondition}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-apple-canvas px-3 py-2 text-[12px] font-medium text-zinc-700 transition-colors hover:bg-[#eef0f4]"
              >
                <Plus className="h-3.5 w-3.5" />
                添加查询条件
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-black/[0.05] px-5 py-3.5">
              <button
                type="button"
                className="text-[12px] text-zinc-500 transition-colors hover:text-rose-600 disabled:opacity-40"
                onClick={() => setAdvanced([])}
                disabled={advanced.length === 0}
              >
                清除全部条件
              </button>
              <div className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => setAdvancedOpen(false)}
                >
                  取消
                </button>
                <button type="button" className={btnBlue} onClick={applyAdvanced}>
                  应用查询
                </button>
              </div>
            </div>
          </aside>
        </div>
      ) : null}

      <ColumnSettingsModal
        open={columnsOpen}
        columns={columns}
        definitions={ACCOUNT_COLUMN_DEFINITIONS}
        onClose={() => setColumnsOpen(false)}
        onConfirm={confirmColumns}
      />
    </>
  );
}
