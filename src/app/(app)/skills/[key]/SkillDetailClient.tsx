"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { Field } from "@/components/knowledge/Field";
import { SectionCard } from "@/components/knowledge/SectionCard";
import { actions, badge, btnGhost, input, meta } from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TABLE_PRESET_CLASS } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import type { SkillBindingView, SkillRunView, SkillView } from "@/lib/skills";
import type { SkillContract } from "@/lib/skills/contract";
import type { JsonSchema } from "@/lib/skills/schema";
import type { SkillVersionDetailView, SkillVersionView } from "@/lib/skills/versions";

import {
  exportSkillPackageAction,
  getSkillVersionAction,
  publishSkillAction,
  rollbackSkillAction,
  runSkillAction,
  saveSkillDraftAction,
} from "../actions";
import { SKILL_CATEGORY_OPTIONS, skillCategoryLabel } from "../categories";

type DetailTab = "contract" | "versions" | "bindings" | "run";

interface SkillDetailClientProps {
  skill: SkillView;
  promptBody: string;
  contract: SkillContract;
  versions: SkillVersionView[];
  runs: SkillRunView[];
  bindings: SkillBindingView | null;
  canEdit: boolean;
  canPublish: boolean;
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString("zh-CN", {
    hour12: false,
    timeZone: "Asia/Shanghai",
  });
}

const VERSION_STATUS: Record<SkillVersionView["status"], { label: string; tone: "ok" | "warn" | "muted" }> = {
  published: { label: "已发布", tone: "ok" },
  draft: { label: "草稿", tone: "warn" },
  archived: { label: "历史", tone: "muted" },
};

export function SkillDetailClient({
  skill,
  promptBody,
  contract,
  versions,
  runs,
  bindings,
  canEdit,
  canPublish,
}: SkillDetailClientProps) {
  const [tab, setTab] = useState<DetailTab>("contract");
  const hasDraft = versions.some((version) => version.status === "draft");

  const items = [
    { key: "contract" as const, label: "契约" },
    { key: "versions" as const, label: "版本历史", hint: hasDraft ? "有草稿" : undefined },
    { key: "bindings" as const, label: "绑定" },
    { key: "run" as const, label: "试跑" },
  ];

  return (
    <div className="mt-5">
      <Tabs items={items} value={tab} onValueChange={setTab} ariaLabel="技能详情" />
      <div className="mt-4">
        {tab === "contract" ? (
          <ContractTab
            skill={skill}
            promptBody={promptBody}
            contract={contract}
            canEdit={canEdit}
          />
        ) : tab === "versions" ? (
          <VersionTab
            skill={skill}
            versions={versions}
            canPublish={canPublish}
          />
        ) : tab === "bindings" ? (
          <BindingTab skill={skill} bindings={bindings} />
        ) : (
          <RunTab skill={skill} contract={contract} runs={runs} />
        )}
      </div>
    </div>
  );
}

/* ------------------------------ 契约 ------------------------------ */

function ContractTab({
  skill,
  promptBody: initialPromptBody,
  contract,
  canEdit,
}: {
  skill: SkillView;
  promptBody: string;
  contract: SkillContract;
  canEdit: boolean;
}) {
  const router = useRouter();
  const editable = canEdit && skill.origin === "tenant";
  const [form, setForm] = useState({
    name: skill.name,
    icon: skill.icon,
    category: skill.category,
    summary: skill.summary,
    hint: skill.hint,
    promptBody: initialPromptBody,
  });
  const [baseUpdatedAt, setBaseUpdatedAt] = useState(skill.updatedAt);
  const [busy, setBusy] = useState<string | null>(null);

  // 发布 / 回滚后 version 变化，用新快照覆盖表单；只保存草稿不重置
  useEffect(() => {
    setForm({
      name: skill.name,
      icon: skill.icon,
      category: skill.category,
      summary: skill.summary,
      hint: skill.hint,
      promptBody: initialPromptBody,
    });
    setBaseUpdatedAt(skill.updatedAt);
  }, [
    skill.version,
    skill.name,
    skill.icon,
    skill.category,
    skill.summary,
    skill.hint,
    initialPromptBody,
    skill.updatedAt,
  ]);

  async function saveDraft() {
    setBusy("save");
    try {
      const result = await saveSkillDraftAction(skill.key, {
        ...form,
        expectedUpdatedAt: baseUpdatedAt,
      });
      if (result.ok) {
        setBaseUpdatedAt(String(result.data?.updatedAt ?? baseUpdatedAt));
        toast(result.message);
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    } finally {
      setBusy(null);
    }
  }

  async function exportPackage() {
    setBusy("export");
    try {
      const result = await exportSkillPackageAction(skill.key);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      const pkg = result.data?.package;
      if (!pkg) {
        toast("技能包内容为空", "error");
        return;
      }
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = String(result.data?.filename ?? `${skill.key}.skill.json`);
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast(result.message);
    } finally {
      setBusy(null);
    }
  }

  const inputSchema = contract.io.input;
  const outputSchema = contract.io.output;

  return (
    <div className="space-y-4">
      <SectionCard
        title="技能定义"
        desc={
          editable
            ? "保存只写入草稿、不影响线上执行；到「版本历史」发布后生效。"
            : "内置技能只读；如需修改，请导出技能包后改名导入为自建技能。"
        }
        right={
          <Button variant="secondary" disabled={busy !== null} onClick={exportPackage}>
            {busy === "export" ? "生成中…" : "导出技能包"}
          </Button>
        }
      >
        {editable ? (
          <>
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field label="名称">
                <input
                  className={input}
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </Field>
              <Field label="图标">
                <input
                  className={input}
                  value={form.icon}
                  onChange={(event) => setForm({ ...form, icon: event.target.value })}
                />
              </Field>
              <Field label="分类">
                <Select
                  className="w-full"
                  value={form.category}
                  aria-label="技能分类"
                  onValueChange={(value) => setForm({ ...form, category: value })}
                  options={SKILL_CATEGORY_OPTIONS}
                />
              </Field>
              <Field label="卡片说明">
                <input
                  className={input}
                  value={form.summary}
                  onChange={(event) => setForm({ ...form, summary: event.target.value })}
                />
              </Field>
            </div>
            <div className="mt-3.5 grid gap-3.5">
              <Field label="使用提示">
                <input
                  className={input}
                  value={form.hint}
                  onChange={(event) => setForm({ ...form, hint: event.target.value })}
                />
              </Field>
              <Field label="提示词">
                <textarea
                  className={`${input} min-h-[180px]`}
                  value={form.promptBody}
                  onChange={(event) => setForm({ ...form, promptBody: event.target.value })}
                />
              </Field>
            </div>
            <div className={actions}>
              <Button disabled={busy !== null} onClick={saveDraft}>
                {busy === "save" ? "保存中…" : "保存草稿"}
              </Button>
              <span className={meta}>保存草稿不改变线上版本，发布后新版本才生效。</span>
            </div>
          </>
        ) : (
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div>
              <p className={meta}>卡片说明</p>
              <p className="mt-1 text-[13px] text-zinc-700">{skill.summary || "—"}</p>
            </div>
            <div>
              <p className={meta}>分类</p>
              <p className="mt-1 text-[13px] text-zinc-700">{skillCategoryLabel(skill.category)}</p>
            </div>
            <div>
              <p className={meta}>使用提示</p>
              <p className="mt-1 text-[13px] text-zinc-700">{skill.hint || "—"}</p>
            </div>
            <div className="sm:col-span-2">
              <p className={meta}>提示词</p>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-apple-canvas p-3 text-[12px] leading-relaxed text-zinc-700">
                {initialPromptBody || "（未填写）"}
              </pre>
            </div>
          </div>
        )}
      </SectionCard>

      <SectionCard title="执行契约" desc="来自当前已发布版本快照；草稿不会影响这里的执行参数。">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <ContractStat label="调用模式" value={contract.execution.mode} />
          <ContractStat label="模型档位" value={contract.execution.tier} />
          <ContractStat label="超时" value={`${contract.execution.timeoutMs} ms`} />
          <ContractStat
            label="重试 / 输入上限"
            value={`${contract.execution.maxAttempts} 次 · ${contract.execution.maxInputChars} 字`}
          />
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div>
            <p className={meta}>必需工具</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {contract.tools.required.length === 0 ? (
                <span className={meta}>未声明</span>
              ) : (
                contract.tools.required.map((ref) => (
                  <span key={ref} className={`${badge("blue")} font-mono`}>
                    {ref}
                  </span>
                ))
              )}
            </div>
          </div>
          <div>
            <p className={meta}>可选工具</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {contract.tools.optional.length === 0 ? (
                <span className={meta}>未声明</span>
              ) : (
                contract.tools.optional.map((ref) => (
                  <span key={ref} className={`${badge("muted")} font-mono`}>
                    {ref}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <SchemaBlock title="输入 Schema" schema={inputSchema} />
          <SchemaBlock title="输出 Schema" schema={outputSchema} />
        </div>
      </SectionCard>
    </div>
  );
}

function ContractStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-apple-canvas px-3.5 py-3">
      <p className={meta}>{label}</p>
      <p className="mt-1 text-[13px] font-medium text-zinc-900">{value}</p>
    </div>
  );
}

function SchemaBlock({ title, schema }: { title: string; schema: JsonSchema | null }) {
  return (
    <div>
      <p className={meta}>{title}</p>
      {schema ? (
        <pre className="mt-1.5 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-apple-canvas p-3 text-[12px] leading-relaxed text-zinc-700">
          {JSON.stringify(schema, null, 2)}
        </pre>
      ) : (
        <p className="mt-1.5 text-[12px] text-zinc-500">未声明，执行时不约束。</p>
      )}
    </div>
  );
}

/* ---------------------------- 版本历史 ---------------------------- */

function VersionTab({
  skill,
  versions,
  canPublish,
}: {
  skill: SkillView;
  versions: SkillVersionView[];
  canPublish: boolean;
}) {
  const router = useRouter();
  const [publishing, setPublishing] = useState(false);
  const [publishNote, setPublishNote] = useState("");
  const [rollbackTarget, setRollbackTarget] = useState<SkillVersionView | null>(null);
  const [snapshotView, setSnapshotView] = useState<SkillVersionDetailView | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const hasDraft = versions.some((version) => version.status === "draft");

  async function viewSnapshot(version: number) {
    setSnapshotLoading(version);
    try {
      const result = await getSkillVersionAction(skill.key, version);
      const detail = result.data?.version as SkillVersionDetailView | undefined;
      if (!result.ok || !detail) {
        toast(result.message || "读取版本快照失败", "error");
        return;
      }
      setSnapshotView(detail);
    } finally {
      setSnapshotLoading(null);
    }
  }

  async function publish() {
    setBusy(true);
    try {
      const result = await publishSkillAction(skill.key, publishNote.trim() || undefined);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setPublishing(false);
        setPublishNote("");
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  async function rollback() {
    if (!rollbackTarget) return;
    setBusy(true);
    try {
      const result = await rollbackSkillAction(skill.key, rollbackTarget.version);
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setRollbackTarget(null);
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <SectionCard
        title="版本历史"
        count={`${versions.length} 个版本`}
        desc={`当前线上 v${skill.version}；草稿固定占下一个版本号，发布后才推进。`}
        right={
          canPublish ? (
            <Button disabled={!hasDraft || busy} onClick={() => setPublishing(true)}>
              发布草稿
            </Button>
          ) : hasDraft ? (
            <span className={meta}>有草稿待发布，需要发布权限</span>
          ) : null
        }
      >
        {versions.length === 0 ? (
          <EmptyState>还没有版本记录。</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className={TABLE_PRESET_CLASS}>
              <thead>
                <tr>
                  <th>版本</th>
                  <th>状态</th>
                  <th>说明</th>
                  <th>操作人</th>
                  <th>时间</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((version) => {
                  const status = VERSION_STATUS[version.status];
                  return (
                    <tr key={version.id}>
                      <td className="tabular-nums text-[12px]">v{version.version}</td>
                      <td>
                        <span className={badge(status.tone)}>{status.label}</span>
                      </td>
                      <td className="max-w-[20rem] truncate text-[12px] text-zinc-500">
                        {version.note || "—"}
                      </td>
                      <td className="text-[12px] text-zinc-500">{version.createdByName ?? "—"}</td>
                      <td className="whitespace-nowrap text-[12px] text-zinc-500">
                        {formatTime(version.createdAt)}
                      </td>
                      <td>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            className="text-[12px] text-apple-blue hover:underline disabled:text-zinc-400"
                            disabled={snapshotLoading === version.version}
                            onClick={() => viewSnapshot(version.version)}
                          >
                            {snapshotLoading === version.version ? "读取中…" : "查看"}
                          </button>
                          {canPublish && version.status === "archived" ? (
                            <button
                              type="button"
                              className="text-[12px] text-apple-blue hover:underline"
                              disabled={busy}
                              onClick={() => setRollbackTarget(version)}
                            >
                              回滚
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmDialog
        open={publishing}
        title="发布当前草稿"
        description={`发布后 v${skill.version + 1} 生效，v${skill.version} 转为历史版本。`}
        confirmLabel="发布"
        pending={busy}
        onConfirm={publish}
        onCancel={() => {
          if (!busy) setPublishing(false);
        }}
      >
        <label className="mt-3.5 grid gap-1.5 text-[0.75rem] text-[color:var(--text-secondary)]">
          <span>发布说明（可选）</span>
          <textarea
            className={`${input} min-h-[72px]`}
            value={publishNote}
            onChange={(event) => setPublishNote(event.target.value)}
            placeholder="这次改了什么"
          />
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={rollbackTarget !== null}
        title="回滚到历史版本"
        description={
          rollbackTarget
            ? `将 v${rollbackTarget.version} 的内容复制为 v${skill.version + 1} 并直接发布，历史版本不会被修改。`
            : undefined
        }
        confirmLabel="回滚并发布"
        danger
        pending={busy}
        onConfirm={rollback}
        onCancel={() => {
          if (!busy) setRollbackTarget(null);
        }}
      />

      <Modal
        open={snapshotView !== null}
        title={`v${snapshotView?.version ?? ""} 快照`}
        description={snapshotView ? VERSION_STATUS[snapshotView.status].label : undefined}
        onClose={() => setSnapshotView(null)}
      >
        {snapshotView ? <SnapshotBody detail={snapshotView} /> : null}
      </Modal>
    </div>
  );
}

function SnapshotBody({ detail }: { detail: SkillVersionDetailView }) {
  const snapshot = detail.snapshot;
  const text = (key: string) => (typeof snapshot[key] === "string" ? String(snapshot[key]) : "");

  return (
    <div className="grid gap-3.5">
      <div className="grid gap-3 sm:grid-cols-2">
        <SnapshotField label="名称" value={text("name") || "—"} />
        <SnapshotField label="分类" value={text("category") ? skillCategoryLabel(text("category")) : "—"} />
        <SnapshotField label="卡片说明" value={text("summary") || "—"} />
        <SnapshotField label="使用提示" value={text("hint") || "—"} />
      </div>
      <div>
        <p className={meta}>提示词</p>
        <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-apple-canvas p-3 text-[12px] leading-relaxed text-zinc-700">
          {text("prompt_body") || "（未填写）"}
        </pre>
      </div>
      <div>
        <p className={meta}>契约 config</p>
        <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-apple-canvas p-3 text-[12px] leading-relaxed text-zinc-700">
          {JSON.stringify(snapshot.config ?? {}, null, 2)}
        </pre>
      </div>
      <p className={meta}>
        操作人 {detail.createdByName ?? "—"} · {formatTime(detail.createdAt)}
      </p>
    </div>
  );
}

function SnapshotField({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-apple-canvas px-3.5 py-2.5">
      <p className={meta}>{label}</p>
      <p className="mt-1 text-[13px] text-zinc-800">{value}</p>
    </div>
  );
}

/* ------------------------------ 绑定 ------------------------------ */

function BindingTab({
  skill,
  bindings,
}: {
  skill: SkillView;
  bindings: SkillBindingView | null;
}) {
  if (!bindings) {
    return (
      <SectionCard title="绑定关系" desc="需要「编辑技能」权限才能查看部门与 AI 员工绑定。">
        <EmptyState>当前等级没有查看绑定的权限。</EmptyState>
      </SectionCard>
    );
  }

  const departments = bindings.departments.filter((item) => item.skillKeys.includes(skill.key));
  const employees = bindings.employees.filter((item) => item.skillKeys.includes(skill.key));

  return (
    <SectionCard
      title="绑定关系"
      desc="绑定在部门能力包与 AI 员工编辑页维护，这里只做只读核对。"
      right={
        <Link href="/ai-employees" className={btnGhost}>
          去 AI 员工
        </Link>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className={meta}>已绑定部门</p>
          {departments.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-zinc-500">还没有部门启用这个技能。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {departments.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-apple-canvas px-3.5 py-2.5"
                >
                  <span className="min-w-0 truncate text-[13px] text-zinc-800">{item.name}</span>
                  <span className={badge("muted")}>能力包</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <p className={meta}>已绑定 AI 员工</p>
          {employees.length === 0 ? (
            <p className="mt-1.5 text-[13px] text-zinc-500">还没有 AI 员工使用这个技能。</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {employees.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-xl bg-apple-canvas px-3.5 py-2.5"
                >
                  <span className="min-w-0 truncate text-[13px] text-zinc-800">{item.name}</span>
                  <span className={badge(item.status === "active" ? "ok" : "muted")}>
                    {item.status === "active" ? "在岗" : item.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </SectionCard>
  );
}

/* ------------------------------ 试跑 ------------------------------ */

type FieldKind = "text" | "textarea" | "number" | "boolean" | "enum" | "json";

interface FieldSpec {
  name: string;
  label: string;
  hint?: string;
  required: boolean;
  kind: FieldKind;
  enumValues?: unknown[];
  initial: string | boolean;
}

function labelOf(schema: JsonSchema, fallback: string): string {
  return typeof schema.title === "string" && schema.title.trim() ? schema.title : fallback;
}

function toField(name: string, schema: JsonSchema, required: boolean): FieldSpec {
  const enumValues = Array.isArray(schema.enum) ? schema.enum : undefined;
  let kind: FieldKind;
  if (enumValues) {
    kind = "enum";
  } else if (schema.type === "boolean") {
    kind = "boolean";
  } else if (schema.type === "number" || schema.type === "integer") {
    kind = "number";
  } else if (schema.type === "array" || schema.type === "object") {
    kind = "json";
  } else if (typeof schema.maxLength === "number" && schema.maxLength > 200) {
    kind = "textarea";
  } else {
    kind = "text";
  }

  let initial: string | boolean = "";
  if (kind === "boolean") {
    initial = schema.default === true;
  } else if (kind === "enum" && enumValues) {
    const index = enumValues.findIndex((value) => String(value) === String(schema.default));
    initial = String(index >= 0 ? index : 0);
  } else if (kind === "json" && schema.default !== undefined) {
    initial = JSON.stringify(schema.default, null, 2);
  } else if (schema.default !== undefined) {
    initial = String(schema.default);
  }

  return {
    name,
    label: labelOf(schema, name),
    hint: typeof schema.description === "string" ? schema.description : undefined,
    required,
    kind,
    enumValues,
    initial,
  };
}

/**
 * 历史内置提示词技能尚未声明输入契约，但 buildSkillPrompt 依赖固定字段名。
 * 这里保留与旧表单一致的字段，避免升级后试跑入参变成单一 input。
 */
const BUILTIN_INPUT_FALLBACK: Record<string, JsonSchema> = {
  "customer-research": {
    type: "object",
    required: ["companyName"],
    properties: {
      companyName: {
        type: "string",
        title: "公司全称（先要）",
        description: "例如：ABC Hardware GmbH",
      },
      notes: {
        type: "string",
        title: "补充要求（可选）",
        description: "目标市场、关注品类、需要重点核对的字段",
      },
    },
  },
  "ima-knowledge": {
    type: "object",
    required: ["purpose"],
    properties: {
      purpose: {
        type: "string",
        title: "建库用途",
        description: "例如：销售团队查产品与客户跟进记录",
      },
      materials: {
        type: "string",
        title: "资料类型",
        description: "文档 / 图片 / 音频 / 网页；视频与设计源文件不入库",
      },
      roles: {
        type: "string",
        title: "权限角色",
        description: "个人 / 共享库管理员 / 可编辑 / 仅查看",
      },
      question: {
        type: "string",
        title: "主要提问",
        description: "例如：这个客户的交付边界是什么？",
      },
    },
  },
};

function buildFields(schema: JsonSchema | null, skillKey: string): FieldSpec[] {
  const effective = schema ?? BUILTIN_INPUT_FALLBACK[skillKey] ?? null;
  if (!effective) {
    return [];
  }
  if (effective.properties && Object.keys(effective.properties).length > 0) {
    const required = new Set(Array.isArray(effective.required) ? effective.required : []);
    return Object.entries(effective.properties).map(([name, property]) =>
      toField(name, property, required.has(name)),
    );
  }
  return [toField("input", { ...effective, title: effective.title ?? "输入" }, true)];
}

function coerceField(field: FieldSpec, raw: string | boolean): { value?: unknown; error?: string } {
  if (field.kind === "boolean") {
    return { value: raw === true };
  }
  const text = String(raw);
  if (!text.trim()) {
    return field.required ? { error: `${field.name} 不能为空` } : {};
  }
  if (field.kind === "number") {
    const value = Number(text);
    return Number.isFinite(value) ? { value } : { error: `${field.name} 必须是数字` };
  }
  if (field.kind === "enum") {
    const index = Number(text);
    const value = field.enumValues?.[index];
    return value === undefined ? { error: `${field.name} 取值不合法` } : { value };
  }
  if (field.kind === "json") {
    try {
      return { value: JSON.parse(text) };
    } catch {
      return { error: `${field.name} 不是合法 JSON` };
    }
  }
  return { value: text };
}

function RunTab({
  skill,
  contract,
  runs,
}: {
  skill: SkillView;
  contract: SkillContract;
  runs: SkillRunView[];
}) {
  const router = useRouter();
  const fields = useMemo(
    () => buildFields(contract.io.input, skill.key),
    [contract.io.input, skill.key],
  );
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    fields.length === 0
      ? { input: "" }
      : Object.fromEntries(fields.map((field) => [field.name, field.initial])),
  );
  const [output, setOutput] = useState("");
  const [message, setMessage] = useState<{ tone: "info" | "success" | "error"; text: string } | null>(
    null,
  );
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [attempts, setAttempts] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  async function copyOutput() {
    if (!output) return;
    try {
      await navigator.clipboard.writeText(output);
      toast("已复制执行结果");
    } catch {
      toast("复制失败，请手动选择文本", "error");
    }
  }

  function setValue(name: string, value: string | boolean) {
    setValues((prev) => ({ ...prev, [name]: value }));
  }

  async function submit() {
    const payload: Record<string, unknown> = {};
    for (const field of fields) {
      const result = coerceField(field, values[field.name] ?? field.initial);
      if (result.error) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      if (result.value !== undefined) {
        payload[field.name] = result.value;
      }
    }
    if (fields.length === 0) {
      payload.input = String(values.input ?? "");
    }

    setBusy(true);
    setMessage(null);
    setDurationMs(null);
    setAttempts(null);
    try {
      const result = await runSkillAction(skill.key, payload);
      setDurationMs(result.durationMs ?? null);
      setAttempts(result.attempts ?? null);
      setMessage({
        tone: result.ok ? "success" : "error",
        text: result.message,
      });
      if (result.ok && result.output) {
        setOutput(result.output);
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <SectionCard
        title={`试跑 ${skill.name}`}
        desc={`按已发布 v${skill.version} 的输入契约生成表单；执行结果会写入 skill_runs。`}
        right={<span className={badge("blue")}>{skill.key}</span>}
      >
        <div className="grid gap-3.5">
          {fields.length === 0 ? (
            <Field label="输入">
              <textarea
                className={`${input} min-h-[140px]`}
                value={String(values.input ?? "")}
                onChange={(event) => setValue("input", event.target.value)}
                placeholder="该技能未声明输入契约，作为一段文本传入"
              />
            </Field>
          ) : (
            fields.map((field) => {
              const value = values[field.name] ?? field.initial;
              if (field.kind === "boolean") {
                return (
                  <div key={field.name} className="flex items-center justify-between gap-3">
                    <span className="text-[13px] text-zinc-700">
                      {field.label}
                      {field.required ? <span className="ml-1 text-rose-500">*</span> : null}
                    </span>
                    <Switch
                      checked={value === true}
                      label={field.label}
                      onChange={(next) => setValue(field.name, next)}
                    />
                  </div>
                );
              }
              if (field.kind === "enum") {
                return (
                  <Field
                    key={field.name}
                    label={`${field.label}${field.required ? " *" : ""}`}
                  >
                    <Select
                      className="w-full"
                      value={String(value)}
                      aria-label={field.label}
                      onValueChange={(next) => setValue(field.name, next)}
                      options={(field.enumValues ?? []).map((item, index) => ({
                        value: String(index),
                        label: typeof item === "string" ? item : JSON.stringify(item),
                      }))}
                    />
                  </Field>
                );
              }
              return (
                <Field key={field.name} label={`${field.label}${field.required ? " *" : ""}`}>
                  {field.kind === "text" ? (
                    <input
                      className={input}
                      value={String(value)}
                      onChange={(event) => setValue(field.name, event.target.value)}
                      placeholder={field.hint}
                    />
                  ) : (
                    <textarea
                      className={`${input} min-h-[120px]`}
                      value={String(value)}
                      onChange={(event) => setValue(field.name, event.target.value)}
                      placeholder={field.hint ?? (field.kind === "json" ? "JSON" : undefined)}
                    />
                  )}
                </Field>
              );
            })
          )}
        </div>

        <div className={actions}>
          <Button disabled={busy} onClick={submit}>
            {busy ? "执行中…" : "开始执行"}
          </Button>
          {durationMs !== null ? <span className={meta}>耗时 {durationMs} ms</span> : null}
          {attempts !== null ? <span className={meta}>尝试 {attempts} 次</span> : null}
        </div>
      </SectionCard>

      {message ? (
        <Alert variant="inline" tone={message.tone === "success" ? "success" : message.tone}>
          {message.text}
        </Alert>
      ) : null}

      <SectionCard
        title="执行结果"
        desc="没有来源的内容会保留「未核实」标注。"
        right={
          output ? (
            <Button variant="secondary" onClick={copyOutput}>
              复制结果
            </Button>
          ) : undefined
        }
      >
        {output ? (
          <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-apple-canvas p-4 text-[13px] leading-relaxed text-zinc-700">
            {output}
          </pre>
        ) : (
          <EmptyState>还没有结果。填写输入后点「开始执行」。</EmptyState>
        )}
      </SectionCard>

      <SectionCard title="历史记录" count={`${runs.length} 条`}>
        {runs.length === 0 ? (
          <EmptyState>还没有执行记录。</EmptyState>
        ) : (
          <ul className="space-y-2">
            {runs.map((run) => (
              <li key={run.id} className="rounded-xl bg-apple-canvas px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={badge(
                        run.status === "done" ? "ok" : run.status === "failed" ? "error" : "warn",
                      )}
                    >
                      {run.status === "done" ? "完成" : run.status === "failed" ? "失败" : "执行中"}
                    </span>
                    <span className={`${meta} tabular-nums`}>{formatTime(run.createdAt)}</span>
                  </div>
                  <button
                    type="button"
                    className="text-[12px] text-apple-blue hover:underline"
                    disabled={typeof run.output.text !== "string"}
                    onClick={() => setOutput(String(run.output.text ?? ""))}
                  >
                    查看结果
                  </button>
                </div>
                <p className="mt-1.5 line-clamp-2 text-[12px] text-zinc-500">
                  {String(run.output.summary ?? run.error ?? "—")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
