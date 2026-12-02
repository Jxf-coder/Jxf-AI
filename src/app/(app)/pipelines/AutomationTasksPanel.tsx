"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Field } from "@/components/knowledge/Field";
import { SectionCard } from "@/components/knowledge/SectionCard";
import {
  actions,
  badge,
  btnBlue,
  btnGhost,
  formGrid,
  input,
  linkBtn,
  meta,
} from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import type { AutomationTaskView } from "@/lib/automation";

import {
  createAutomationTaskAction,
  deleteAutomationTaskAction,
  toggleAutomationTaskAction,
  updateAutomationTaskAction,
} from "./actions";

interface EmployeeOption {
  id: string;
  name: string;
}

interface TaskFormState {
  name: string;
  employeeId: string;
  prompt: string;
  interval: string;
}

const EMPTY_FORM: TaskFormState = { name: "", employeeId: "", prompt: "", interval: "1440" };

function formatTime(value: string | null): string {
  return value ? `${value.slice(0, 19).replace("T", " ")} UTC` : "尚未运行";
}

/** 定时任务：到点把提示词交给指定员工执行一轮；启停与编辑复用产线管理权限 */
export function AutomationTasksPanel({
  tasks,
  employees,
  canManage,
}: {
  tasks: AutomationTaskView[];
  employees: EmployeeOption[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [formTarget, setFormTarget] = useState<AutomationTaskView | "new" | null>(null);
  const [form, setForm] = useState<TaskFormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<AutomationTaskView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  function openCreate() {
    setForm({ ...EMPTY_FORM, employeeId: employees[0]?.id ?? "" });
    setMessage(null);
    setFormTarget("new");
  }

  function openEdit(task: AutomationTaskView) {
    setForm({
      name: task.name,
      employeeId: task.employeeId,
      prompt: task.prompt,
      interval: String(task.scheduleIntervalMinutes),
    });
    setMessage(null);
    setFormTarget(task);
  }

  async function submit() {
    const inputValue = {
      name: form.name.trim(),
      employeeId: form.employeeId,
      prompt: form.prompt.trim(),
      scheduleIntervalMinutes: Number.parseInt(form.interval, 10),
    };
    setBusy("form");
    setMessage(null);
    try {
      const result =
        formTarget === "new"
          ? await createAutomationTaskAction(inputValue)
          : formTarget
            ? await updateAutomationTaskAction(formTarget.id, inputValue)
            : { ok: false, message: "未选择任务" };
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        setFormTarget(null);
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function toggle(task: AutomationTaskView) {
    setBusy(task.id);
    setMessage(null);
    try {
      const result = await toggleAutomationTaskAction(task.id, !task.enabled);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  async function remove(task: AutomationTaskView) {
    setBusy(task.id);
    setMessage(null);
    try {
      const result = await deleteAutomationTaskAction(task.id);
      setMessage({ tone: result.ok ? "info" : "error", text: result.message });
      setDeleteTarget(null);
      if (result.ok) {
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {message ? (
        <Alert variant="inline" tone={message.tone}>
          {message.text}
        </Alert>
      ) : null}

      <SectionCard
        title="定时任务"
        desc="到点把一段提示词交给指定 AI 员工执行一轮；不是员工主动巡检。间隔 5–10080 分钟，失败不重试整轮。"
        right={
          canManage ? (
            <button
              type="button"
              className={`${linkBtn} shrink-0 text-[11px]`}
              onClick={openCreate}
            >
              新建任务
            </button>
          ) : (
            <span className={meta}>只读（缺少管理产线权限）</span>
          )
        }
      >
        {tasks.length === 0 ? (
          <div className="rounded-2xl bg-apple-canvas px-4 py-8 text-center text-[13px] text-zinc-500">
            还没有定时任务。新建一个，把固定提示词交给员工按间隔执行。
          </div>
        ) : (
          <ul className="grid list-none gap-2 p-0">
            {tasks.map((task) => (
              <li
                key={task.id}
                className="rounded-xl border border-hairline bg-white px-3 py-2.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-zinc-900">{task.name}</span>
                      <span className={badge(task.enabled ? "ok" : "muted")}>
                        {task.enabled ? "启用中" : "已停用"}
                      </span>
                      <span className={badge("blue")}>每 {task.scheduleIntervalMinutes} 分钟</span>
                      <span className={badge()}>{task.employeeName}</span>
                    </div>
                    <p className={`${meta} mt-1 line-clamp-2`}>{task.prompt}</p>
                    <p className={`${meta} mt-1`}>最近运行：{formatTime(task.lastRunAt)}</p>
                  </div>
                  {canManage ? (
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                        disabled={busy === task.id}
                        onClick={() => openEdit(task)}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className={`${btnGhost} !px-3 !py-1 text-[12px]`}
                        disabled={busy === task.id}
                        onClick={() => void toggle(task)}
                      >
                        {task.enabled ? "停用" : "启用"}
                      </button>
                      <button
                        type="button"
                        className={`${linkBtn} text-[11px] text-red-600`}
                        disabled={busy === task.id}
                        onClick={() => setDeleteTarget(task)}
                      >
                        删除
                      </button>
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <Modal
        open={formTarget !== null}
        title={formTarget === "new" ? "新建定时任务" : "编辑定时任务"}
        description="到点派发；可用同一提示词反复执行"
        pending={busy === "form"}
        onClose={() => {
          if (busy === null) {
            setFormTarget(null);
          }
        }}
        footer={
          <div className={actions}>
            <button
              type="button"
              className={btnGhost}
              disabled={busy === "form"}
              onClick={() => setFormTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              className={btnBlue}
              disabled={busy === "form" || !form.name.trim() || !form.employeeId || !form.prompt.trim()}
              onClick={() => void submit()}
            >
              {busy === "form" ? "保存中…" : "保存"}
            </button>
          </div>
        }
      >
        <div className={formGrid}>
          <Field label="任务名称">
            <input
              className={input}
              value={form.name}
              maxLength={60}
              placeholder="例如：每日询盘汇总"
              onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
            />
          </Field>
          <Field label="执行员工">
            <Select
              className="w-full"
              value={form.employeeId}
              aria-label="执行员工"
              onValueChange={(value) => setForm((current) => ({ ...current, employeeId: value }))}
              options={[
                { value: "", label: "请选择 AI 员工" },
                ...employees.map((employee) => ({ value: employee.id, label: employee.name })),
              ]}
            />
          </Field>
          <Field label="执行间隔（分钟）">
            <input
              type="number"
              min={5}
              max={10080}
              className={input}
              value={form.interval}
              onChange={(event) =>
                setForm((current) => ({ ...current, interval: event.target.value }))
              }
            />
          </Field>
        </div>
        <Field label="提示词">
          <textarea
            className={`${input} mt-2 min-h-[120px] resize-y`}
            value={form.prompt}
            maxLength={8000}
            placeholder="到点后交给员工的工作说明与交付要求"
            onChange={(event) => setForm((current) => ({ ...current, prompt: event.target.value }))}
          />
        </Field>
        <p className={`${meta} mt-2`}>
          每次触发都会生成一个新的工作项，交回 AI 员工页验收。
        </p>
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除定时任务"
        description={
          deleteTarget
            ? `删除后「${deleteTarget.name}」不再触发；已生成的工作项与交付物保留。`
            : ""
        }
        confirmLabel="删除"
        danger
        pending={busy !== null && busy === deleteTarget?.id}
        onConfirm={() => {
          if (deleteTarget) {
            void remove(deleteTarget);
          }
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </>
  );
}
