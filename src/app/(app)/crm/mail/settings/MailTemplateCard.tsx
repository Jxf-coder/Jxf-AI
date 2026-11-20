"use client";

import { useMemo, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { FileText, Search, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, fieldLabel, input } from "@/components/knowledge/tokens";
import type { MailTemplateItem } from "@/lib/mail/types";

import { deleteMailTemplate, saveMailTemplate } from "./mail-actions";

const panel =
  "flex flex-col rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const searchInput =
  "h-9 w-full rounded-xl border-0 bg-slate-100/80 pl-9 pr-3 text-[12px] text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

/** 邮件模板：左侧已有列表（可搜索、点击编辑），右侧新增/编辑表单（L1/L2 可写） */
export function MailTemplateCard({
  templates,
  canManage,
}: {
  templates: MailTemplateItem[];
  canManage: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState("");
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [pendingDelete, setPendingDelete] = useState<MailTemplateItem | null>(null);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return templates;
    }
    return templates.filter(
      (item) =>
        item.name.toLowerCase().includes(keyword) ||
        item.subject.toLowerCase().includes(keyword) ||
        item.body.toLowerCase().includes(keyword),
    );
  }, [templates, search]);

  function resetForm() {
    setEditingId("");
    setName("");
    setSubject("");
    setBody("");
  }

  function openEdit(template: MailTemplateItem) {
    if (!canManage) {
      return;
    }
    setEditingId(template.id);
    setName(template.name);
    setSubject(template.subject);
    setBody(template.body);
  }

  function handleSave() {
    startTransition(async () => {
      const result = await saveMailTemplate({
        id: editingId || undefined,
        name,
        subject,
        body,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        resetForm();
        router.refresh();
      }
    });
  }

  function handleDelete() {
    if (!pendingDelete) {
      return;
    }
    const target = pendingDelete;
    startTransition(async () => {
      const result = await deleteMailTemplate({ id: target.id });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        if (editingId === target.id) {
          resetForm();
        }
        setPendingDelete(null);
        router.refresh();
      }
    });
  }

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-stretch">
      {/* 左：已有模板 */}
      <div className={`${panel} lg:col-span-7`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">已有邮件模板</h2>
          <span className="shrink-0 text-[10px] tabular-nums text-slate-400">
            {templates.length} 个
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
          团队共用；写邮件时可在「使用模板」里一键带入主题与正文。
        </p>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            className={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索模板名称、主题或正文"
            aria-label="搜索邮件模板"
            maxLength={60}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-slate-50/70 px-4 py-8 text-center text-[12px] leading-relaxed text-slate-500">
            {templates.length === 0 ? "还没有模板，在右侧新建。" : "没有匹配的模板。"}
          </p>
        ) : (
          <ul className="mt-2 max-h-[420px] overflow-y-auto pr-1">
            {filtered.map((template) => (
              <li key={template.id}>
                <div
                  role={canManage ? "button" : undefined}
                  tabIndex={canManage ? 0 : undefined}
                  onClick={() => openEdit(template)}
                  onKeyDown={(event) => {
                    if (canManage && (event.key === "Enter" || event.key === " ")) {
                      event.preventDefault();
                      openEdit(template);
                    }
                  }}
                  className={`group flex items-start gap-2.5 rounded-xl px-2 py-2.5 transition-colors ${
                    canManage ? "cursor-pointer hover:bg-slate-50" : ""
                  } ${editingId === template.id ? "bg-slate-50" : ""}`}
                >
                  <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                    <FileText className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-slate-800">{template.name}</p>
                    <p className="mt-0.5 truncate text-[11px] text-slate-500">
                      {template.subject || "（未设置主题）"}
                    </p>
                  </div>
                  {canManage ? (
                    <button
                      type="button"
                      className="shrink-0 rounded-lg p-1.5 text-slate-400 opacity-100 transition-opacity hover:bg-rose-50 hover:text-rose-600 sm:opacity-0 sm:group-hover:opacity-100"
                      aria-label={`删除模板 ${template.name}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        setPendingDelete(template);
                      }}
                      disabled={pending}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 右：新增/编辑表单 */}
      <div className={`${panel} lg:col-span-5`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">
            {editingId ? "编辑邮件模板" : "新增邮件模板"}
          </h2>
          {editingId ? (
            <button
              type="button"
              className="text-[11px] font-medium text-slate-500 hover:text-slate-800"
              onClick={resetForm}
              disabled={pending}
            >
              返回新增
            </button>
          ) : null}
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
          模板由 L1 / 本部门 L2 维护，团队内共享使用。
        </p>

        {canManage ? (
          <>
            <div className="mt-3 grid gap-3">
              <label>
                <span className={fieldLabel}>模板名称 *</span>
                <input
                  className={input}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={120}
                  placeholder="例如：首次询盘回复"
                />
              </label>
              <label>
                <span className={fieldLabel}>默认主题</span>
                <input
                  className={input}
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                  maxLength={500}
                  placeholder="可留空，插入后自行填写"
                />
              </label>
              <label>
                <span className={fieldLabel}>正文 *</span>
                <textarea
                  className={`${input} min-h-[180px] resize-y`}
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="写邮件时插入到正文"
                />
              </label>
            </div>

            <div className="mt-3 flex justify-end gap-2">
              {editingId ? (
                <button type="button" className={btnGhost} onClick={resetForm} disabled={pending}>
                  取消
                </button>
              ) : null}
              <button
                type="button"
                className={btnBlue}
                onClick={handleSave}
                disabled={pending || !name.trim() || !body.trim()}
              >
                {pending ? "保存中…" : editingId ? "保存修改" : "新增模板"}
              </button>
            </div>
          </>
        ) : (
          <p className="mt-3 rounded-xl bg-slate-50 px-3 py-6 text-center text-[12px] leading-relaxed text-slate-500">
            只有具备邮箱配置管理权限的成员可以维护邮件模板。
          </p>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除模板"
        description={pendingDelete ? `删除「${pendingDelete.name}」后，写邮件时将不再出现该模板。` : undefined}
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={handleDelete}
        onCancel={() => {
          if (!pending) {
            setPendingDelete(null);
          }
        }}
      />
    </div>
  );
}
