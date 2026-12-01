"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";

import { useRouter } from "next/navigation";

import { ImagePlus, Search, Signature, Trash2, X } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, cardSurface, fieldLabel, input } from "@/components/knowledge/tokens";
import type { MailSignatureItem } from "@/lib/mail/types";

import { deleteMailSignature, saveMailSignature } from "./mail-actions";

const panel = `flex flex-col ${cardSurface} p-4`;
const searchInput = "ui-control ui-search w-full pr-3";
const SIGNATURE_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const SIGNATURE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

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
  const [imageUrl, setImageUrl] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imagePosition, setImagePosition] = useState<"above" | "below">("below");
  const [dragImage, setDragImage] = useState(false);
  const [removeImage, setRemoveImage] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<MailSignatureItem | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const editing = signatures.find((item) => item.id === editingId) ?? null;

  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) {
      return signatures;
    }
    return signatures.filter(
      (item) =>
        item.name.toLowerCase().includes(keyword) ||
        item.text.toLowerCase().includes(keyword) ||
        item.accountEmail.toLowerCase().includes(keyword),
    );
  }, [signatures, search]);

  // 本地预览用 object URL，切换文件或卸载时释放
  useEffect(() => {
    if (!imageFile) {
      setImagePreview(null);
      return;
    }
    const url = URL.createObjectURL(imageFile);
    setImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  /** 当前应当展示的图片：新选文件 > 公网地址 > 已有图片（未标记移除） */
  const previewUrl =
    imagePreview ?? (imageUrl.trim() || (!removeImage && editing?.imageUrl ? editing.imageUrl : null));
  const previewLabel =
    imageFile?.name || (imageUrl.trim() ? "公网图片" : editing?.imageName || "签名图片");

  function resetForm() {
    setEditingId("");
    setName("");
    setAccountId("");
    setIsDefault(false);
    setContent("");
    setImageUrl("");
    setImageFile(null);
    setImagePosition("below");
    setRemoveImage(false);
    if (fileRef.current) {
      fileRef.current.value = "";
    }
  }

  /** 拖拽 / 粘贴 / 选择文件共用的图片校验与落库前预览 */
  function acceptImageFile(file: File | null | undefined): void {
    if (!file) {
      return;
    }
    if (!SIGNATURE_IMAGE_MIME.has(file.type)) {
      toast("签名图片只支持 PNG、JPG、GIF、WEBP", "error");
      return;
    }
    if (file.size > SIGNATURE_IMAGE_MAX_BYTES) {
      toast("签名图片不能超过 2MB", "error");
      return;
    }
    setImageFile(file);
    setRemoveImage(false);
  }

  function openEdit(item: MailSignatureItem) {
    setEditingId(item.id);
    setName(item.name);
    setAccountId(item.accountId ?? "");
    setIsDefault(item.isDefault);
    setContent(item.text);
    setImageUrl(item.hostedImageUrl ?? "");
    setImageFile(null);
    setImagePosition(item.imagePosition === "above" ? "above" : "below");
    setRemoveImage(false);
    if (fileRef.current) {
      fileRef.current.value = "";
    }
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
    formData.set("removeImage", removeImage ? "1" : "0");
    formData.set("imageUrl", imageUrl.trim());
    formData.set("imagePosition", imagePosition);
    if (imageFile) {
      formData.set("image", imageFile);
    }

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

  const canSave =
    Boolean(name.trim()) && Boolean(content.trim() || imageUrl.trim() || imageFile || previewUrl);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-stretch">
      {/* 左：已有签名 */}
      <div className={`${panel} lg:col-span-7`}>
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
                      {item.imageUrl ? (
                        <span className="shrink-0 rounded-full bg-apple-canvas px-1.5 py-0.5 text-[10px] font-medium text-zinc-500">
                          含图片
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-500">
                      {item.accountId ? `绑定 ${item.accountEmail || "邮箱已解绑"}` : "通用签名"}
                      {item.text ? ` · ${item.text.replace(/\s+/g, " ").slice(0, 40)}` : ""}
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
      <div className={`${panel} lg:col-span-5`}>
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

          <label>
            <span className={fieldLabel}>签名文本</span>
            <textarea
              className={`${input} min-h-[120px] resize-y`}
              value={content}
              onChange={(event) => setContent(event.target.value)}
              maxLength={4000}
              placeholder={"例如：\n张三 · 销售部\nname@example.com"}
            />
          </label>

          <div
            tabIndex={0}
            role="group"
            aria-label="签名图片：可拖拽或粘贴图片"
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.types).includes("Files")) {
                event.preventDefault();
                setDragImage(true);
              }
            }}
            onDragLeave={() => setDragImage(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragImage(false);
              acceptImageFile(event.dataTransfer.files?.[0]);
            }}
            onPaste={(event) => {
              const pasted = Array.from(event.clipboardData.files ?? []).find((item) =>
                item.type.startsWith("image/"),
              );
              if (pasted) {
                event.preventDefault();
                acceptImageFile(pasted);
              }
            }}
            className={`rounded-xl outline-none transition-colors ${
              dragImage ? "bg-apple-blue-soft/40 ring-1 ring-apple-blue/40" : ""
            }`}
          >
            <span className={fieldLabel}>签名图片（支持拖拽 / 粘贴）</span>
            <label className="mt-1 block">
              <input
                className={input}
                value={imageUrl}
                onChange={(event) => setImageUrl(event.target.value)}
                maxLength={2048}
                placeholder="https://example.com/logo.png"
                aria-label="签名图片公网地址"
              />
              <span className="mt-1 block text-[11px] leading-relaxed text-zinc-400">
                填公网图片地址最省事：发信按远程图片引用，Gmail / Outlook 不会把签名图列进附件栏；
                留空才用下面上传的图片内嵌。
              </span>
            </label>
            {previewUrl ? (
              <div className="mt-1 flex items-center gap-3 rounded-xl border border-black/[0.06] bg-apple-canvas p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt={previewLabel}
                  className="h-14 w-auto max-w-[160px] rounded-lg bg-white object-contain p-1 ring-1 ring-black/5"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-medium text-zinc-700">{previewLabel}</p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">
                    {imageUrl.trim()
                      ? "按公网地址引用，不进附件栏"
                      : "未填公网地址时内嵌在正文，部分客户端会列进附件栏"}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    className={btnGhost}
                    onClick={() => fileRef.current?.click()}
                    disabled={pending}
                  >
                    更换
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                    aria-label="移除签名图片"
                    onClick={() => {
                      setImageFile(null);
                      setRemoveImage(true);
                      if (fileRef.current) {
                        fileRef.current.value = "";
                      }
                    }}
                    disabled={pending}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="mt-1 flex w-full items-center justify-between gap-2 rounded-xl border border-dashed border-black/[0.08] bg-apple-canvas px-3 py-2.5 text-[12px] text-zinc-600 transition-colors hover:bg-apple-canvas disabled:opacity-60"
                onClick={() => fileRef.current?.click()}
                disabled={pending}
              >
                <span className="inline-flex items-center gap-1.5">
                  <ImagePlus className="h-3.5 w-3.5" />
                  拖拽 / 粘贴 / 选择签名图片（PNG / JPG / GIF / WEBP，≤ 2MB）
                </span>
                <span className="shrink-0 text-[11px] text-zinc-400">选择文件</span>
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              className="hidden"
              onChange={(event) => {
                acceptImageFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>

          {previewUrl || imageUrl.trim() ? (
            <label>
              <span className={fieldLabel}>图片位置</span>
              <Select
                field
                className="w-full"
                value={imagePosition}
                onValueChange={(value) => setImagePosition(value === "above" ? "above" : "below")}
                options={[
                  { value: "below", label: "图片在签名文字下方（默认）" },
                  { value: "above", label: "图片在签名文字上方" },
                ]}
              />
            </label>
          ) : null}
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
