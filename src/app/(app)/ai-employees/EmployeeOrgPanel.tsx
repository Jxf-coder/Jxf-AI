"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { toast } from "@/components/ui/toast";
import { Select } from "@/components/ui/select";
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  fieldLabel,
  input,
  linkBtn,
  meta,
} from "@/components/knowledge/tokens";
import type { AiEmployeeView } from "@/lib/ai-employees";
import type { AiEmployeeOrganization, HandoffPolicy } from "@/lib/team/org";

import { updateOrganizationAction } from "./actions";

const DAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

const HANDOFF_LABEL: Record<HandoffPolicy, string> = {
  always: "每次交接都需要审批",
  risk_based: "仅高风险交接需要审批（首版保守按每次）",
  never: "直接交接，不审批",
};

function formatDuty(org: AiEmployeeOrganization): string {
  const days =
    org.dutyWindow.days.length === 0
      ? "未设置"
      : org.dutyWindow.days.map((day) => `周${DAY_LABELS[day]}`).join("、");
  const time =
    org.dutyWindow.start && org.dutyWindow.end
      ? `${org.dutyWindow.start}–${org.dutyWindow.end}`
      : "未设置时段";
  return `${days} · ${time}`;
}

/** 员工详情里的「组织与岗位」：只读展示；L1 可编辑部门 / 上级 / 值班 / 交接策略 */
export function EmployeeOrgPanel({
  organization,
  employees,
  departmentOptions,
  canManage,
}: {
  organization: AiEmployeeOrganization;
  employees: AiEmployeeView[];
  departmentOptions: Array<{ id: string; name: string }>;
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [departmentId, setDepartmentId] = useState(organization.departmentId ?? "");
  const [managerId, setManagerId] = useState(organization.managerEmployeeId ?? "");
  const [days, setDays] = useState<number[]>(organization.dutyWindow.days);
  const [start, setStart] = useState(organization.dutyWindow.start ?? "");
  const [end, setEnd] = useState(organization.dutyWindow.end ?? "");
  const [handoff, setHandoff] = useState<HandoffPolicy>(organization.reviewPolicy.handoff);
  const [minChars, setMinChars] = useState(String(organization.reviewPolicy.minChars));

  const managerOptions = employees.filter((item) => item.id !== organization.employeeId);

  function reset() {
    setDepartmentId(organization.departmentId ?? "");
    setManagerId(organization.managerEmployeeId ?? "");
    setDays(organization.dutyWindow.days);
    setStart(organization.dutyWindow.start ?? "");
    setEnd(organization.dutyWindow.end ?? "");
    setHandoff(organization.reviewPolicy.handoff);
    setMinChars(String(organization.reviewPolicy.minChars));
  }

  function save() {
    startTransition(async () => {
      const result = await updateOrganizationAction(organization.employeeId, {
        departmentId: departmentId || null,
        managerEmployeeId: managerId || null,
        dutyWindow: { days, start: start || null, end: end || null },
        reviewPolicy: { handoff, minChars: Number(minChars) },
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setEditing(false);
        router.refresh();
      }
    });
  }

  return (
    <section className="mb-3 rounded-2xl bg-apple-canvas px-3 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[12px] font-semibold text-zinc-700">组织与岗位</h3>
        {canManage ? (
          <button
            type="button"
            className={`${linkBtn} text-[11px]`}
            onClick={() => {
              if (editing) {
                reset();
              }
              setEditing((value) => !value);
            }}
          >
            {editing ? "收起" : "编辑组织"}
          </button>
        ) : null}
      </div>
      <p className={`${meta} mt-1 mb-3`}>
        组织关系只用于展示、统计与交接合法性判定，不改变 AI 员工的数据权限；运行时仍继承派发者上下文。
      </p>

      {!editing ? (
        <dl className="grid gap-2 text-[12px] sm:grid-cols-2">
          <div>
            <dt className={meta}>所属部门</dt>
            <dd className="text-zinc-800">
              {departmentOptions.find((item) => item.id === organization.departmentId)?.name ??
                "未归属"}
            </dd>
          </div>
          <div>
            <dt className={meta}>直属上级</dt>
            <dd className="text-zinc-800">
              {employees.find((item) => item.id === organization.managerEmployeeId)?.name ??
                "无"}
            </dd>
          </div>
          <div>
            <dt className={meta}>值班窗口</dt>
            <dd className="text-zinc-800">{formatDuty(organization)}</dd>
          </div>
          <div>
            <dt className={meta}>交接策略</dt>
            <dd className="flex flex-wrap items-center gap-2 text-zinc-800">
              <span className={badge(organization.reviewPolicy.handoff === "never" ? "muted" : "warn")}>
                {HANDOFF_LABEL[organization.reviewPolicy.handoff]}
              </span>
              <span className={meta}>交付 ≥ {organization.reviewPolicy.minChars} 字</span>
            </dd>
          </div>
        </dl>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className={fieldLabel}>所属部门</span>
            <Select
              value={departmentId}
              onValueChange={setDepartmentId}
              aria-label="所属部门"
              options={[
                { value: "", label: "未归属" },
                ...departmentOptions.map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>直属上级</span>
            <Select
              value={managerId}
              onValueChange={setManagerId}
              aria-label="直属上级"
              options={[
                { value: "", label: "无" },
                ...managerOptions.map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
          </label>

          <div className="sm:col-span-2">
            <span className={fieldLabel}>值班窗口（仅展示，不自动排班）</span>
            <div className="flex flex-wrap gap-1.5">
              {DAY_LABELS.map((label, day) => {
                const active = days.includes(day);
                return (
                  <button
                    key={label}
                    type="button"
                    className={active ? badge("blue") : badge()}
                    aria-pressed={active}
                    onClick={() =>
                      setDays((current) =>
                        current.includes(day)
                          ? current.filter((item) => item !== day)
                          : [...current, day].sort((left, right) => left - right),
                      )
                    }
                  >
                    周{label}
                  </button>
                );
              })}
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="block">
                <span className={fieldLabel}>开始</span>
                <input
                  className={input}
                  type="time"
                  value={start}
                  onChange={(event) => setStart(event.target.value)}
                />
              </label>
              <label className="block">
                <span className={fieldLabel}>结束</span>
                <input
                  className={input}
                  type="time"
                  value={end}
                  onChange={(event) => setEnd(event.target.value)}
                />
              </label>
            </div>
          </div>

          <label className="block">
            <span className={fieldLabel}>交接审批策略</span>
            <Select
              value={handoff}
              onValueChange={(value) => setHandoff(value as HandoffPolicy)}
              aria-label="交接审批策略"
              options={[
                { value: "always", label: "每次交接都审批" },
                { value: "risk_based", label: "仅高风险交接审批" },
                { value: "never", label: "直接交接" },
              ]}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>交接最小交付字数</span>
            <input
              className={input}
              type="number"
              min={0}
              max={2000}
              value={minChars}
              onChange={(event) => setMinChars(event.target.value)}
            />
          </label>

          <div className={`${actions} sm:col-span-2`}>
            <button type="button" className={btnBlue} disabled={pending} onClick={save}>
              {pending ? "保存中…" : "保存组织关系"}
            </button>
            <button
              type="button"
              className={btnGhost}
              disabled={pending}
              onClick={() => {
                reset();
                setEditing(false);
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
