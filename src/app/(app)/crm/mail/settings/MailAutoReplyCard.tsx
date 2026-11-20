"use client";

import { useMemo, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { Clock, Search } from "lucide-react";

import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { btnBlue, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import type { MailAutoReplyConfig } from "@/lib/mail/types";

import { saveMailAutoReply } from "./mail-actions";

const panel =
  "flex flex-col rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const searchInput =
  "h-9 w-full rounded-xl border-0 bg-slate-100/80 pl-9 pr-3 text-[12px] text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";
const checkboxRow =
  "flex items-center gap-2 rounded-xl bg-slate-50/70 px-3 py-2 text-[12px] text-slate-700";

type ScheduleMode = MailAutoReplyConfig["scheduleMode"];

const SCHEDULE_LABEL: Record<ScheduleMode, string> = {
  off_hours: "工作时间外",
  always: "始终生效",
  date_range: "指定日期区间",
};

interface ReplyForm {
  enabled: boolean;
  scheduleMode: ScheduleMode;
  workStart: string;
  workEnd: string;
  rangeStart: string;
  rangeEnd: string;
  subject: string;
  body: string;
  includeSignature: boolean;
  cooldownHours: string;
}

const DEFAULT_FORM: ReplyForm = {
  enabled: false,
  scheduleMode: "off_hours",
  workStart: "09:00",
  workEnd: "18:00",
  rangeStart: "",
  rangeEnd: "",
  subject: "已收到您的邮件",
  body: "",
  includeSignature: true,
  cooldownHours: "24",
};

/** ISO → datetime-local 需要的本地时间字符串 */
function toLocalInput(iso: string | null): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/**
 * 自动回复：左侧按发件邮箱列出配置状态，右侧编辑当前邮箱的规则。
 * 开启后由后台任务在生效时间段内回复首次来信，命中黑名单/自身地址/自动回复来信会跳过。
 */
export function MailAutoReplyCard({
  accounts,
  replies,
  canManage,
}: {
  accounts: { id: string; email: string; displayName: string }[];
  replies: MailAutoReplyConfig[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [form, setForm] = useState<ReplyForm>(DEFAULT_FORM);

  const configByAccount = useMemo(() => {
    const map = new Map<string, MailAutoReplyConfig>();
    for (const item of replies) {
      map.set(item.accountId, item);
    }
    return map;
  }, [replies]);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return accounts;
    }
    return accounts.filter(
      (account) =>
        account.email.toLowerCase().includes(keyword) ||
        account.displayName.toLowerCase().includes(keyword),
    );
  }, [accounts, search]);

  const selected = accounts.find((account) => account.id === selectedId) ?? null;

  function selectAccount(accountId: string) {
    setSelectedId(accountId);
    const config = configByAccount.get(accountId);
    if (!config) {
      setForm(DEFAULT_FORM);
      return;
    }
    setForm({
      enabled: config.enabled,
      scheduleMode: config.scheduleMode,
      workStart: config.workStart || "09:00",
      workEnd: config.workEnd || "18:00",
      rangeStart: toLocalInput(config.rangeStart),
      rangeEnd: toLocalInput(config.rangeEnd),
      subject: config.subject || "已收到您的邮件",
      body: config.body,
      includeSignature: config.includeSignature,
      cooldownHours: String(config.cooldownHours),
    });
  }

  function update(patch: Partial<ReplyForm>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function save() {
    if (!selected) {
      return;
    }
    startTransition(async () => {
      const result = await saveMailAutoReply({
        accountId: selected.id,
        enabled: form.enabled,
        scheduleMode: form.scheduleMode,
        workStart: form.workStart,
        workEnd: form.workEnd,
        rangeStart: form.rangeStart ? new Date(form.rangeStart).toISOString() : undefined,
        rangeEnd: form.rangeEnd ? new Date(form.rangeEnd).toISOString() : undefined,
        subject: form.subject,
        body: form.body,
        includeSignature: form.includeSignature,
        cooldownHours: form.cooldownHours,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  const canSave =
    Boolean(selected) && !pending && !(form.enabled && !form.body.trim());

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-stretch">
      {/* 左：发件邮箱与配置状态 */}
      <div className={`${panel} lg:col-span-7`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">自动回复邮箱</h2>
          <span className="shrink-0 text-[10px] tabular-nums text-slate-400">
            {accounts.length} 个邮箱
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
          每个发件邮箱单独配置；关闭状态下不会自动回复任何来信。
        </p>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            className={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索邮箱或显示名称"
            aria-label="搜索发件邮箱"
            maxLength={60}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-slate-50/70 px-4 py-8 text-center text-[12px] leading-relaxed text-slate-500">
            {accounts.length === 0 ? "还没有绑定邮箱，请先在「邮箱账号」里绑定。" : "没有匹配的邮箱。"}
          </p>
        ) : (
          <ul className="mt-2 max-h-[420px] overflow-y-auto pr-1">
            {filtered.map((account) => {
              const config = configByAccount.get(account.id);
              const enabled = Boolean(config?.enabled);
              return (
                <li key={account.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => selectAccount(account.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        selectAccount(account.id);
                      }
                    }}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2.5 transition-colors hover:bg-slate-50 ${
                      selectedId === account.id ? "bg-slate-50" : ""
                    }`}
                  >
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${
                        enabled ? "bg-emerald-50 text-emerald-600" : "bg-slate-100 text-slate-500"
                      }`}
                    >
                      <Clock className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <p className="truncate text-[12px] font-medium text-slate-800">
                          {account.email}
                        </p>
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                            enabled ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {enabled ? "已开启" : "未开启"}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[10px] text-slate-400">
                        {config
                          ? `${SCHEDULE_LABEL[config.scheduleMode]}${
                              config.scheduleMode === "off_hours"
                                ? ` · ${config.workStart}-${config.workEnd}`
                                : ""
                            }`
                          : "尚未配置"}
                      </p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* 右：编辑当前邮箱的规则 */}
      <div className={`${panel} lg:col-span-5`}>
        {selected ? (
          <>
            <h2 className="truncate text-[13px] font-semibold tracking-tight text-slate-900">
              自动回复 · {selected.email}
            </h2>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              只回复首次来信；同一发件人在冷却窗口内只回复一次，黑名单与自身地址不会回复。
            </p>

            {canManage ? (
              <>
                <div className="mt-3 grid gap-3">
                  <label className={checkboxRow}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-apple-blue"
                      checked={form.enabled}
                      onChange={(event) => update({ enabled: event.target.checked })}
                    />
                    <span className="font-medium text-slate-700">启用自动回复</span>
                  </label>

                  <label>
                    <span className={fieldLabel}>生效时间段</span>
                    <Select
                      className="w-full"
                      value={form.scheduleMode}
                      onValueChange={(value) => update({ scheduleMode: value as ScheduleMode })}
                      options={[
                        { value: "off_hours", label: "工作时间外（非工作时间自动回复）" },
                        { value: "always", label: "始终生效（含工作时间）" },
                        { value: "date_range", label: "指定日期区间（如休假期间）" },
                      ]}
                    />
                  </label>

                  {form.scheduleMode === "off_hours" ? (
                    <div className="grid grid-cols-2 gap-3">
                      <label>
                        <span className={fieldLabel}>工作时间开始</span>
                        <input
                          className={`${input} tabular-nums`}
                          type="time"
                          value={form.workStart}
                          onChange={(event) => update({ workStart: event.target.value })}
                        />
                      </label>
                      <label>
                        <span className={fieldLabel}>工作时间结束</span>
                        <input
                          className={`${input} tabular-nums`}
                          type="time"
                          value={form.workEnd}
                          onChange={(event) => update({ workEnd: event.target.value })}
                        />
                      </label>
                    </div>
                  ) : null}

                  {form.scheduleMode === "date_range" ? (
                    <div className="grid grid-cols-2 gap-3">
                      <label>
                        <span className={fieldLabel}>开始时间</span>
                        <input
                          className={`${input} tabular-nums`}
                          type="datetime-local"
                          value={form.rangeStart}
                          onChange={(event) => update({ rangeStart: event.target.value })}
                        />
                      </label>
                      <label>
                        <span className={fieldLabel}>结束时间</span>
                        <input
                          className={`${input} tabular-nums`}
                          type="datetime-local"
                          value={form.rangeEnd}
                          onChange={(event) => update({ rangeEnd: event.target.value })}
                        />
                      </label>
                    </div>
                  ) : null}

                  <label>
                    <span className={fieldLabel}>回复主题</span>
                    <input
                      className={input}
                      value={form.subject}
                      maxLength={500}
                      onChange={(event) => update({ subject: event.target.value })}
                      placeholder="已收到您的邮件"
                    />
                  </label>

                  <label>
                    <span className={fieldLabel}>回复正文 *</span>
                    <textarea
                      className={`${input} min-h-[160px] resize-y`}
                      value={form.body}
                      onChange={(event) => update({ body: event.target.value })}
                      placeholder="例如：您好，我们已收到您的邮件，工作时间会尽快回复。"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-3">
                    <label className={checkboxRow}>
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-apple-blue"
                        checked={form.includeSignature}
                        onChange={(event) => update({ includeSignature: event.target.checked })}
                      />
                      <span className="font-medium text-slate-700">附带默认签名</span>
                    </label>
                    <label>
                      <span className={fieldLabel}>冷却（小时）</span>
                      <input
                        className={`${input} tabular-nums`}
                        value={form.cooldownHours}
                        inputMode="numeric"
                        onChange={(event) => update({ cooldownHours: event.target.value })}
                        placeholder="24"
                      />
                    </label>
                  </div>

                  <p className={`${meta} leading-relaxed`}>
                    自动回复会带 Auto-Submitted 头，对方的自动回复程序不会再次回信；只处理最近两天的来信。
                  </p>
                </div>

                <div className="mt-3 flex justify-end">
                  <button type="button" className={btnBlue} onClick={save} disabled={!canSave}>
                    {pending ? "保存中…" : "保存配置"}
                  </button>
                </div>
              </>
            ) : (
              <p className="mt-3 rounded-xl bg-slate-50 px-3 py-6 text-center text-[12px] leading-relaxed text-slate-500">
                只有具备该邮箱管理权限的成员可以配置自动回复。
              </p>
            )}
          </>
        ) : (
          <>
            <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">自动回复设置</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              从左侧选择一个发件邮箱开始配置。
            </p>
            <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-slate-50/70 px-4 py-8 text-center text-[12px] leading-relaxed text-slate-500">
              默认全部关闭；开启后只在设定时间段内回复首次来信。
            </p>
          </>
        )}
      </div>
    </div>
  );
}
