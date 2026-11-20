"use client";

import { useMemo, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { MessageSquare, Search, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, fieldLabel, input } from "@/components/knowledge/tokens";
import type { MailQuickReplyItem } from "@/lib/mail/types";

import { deleteMailQuickReply, saveMailQuickReply } from "./mail-actions";

const panel =
  "flex flex-col rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const searchInput =
  "h-9 w-full rounded-xl border-0 bg-slate-100/80 pl-9 pr-3 text-[12px] text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-apple-blue/20";

/** 常用语：左侧已有列表（可搜索、点击编辑），右侧新增/编辑表单 */
export function MailQuickReplyCard({ quickReplies }: { quickReplies: MailQuickReplyItem[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [pendingDelete, setPendingDelete] = useState<MailQuickReplyItem | null>(null);

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return quickReplies;
    }
    return quickReplies.filter(
      (item) =>
        item.title.toLowerCase().includes(keyword) || item.content.toLowerCase().includes(keyword),
    );
  }, [quickReplies, search]);

  function resetForm() {
    setEditingId("");
    setTitle("");
    setContent("");
  }

  function openEdit(item: MailQuickReplyItem) {
    setEditingId(item.id);
    setTitle(item.title);
    setContent(item.content);
  }

  function handleSave() {
    startTransition(async () => {
      const result = await saveMailQuickReply({ id: editingId || undefined, title, content });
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
      const result = await deleteMailQuickReply({ id: target.id });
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
      {/* 左：已有常用语 */}
      <div className={`${panel} lg:col-span-7`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-slate-900">已有常用语</h2>
          <span className="shrink-0 text-[10px] tabular-nums text-slate-400">
            {quickReplies.length} 条
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
          写邮件时可在「插入常用语」里一键追加；点击任一条目可在右侧编辑。
        </p>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            className={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索标题或内容"
            aria-label="搜索常用语"
            maxLength={60}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-slate-50/70 px-4 py-8 text-center text-[12px] leading-relaxed text-slate-500">
            {quickReplies.length === 0 ? "还没有常用语，在右侧新建。" : "没有匹配的常用语。"}
          </p>
        ) : (
          <ul className="mt-2 max-h-[420px] overflow-y-auto pr-1">
            {filtered.map((item) => (
              <li key={item.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => openEdit(item)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      openEdit(item);
                    }
                  }}
                  className={`group flex cursor-pointer items-start gap-2.5 rounded-xl px-2 py-2.5 transition-colors hover:bg-slate-50 ${
                    editingId === item.id ? "bg-slate-50" : ""
                  }`}
                >
                  <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                    <MessageSquare className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-slate-800">{item.title}</p>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-slate-500">
                      {item.content}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded-lg p-1.5 text-slate-400 opacity-100 transition-opacity hover:bg-rose-50 hover:text-rose-600 sm:opacity-0 sm:group-hover:opacity-100"
                    aria-label={`删除常用语 ${item.title}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setPendingDelete(item);
                    }}
                    disabled={pending}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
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
            {editingId ? "编辑常用语" : "新增常用语"}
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
          常用语仅本人可见，插入时追加到正文末尾。
        </p>

        <div className="mt-3 grid gap-3">
          <label>
            <span className={fieldLabel}>标题 *</span>
            <input
              className={input}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={60}
              placeholder="例如：报价前确认数量"
            />
          </label>
          <label>
            <span className={fieldLabel}>内容 *</span>
            <textarea
              className={`${input} min-h-[180px] resize-y`}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="插入到正文的文本"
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
            disabled={pending || !title.trim() || !content.trim()}
          >
            {pending ? "保存中…" : editingId ? "保存修改" : "新增常用语"}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除常用语"
        description={pendingDelete ? `删除「${pendingDelete.title}」后不可恢复。` : undefined}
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
