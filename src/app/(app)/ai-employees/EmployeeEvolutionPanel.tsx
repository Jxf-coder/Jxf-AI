"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Field } from "@/components/knowledge/Field";
import { actions, badge, btnBlue, btnGhost, input, linkBtn, meta } from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { Select } from "@/components/ui/select";
import type {
  EmployeeAssetKind,
  EmployeeAssetStatus,
  EmployeeAssetView,
} from "@/lib/employee-assets";
import type { EmployeeReportView } from "@/lib/employee-reports";

import {
  archiveEmployeeAssetAction,
  createEmployeeAssetAction,
  generateEmployeeReportAction,
  promoteEmployeeAssetAction,
  submitEmployeeReportAction,
} from "./evolution-actions";

const KIND_LABEL: Record<EmployeeAssetKind, string> = {
  profile: "画像",
  reflection: "反思",
  experience: "经验",
};

const STATUS_LABEL: Record<EmployeeAssetStatus, string> = {
  draft: "草稿",
  pending: "待转正",
  active: "已生效",
  archived: "已归档",
};

function statusTone(status: EmployeeAssetStatus): "ok" | "warn" | "muted" {
  if (status === "active") {
    return "ok";
  }
  if (status === "pending" || status === "draft") {
    return "warn";
  }
  return "muted";
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** 员工详情里的资产与汇报：只读展示 + 人工转正/提交 */
export function EmployeeEvolutionPanel({
  employeeId,
  assets,
  reports,
  canPromote,
}: {
  employeeId: string;
  assets: EmployeeAssetView[];
  reports: EmployeeReportView[];
  canPromote: boolean;
}) {
  const router = useRouter();
  const [tab, setTab] = useState<"assets" | "reports">("assets");
  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState<EmployeeAssetKind>("reflection");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function execute(key: string, action: () => Promise<{ ok: boolean; message: string }>) {
    setBusy(key);
    setMessage(null);
    try {
      const result = await action();
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
      return result.ok;
    } finally {
      setBusy(null);
    }
  }

  async function submitAsset() {
    const ok = await execute("create", () =>
      createEmployeeAssetAction({
        employeeId,
        kind,
        title: title.trim(),
        body: body.trim(),
        evidence: [],
      }),
    );
    if (ok) {
      setCreating(false);
      setTitle("");
      setBody("");
    }
  }

  async function generateReport() {
    if (!periodStart || !periodEnd) {
      setMessage({ tone: "error", text: "请选择汇报起止日期" });
      return;
    }
    await execute("report", () =>
      generateEmployeeReportAction({ employeeId, periodStart, periodEnd }),
    );
  }

  function openReportForm() {
    const end = new Date();
    const start = new Date(end.getTime() - 6 * 86_400_000);
    setPeriodStart(isoDate(start));
    setPeriodEnd(isoDate(end));
    setTab("reports");
  }

  return (
    <div className="mt-4 rounded-xl border border-hairline bg-apple-canvas p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-semibold text-zinc-700">员工资产与汇报</span>
          <button
            type="button"
            className={`${tab === "assets" ? btnBlue : btnGhost} !px-2.5 !py-1 text-[11px]`}
            onClick={() => setTab("assets")}
          >
            资产（{assets.length}）
          </button>
          <button
            type="button"
            className={`${tab === "reports" ? btnBlue : btnGhost} !px-2.5 !py-1 text-[11px]`}
            onClick={() => setTab("reports")}
          >
            汇报（{reports.length}）
          </button>
        </div>
        {tab === "assets" ? (
          <button
            type="button"
            className={`${linkBtn} text-[11px]`}
            onClick={() => setCreating((value) => !value)}
          >
            {creating ? "收起" : "新增资产"}
          </button>
        ) : (
          <button type="button" className={`${linkBtn} text-[11px]`} onClick={openReportForm}>
            生成汇报
          </button>
        )}
      </div>

      {message ? (
        <div className="mt-2">
          <Alert variant="inline" tone={message.tone}>
            {message.text}
          </Alert>
        </div>
      ) : null}

      {tab === "assets" ? (
        <>
          {creating ? (
            <div className="mt-3 grid gap-2 rounded-lg bg-white p-3 ring-1 ring-black/5">
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="资产类型">
                  <Select
                    className="w-full"
                    value={kind}
                    aria-label="资产类型"
                    onValueChange={(value) => setKind(value as EmployeeAssetKind)}
                    options={[
                      { value: "reflection", label: "反思" },
                      { value: "profile", label: "画像" },
                      { value: "experience", label: "经验" },
                    ]}
                  />
                </Field>
                <Field label="标题">
                  <input
                    className={input}
                    value={title}
                    maxLength={120}
                    placeholder="例如：询盘报价漏项"
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </Field>
              </div>
              <Field label="正文">
                <textarea
                  className={`${input} min-h-[90px] resize-y`}
                  value={body}
                  maxLength={8000}
                  placeholder="反思固定写清：现象 / 根因 / 触发条件 / 下次规避 / 证据"
                  onChange={(event) => setBody(event.target.value)}
                />
              </Field>
              <div className={actions}>
                <button
                  type="button"
                  className={btnGhost}
                  disabled={busy !== null}
                  onClick={() => setCreating(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className={btnBlue}
                  disabled={busy !== null || !title.trim()}
                  onClick={() => void submitAsset()}
                >
                  {busy === "create" ? "保存中…" : "保存草稿"}
                </button>
              </div>
            </div>
          ) : null}

          {assets.length === 0 ? (
            <p className={`${meta} mt-2`}>还没有员工资产。先沉淀反思或画像，再人工转正。</p>
          ) : (
            <ul className="mt-2 grid list-none gap-2 p-0">
              {assets.map((asset) => (
                <li key={asset.id} className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-black/5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={badge()}>{KIND_LABEL[asset.kind]}</span>
                    <span className="text-[12px] font-medium text-zinc-900">{asset.title}</span>
                    <span className={badge(statusTone(asset.status))}>
                      {STATUS_LABEL[asset.status]}
                    </span>
                    <span className={meta}>{asset.createdAt.slice(0, 10)}</span>
                  </div>
                  {asset.body ? (
                    <p className="mt-1 whitespace-pre-wrap break-words text-[12px] text-zinc-600">
                      {asset.body}
                    </p>
                  ) : null}
                  {asset.status !== "archived" ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {asset.sourceType === "knowledge_card" && asset.sourceId ? (
                        <Link
                          className={`${linkBtn} text-[11px]`}
                          href={`/knowledge?tab=cards&card=${asset.sourceId}`}
                        >
                          查看知识卡原文
                        </Link>
                      ) : null}
                      {canPromote && (asset.status === "draft" || asset.status === "pending") ? (
                        <button
                          type="button"
                          className={`${btnGhost} !px-2.5 !py-1 text-[11px]`}
                          disabled={busy !== null}
                          onClick={() =>
                            void execute(asset.id, () => promoteEmployeeAssetAction(asset.id))
                          }
                        >
                          转正
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={`${linkBtn} text-[11px] text-zinc-500`}
                        disabled={busy !== null}
                        onClick={() =>
                          void execute(asset.id, () => archiveEmployeeAssetAction(asset.id))
                        }
                      >
                        归档
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className={`${meta} mt-2`}>
            资产首版不注入系统提示、不进检索；转正后仅作为员工档案展示。
          </p>
        </>
      ) : (
        <>
          <div className="mt-3 grid gap-2 rounded-lg bg-white p-3 ring-1 ring-black/5 sm:grid-cols-2">
            <Field label="起始日期">
              <input
                type="date"
                className={input}
                value={periodStart}
                onChange={(event) => setPeriodStart(event.target.value)}
              />
            </Field>
            <Field label="结束日期">
              <input
                type="date"
                className={input}
                value={periodEnd}
                onChange={(event) => setPeriodEnd(event.target.value)}
              />
            </Field>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="button"
                className={btnBlue}
                disabled={busy !== null}
                onClick={() => void generateReport()}
              >
                {busy === "report" ? "生成中…" : "生成草稿"}
              </button>
            </div>
          </div>

          {reports.length === 0 ? (
            <p className={`${meta} mt-2`}>还没有汇报。选择时间窗生成草稿，确认后提交。</p>
          ) : (
            <ul className="mt-2 grid list-none gap-2 p-0">
              {reports.map((report) => (
                <li key={report.id} className="rounded-lg bg-white px-3 py-2.5 ring-1 ring-black/5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-medium text-zinc-900">
                      {report.periodStart} 至 {report.periodEnd}
                    </span>
                    <span className={badge(report.status === "submitted" ? "ok" : "warn")}>
                      {report.status === "submitted" ? "已提交" : "草稿"}
                    </span>
                    <span className={meta}>
                      派发 {report.stats.total} · 完成 {report.stats.done} · 退回{" "}
                      {report.stats.returned} · 失败 {report.stats.failed}
                    </span>
                  </div>
                  <p className={`${meta} mt-1`}>
                    {report.stats.knowledge.regression
                      ? `知识回归 ${report.stats.knowledge.regression.passed}/${report.stats.knowledge.regression.total} 通过（保留率 ${(report.stats.knowledge.regression.retained * 100).toFixed(1)}%）`
                      : "本周期未跑知识回归"}
                    {" · "}新增缺口 {report.stats.knowledge.gapsCreated} 条（未补{" "}
                    {report.stats.knowledge.gapsOpen} 条）
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-[12px] text-zinc-600">
                    {report.summary}
                  </p>
                  {report.status === "draft" ? (
                    <div className="mt-2">
                      <button
                        type="button"
                        className={`${btnGhost} !px-2.5 !py-1 text-[11px]`}
                        disabled={busy !== null}
                        onClick={() =>
                          void execute(report.id, () => submitEmployeeReportAction(report.id))
                        }
                      >
                        提交汇报
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
