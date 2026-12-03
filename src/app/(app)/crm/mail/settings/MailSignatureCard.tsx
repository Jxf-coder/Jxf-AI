"use client";

import { useMemo, useRef, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { Search, Signature, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, cardSurface, fieldLabel, input } from "@/components/knowledge/tokens";
import { UnifiedEmailEditor, type UnifiedEmailEditorHandle } from "@/components/mail/UnifiedEmailEditor";
import { signatureContentHtml } from "@/components/mail/composeHtml";
import type { MailSignatureItem } from "@/lib/mail/types";

import { deleteMailSignature, saveMailSignature } from "./mail-actions";

const panel = `flex flex-col ${cardSurface} p-4`;
const searchInput = "ui-control ui-search w-full pr-3";

/** 列表搜索与摘要用：签名正文去掉标签只留文字 */
function signaturePlainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 发件邮箱选项：只用于签名绑定 */
export interface MailSignatureAccountOption {
  id: string;
  email: string;
}

/**
 * 邮件签名：左侧已有签名（可搜索、点击编辑），右侧新增/编辑表单。
 * 可绑定发件邮箱并设为该邮箱默认签名；写邮件时按发件邮箱自动带出，仍可手动切换或不用。
 */
export function MailSignatureCard({
  signatures,
  accounts,
}: {
  signatures: MailSignatureItem[];
  accounts: MailSignatureAccountOption[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState("");
  const [editingId, setEditingId] = useState("");
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [content, setContent] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<MailSignatureItem | null>(null);
  const editorRef = useRef<UnifiedEmailEditorHandle | null>(null);

  const editing = signatures.find((item) => item.id === editingId) ?? null;

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return signatures;
    }
    return signatures.filter(
      (item) =>
        item.name.toLowerCase().includes(keyword) ||
        signaturePlainText(item.text).toLowerCase().includes(keyword) ||
        item.accountEmail.toLowerCase().includes(keyword),
    );
  }, [signatures, search]);

  /** 富文本正文是否非空：有文字或有图片都算 */
  function hasSignatureContent(html: string): boolean {
    if (/<img\b/i.test(html)) {
      return true;
    }
    return html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim() !== "";
  }

  function resetForm() {
    setEditingId("");
    setName("");
    setAccountId("");
    setIsDefault(false);
    setContent("");
  }

  function openEdit(item: MailSignatureItem) {
    setEditingId(item.id);
    setName(item.name);
    setAccountId(item.accountId ?? "");
    setIsDefault(item.isDefault);
    // 历史签名是纯文本，转成段落再放进编辑器，避免换行丢失
    setContent(signatureContentHtml(item.text));
  }

  function handleSave() {
    const formData = new FormData();
    if (editingId) {
      formData.set("id", editingId);
    }
    formData.set("name", name);
    formData.set("content", content);
    formData.set("accountId", accountId);
    formData.set("isDefault", isDefault ? "1" : "0");
    // 旧版独立签名图：正文里已插入图片时清掉旧图，否则原样保留图片与位置
    const hasInlineImage = /<img\b/i.test(content);
    formData.set("removeImage", hasInlineImage ? "1" : "0");
    formData.set("imageUrl", hasInlineImage ? "" : editing?.hostedImageUrl ?? "");
    formData.set("imagePosition", editing?.imagePosition ?? "below");

    startTransition(async () => {
      const result = await saveMailSignature(formData);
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
      const result = await deleteMailSignature({ id: target.id });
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

  const canSave = Boolean(name.trim()) && hasSignatureContent(content);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-stretch">
      {/* 左：已有签名 */}
      <div className={`${panel} lg:col-span-5`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">已有邮件签名</h2>
          <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
            {signatures.length} 个
          </span>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
          绑定了发件邮箱的签名只在该邮箱发信时默认带出；未绑定的作为通用签名。点击条目可在右侧编辑。
        </p>

        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            className={searchInput}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索签名名称、内容或绑定邮箱"
            aria-label="搜索邮件签名"
            maxLength={60}
          />
        </div>

        {filtered.length === 0 ? (
          <p className="mt-3 flex min-h-[6rem] items-center justify-center rounded-xl bg-apple-canvas px-4 py-8 text-center text-[12px] leading-relaxed text-zinc-500">
            {signatures.length === 0 ? "还没有签名，在右侧新建。" : "没有匹配的签名。"}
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
                  className={`group flex cursor-pointer items-start gap-2.5 rounded-xl px-2 py-2.5 transition-colors hover:bg-apple-hover-tint ${
                    editingId === item.id ? "bg-apple-blue-soft/50" : ""
                  }`}
                >
                  <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-apple-canvas text-zinc-500">
                    <Signature className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <p className="truncate text-[13px] font-medium text-zinc-800">{item.name}</p>
                      {item.isDefault ? (
                        <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          默认
                        </span>
                      ) : null}
                      {item.imageUrl || /<img\b/i.test(item.text) ? (
                        <span className="shrink-0 rounded-full bg-apple-canvas px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
                          含图片
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                      {item.accountId ? `绑定 ${item.accountEmail || "邮箱已解绑"}` : "通用签名"}
                      {signaturePlainText(item.text)
                        ? ` · ${signaturePlainText(item.text).slice(0, 40)}`
                        : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="shrink-0 rounded-lg p-1.5 text-zinc-400 opacity-100 transition-opacity hover:bg-rose-50 hover:text-rose-600 sm:opacity-0 sm:group-hover:opacity-100"
                    aria-label={`删除签名 ${item.name}`}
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
      <div className={`${panel} lg:col-span-7`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[13px] font-semibold tracking-tight text-zinc-900">
            {editingId ? "编辑邮件签名" : "新增邮件签名"}
          </h2>
          {editingId ? (
            <button
              type="button"
              className="text-[11px] font-medium text-zinc-500 hover:text-zinc-800"
              onClick={resetForm}
              disabled={pending}
            >
              返回新增
            </button>
          ) : null}
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-zinc-500">
          仅本人可见；写邮件选好发件邮箱后会默认带出对应签名。
        </p>

        <div className="mt-3 grid gap-3">
          <label>
            <span className={fieldLabel}>签名名称 *</span>
            <input
              className={input}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={60}
              placeholder="例如：James 主签名"
            />
          </label>

          <label>
            <span className={fieldLabel}>绑定发件邮箱</span>
            <Select
              field
              className="w-full"
              value={accountId}
              onValueChange={setAccountId}
              options={[
                { value: "", label: "通用签名（不绑定邮箱）" },
                ...accounts.map((account) => ({
                  value: account.id,
                  label: account.email,
                })),
              ]}
            />
          </label>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 rounded border-zinc-300"
              checked={isDefault}
              onChange={(event) => setIsDefault(event.target.checked)}
            />
            <span className="text-[12px] leading-relaxed text-zinc-600">
              设为默认签名
              <span className="text-zinc-400">
                （绑定邮箱时为该邮箱默认，未绑定时为通用默认）
              </span>
            </span>
          </label>

          <div>
            <span className={fieldLabel}>签名内容</span>
            <div
              className={`mt-1 rounded-xl transition-shadow ${
                dragActive ? "ring-2 ring-apple-blue/40" : ""
              }`}
              onDragOver={(event) => {
                if (Array.from(event.dataTransfer.types).includes("Files")) {
                  event.preventDefault();
                  setDragActive(true);
                }
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDragActive(false);
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDragActive(false);
                const images = Array.from(event.dataTransfer.files ?? []).filter((file) =>
                  file.type.startsWith("image/"),
                );
                if (images.length === 0) {
                  toast("签名里只支持拖入图片", "error");
                  return;
                }
                editorRef.current?.insertImages(images);
              }}
            >
              <UnifiedEmailEditor
                ref={editorRef}
                value={content}
                onChange={setContent}
                placeholder="例如：张三 · 销售部 / 电话 / 邮箱"
                minHeightClassName="min-h-[150px]"
                disabled={pending}
                hideBusinessTools
                hideTable
              />
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
              支持字体、字号、颜色与图片；图片可拖入或粘贴，点击图片可调整尺寸。
            </p>
          </div>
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
            disabled={pending || !canSave}
          >
            {pending ? "保存中…" : editingId ? "保存修改" : "新增签名"}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除签名"
        description={pendingDelete ? `删除「${pendingDelete.name}」后不可恢复。` : undefined}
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
