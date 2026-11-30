"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  badge,
  btnBlue,
  btnGhost,
  cardDesc,
  cardHead,
  cardSurface,
  cardTitle,
  fieldLabel,
  headerRow,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { thresholdUnitLabel, type ReminderRuleConfig } from "@/lib/crm/reminder-rules";

import { resetReminderRule, saveReminderRule } from "./actions";

const SEVERITY_OPTIONS = [
  { value: "normal", label: "普通" },
  { value: "high", label: "重要" },
  { value: "critical", label: "红线" },
];

type Draft = { enabled: boolean; severity: string; threshold: string };

const panel = `flex flex-col ${cardSurface} p-4 sm:p-5`;

export function ReminderRulesClient({
  rules,
  canManage,
  departmentName,
}: {
  rules: ReminderRuleConfig[];
  canManage: boolean;
  departmentName: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [resetKey, setResetKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(
      rules.map((rule) => [
        rule.key,
        {
          enabled: rule.enabled,
          severity: rule.severity,
          threshold: String(rule.threshold),
        },
      ]),
    ),
  );

  function update(key: string, patch: Partial<Draft>) {
    setDrafts((current) => ({ ...current, [key]: { ...current[key], ...patch } }));
  }

  function save(rule: ReminderRuleConfig) {
    if (!rule.overridable) {
      toast("该规则阈值固定，不支持部门覆盖", "error");
      return;
    }
    const draft = drafts[rule.key];
    const threshold = Number(draft.threshold);
    if (!Number.isInteger(threshold) || threshold < rule.min || threshold > rule.max) {
      toast(`阈值需为 ${rule.min} 到 ${rule.max} 之间的整数`, "error");
      return;
    }
    startTransition(async () => {
      const result = await saveReminderRule({
        ruleKey: rule.key,
        enabled: draft.enabled,
        severity: draft.severity,
        threshold,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function confirmReset() {
    const key = resetKey;
    if (!key) {
      return;
    }
    startTransition(async () => {
      const result = await resetReminderRule(key);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setResetKey(null);
        router.refresh();
      }
    });
  }

  const resetRule = rules.find((rule) => rule.key === resetKey);

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>提醒规则</h1>
          <p className={pageSubtitle}>
            规则按当前部门（{departmentName}）生效。停用后不再生成新提醒，已生成未处理的提醒会由后台自动收口。
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span className={badge("muted")}>
            已启用 <span className="ml-1 tabular-nums">{rules.filter((rule) => rule.enabled).length}</span>
          </span>
          <span className={badge("blue")}>
            已自定义 <span className="ml-1 tabular-nums">{rules.filter((rule) => rule.configured).length}</span>
          </span>
          <Link href="/crm/reminders" className={btnGhost}>
            返回提醒中心
          </Link>
        </div>
      </div>

      <div className="mt-5 grid gap-3 lg:grid-cols-3">
        {rules.map((rule) => {
          const draft = drafts[rule.key];
          const unitLabel = thresholdUnitLabel(rule);
          const thresholdDisabled = !canManage || pending || !rule.overridable;
          return (
            <section key={rule.key} className={panel}>
              <div className={cardHead}>
                <h2 className={cardTitle}>{rule.label}</h2>
                <span className={badge(rule.configured ? "blue" : "muted")}>
                  {rule.configured ? "已自定义" : "默认"}
                </span>
              </div>
              <p className={cardDesc}>{rule.description}</p>

              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-xl bg-apple-canvas px-3.5 py-2.5">
                  <span className="text-[12.5px] text-zinc-700">启用提醒</span>
                  <Switch
                    checked={draft.enabled}
                    disabled={!canManage || pending}
                    label={`${rule.label}启用`}
                    onChange={(next) => update(rule.key, { enabled: next })}
                  />
                </div>

                <label className="block">
                  <span className={fieldLabel}>提醒级别</span>
                  <Select
                    className="mt-1"
                    field
                    value={draft.severity}
                    disabled={!canManage || pending}
                    options={SEVERITY_OPTIONS}
                    onValueChange={(next) => update(rule.key, { severity: next })}
                  />
                </label>

                <label className="block">
                  <span className={fieldLabel}>
                    {rule.thresholdLabel}（{unitLabel}）
                  </span>
                  <input
                    className={`${input} mt-1 tabular-nums`}
                    type="number"
                    min={rule.min}
                    max={rule.max}
                    step={1}
                    value={draft.threshold}
                    disabled={thresholdDisabled}
                    onChange={(event) => update(rule.key, { threshold: event.target.value })}
                  />
                  {rule.thresholdHint ? (
                    <span className="mt-1 block text-[11px] leading-relaxed text-zinc-400">
                      {rule.thresholdHint}
                    </span>
                  ) : null}
                  {!rule.overridable ? (
                    <span className="mt-1 block text-[11px] text-zinc-400">
                      该规则阈值固定，不支持部门覆盖。
                    </span>
                  ) : null}
                </label>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={btnBlue}
                  disabled={!canManage || pending || !rule.overridable}
                  onClick={() => save(rule)}
                >
                  {pending ? "保存中…" : "保存"}
                </button>
                {rule.configured ? (
                  <button
                    type="button"
                    className={btnGhost}
                    disabled={!canManage || pending}
                    onClick={() => setResetKey(rule.key)}
                  >
                    恢复默认
                  </button>
                ) : null}
              </div>

              {!canManage ? (
                <p className="mt-2 text-[11px] text-zinc-400">只有 L1 可以修改提醒规则。</p>
              ) : null}
            </section>
          );
        })}
      </div>

      <ConfirmDialog
        open={resetKey !== null}
        title="恢复默认规则"
        description={
          resetRule
            ? `将删除当前部门对「${resetRule.label}」的覆盖，之后按默认阈值与级别执行。`
            : ""
        }
        confirmLabel="恢复默认"
        pending={pending}
        onConfirm={confirmReset}
        onCancel={() => {
          if (!pending) setResetKey(null);
        }}
      />
    </section>
  );
}
