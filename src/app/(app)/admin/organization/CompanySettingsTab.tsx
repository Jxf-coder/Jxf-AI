"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EditIcon, OrgIcon, PlusIcon, TrashIcon } from "@/components/ui/icons";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import { cardHover, fieldLabel, fileInput, input, linkBtn } from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";

import {
  deleteCompanyLetterhead,
  saveCompanyLetterhead,
  setCompanyLetterheadStatus,
  setDefaultCompanyLetterhead,
  type LetterheadLogoInput,
} from "./letterhead-actions";
import { normalizeWebsite, websiteDisplay, websiteHref } from "@/lib/crm/website";

export interface LetterheadView {
  id: string;
  name: string;
  companyName: string;
  address: string;
  website: string;
  logoKey: string | null;
  logoName: string | null;
  logoSize: number;
  sealKey: string | null;
  sealName: string | null;
  sealSize: number;
  isDefault: boolean;
  status: "active" | "inactive";
  updatedAt: string;
}

interface FormState {
  name: string;
  companyName: string;
  address: string;
  website: string;
  status: "active" | "inactive";
  isDefault: boolean;
}

const EMPTY_FORM: FormState = {
  name: "",
  companyName: "",
  address: "",
  website: "",
  status: "active",
  isDefault: false,
};

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const SEAL_MAX_BYTES = 2 * 1024 * 1024;
const SEAL_TYPES = new Set(["image/png", "image/jpeg"]);

function logoUrl(row: Pick<LetterheadView, "logoKey" | "updatedAt">): string | null {
  if (!row.logoKey) {
    return null;
  }
  return `/api/admin/organization/letterheads/logo?key=${encodeURIComponent(
    row.logoKey,
  )}&v=${encodeURIComponent(row.updatedAt)}`;
}

function sealUrl(row: Pick<LetterheadView, "sealKey" | "updatedAt">): string | null {
  if (!row.sealKey) {
    return null;
  }
  return `/api/admin/organization/letterheads/seal?key=${encodeURIComponent(
    row.sealKey,
  )}&v=${encodeURIComponent(row.updatedAt)}`;
}

/** LOGO 缩略图：加载失败时优雅降级为占位图标 */
function LogoThumb({ src, alt }: { src: string | null; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <span className="flex h-14 w-20 shrink-0 items-center justify-center rounded-xl bg-apple-canvas text-zinc-400 ring-1 ring-black/[0.04]">
        <OrgIcon size={20} />
      </span>
    );
  }
  return (
    <span className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white ring-1 ring-black/[0.06]">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        className="h-full w-full object-contain p-1.5"
        onError={() => setFailed(true)}
      />
    </span>
  );
}

export function CompanySettingsTab({
  letterheads,
  canManage,
  canView,
}: {
  letterheads: LetterheadView[];
  canManage: boolean;
  canView: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [logo, setLogo] = useState<LetterheadLogoInput | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [baselinePreview, setBaselinePreview] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [logoUploading, setLogoUploading] = useState(false);
  const [seal, setSeal] = useState<LetterheadLogoInput | null>(null);
  const [sealPreview, setSealPreview] = useState<string | null>(null);
  const [removeSeal, setRemoveSeal] = useState(false);
  const [sealUploading, setSealUploading] = useState(false);
  const [saving, startSaving] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LetterheadView | null>(null);
  const [deleting, setDeleting] = useState(false);

  /** 本次编辑会话内上传但尚未保存的 LOGO / 公章 key：取消时删除，保存成功后清空 */
  const pendingLogoKeys = useRef<string[]>([]);
  const pendingSealKeys = useRef<string[]>([]);
  const objectUrlRef = useRef<string | null>(null);
  const sealObjectUrlRef = useRef<string | null>(null);

  function revokePreview(): void {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }

  function revokeSealPreview(): void {
    if (sealObjectUrlRef.current) {
      URL.revokeObjectURL(sealObjectUrlRef.current);
      sealObjectUrlRef.current = null;
    }
  }

  function discardLogo(key: string): void {
    void fetch(`/api/admin/organization/letterheads/logo?key=${encodeURIComponent(key)}`, {
      method: "DELETE",
    }).catch(() => undefined);
  }

  function discardSeal(key: string): void {
    void fetch(`/api/admin/organization/letterheads/seal?key=${encodeURIComponent(key)}`, {
      method: "DELETE",
    }).catch(() => undefined);
  }

  function discardPendingLogos(): void {
    const keys = pendingLogoKeys.current;
    pendingLogoKeys.current = [];
    for (const key of keys) {
      discardLogo(key);
    }
  }

  function discardPendingSeals(): void {
    const keys = pendingSealKeys.current;
    pendingSealKeys.current = [];
    for (const key of keys) {
      discardSeal(key);
    }
  }

  function resetEditor(): void {
    revokePreview();
    revokeSealPreview();
    setEditingId(null);
    setForm(EMPTY_FORM);
    setLogo(null);
    setLogoPreview(null);
    setBaselinePreview(null);
    setRemoveLogo(false);
    setLogoUploading(false);
    setSeal(null);
    setSealPreview(null);
    setRemoveSeal(false);
    setSealUploading(false);
    pendingLogoKeys.current = [];
    pendingSealKeys.current = [];
  }

  function openCreate(): void {
    resetEditor();
    setOpen(true);
  }

  function openEdit(row: LetterheadView): void {
    resetEditor();
    const url = logoUrl(row);
    setEditingId(row.id);
    setForm({
      name: row.name,
      companyName: row.companyName,
      address: row.address,
      website: row.website,
      status: row.status,
      isDefault: row.isDefault,
    });
    setLogoPreview(url);
    setBaselinePreview(url);
    setSealPreview(sealUrl(row));
    setOpen(true);
  }

  function closeEditor(): void {
    if (saving || logoUploading || sealUploading) {
      return;
    }
    discardPendingLogos();
    discardPendingSeals();
    resetEditor();
    setOpen(false);
  }

  async function handleLogoSelect(file: File | null): Promise<void> {
    if (!file) {
      return;
    }
    if (!LOGO_TYPES.has(file.type)) {
      toast("LOGO 仅支持 PNG / JPG / WEBP / GIF", "error");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast("LOGO 不超过 2 MB", "error");
      return;
    }

    const previous = logo;
    const previousPreview = logoPreview;
    setLogoUploading(true);
    const localUrl = URL.createObjectURL(file);
    setLogoPreview(localUrl);

    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/admin/organization/letterheads/logo", {
        method: "POST",
        body,
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        logo?: LetterheadLogoInput;
      };
      if (!response.ok || !json.ok || !json.logo) {
        throw new Error(json.error || "LOGO 上传失败，请重试");
      }
      // 上传成功后再释放上一张本地预览，避免失败回退时预览失效
      revokePreview();
      objectUrlRef.current = localUrl;
      setLogo(json.logo);
      pendingLogoKeys.current = [...pendingLogoKeys.current, json.logo.key];
      // 本次编辑内再次替换：删掉上一张未保存的 LOGO
      if (previous) {
        discardLogo(previous.key);
        pendingLogoKeys.current = pendingLogoKeys.current.filter((key) => key !== previous.key);
      }
      setRemoveLogo(false);
    } catch (error) {
      URL.revokeObjectURL(localUrl);
      toast(error instanceof Error ? error.message : "LOGO 上传失败，请重试", "error");
      setLogo(previous);
      setLogoPreview(previousPreview);
    } finally {
      setLogoUploading(false);
    }
  }

  function handleRemoveLogo(): void {
    if (logoUploading) {
      return;
    }
    if (logo) {
      discardLogo(logo.key);
      pendingLogoKeys.current = pendingLogoKeys.current.filter((key) => key !== logo.key);
      setLogo(null);
    }
    revokePreview();
    setLogoPreview(null);
    setRemoveLogo(true);
  }

  async function handleSealSelect(file: File | null): Promise<void> {
    if (!file) {
      return;
    }
    if (!SEAL_TYPES.has(file.type)) {
      toast("公章仅支持 PNG / JPG", "error");
      return;
    }
    if (file.size > SEAL_MAX_BYTES) {
      toast("公章不超过 2 MB", "error");
      return;
    }

    const previous = seal;
    const previousPreview = sealPreview;
    setSealUploading(true);
    const localUrl = URL.createObjectURL(file);
    setSealPreview(localUrl);

    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch("/api/admin/organization/letterheads/seal", {
        method: "POST",
        body,
      });
      const json = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        seal?: LetterheadLogoInput;
      };
      if (!response.ok || !json.ok || !json.seal) {
        throw new Error(json.error || "公章上传失败，请重试");
      }
      revokeSealPreview();
      sealObjectUrlRef.current = localUrl;
      setSeal(json.seal);
      pendingSealKeys.current = [...pendingSealKeys.current, json.seal.key];
      if (previous) {
        discardSeal(previous.key);
        pendingSealKeys.current = pendingSealKeys.current.filter((key) => key !== previous.key);
      }
      setRemoveSeal(false);
    } catch (error) {
      URL.revokeObjectURL(localUrl);
      toast(error instanceof Error ? error.message : "公章上传失败，请重试", "error");
      setSeal(previous);
      setSealPreview(previousPreview);
    } finally {
      setSealUploading(false);
    }
  }

  function handleRemoveSeal(): void {
    if (sealUploading) {
      return;
    }
    if (seal) {
      discardSeal(seal.key);
      pendingSealKeys.current = pendingSealKeys.current.filter((key) => key !== seal.key);
      setSeal(null);
    }
    revokeSealPreview();
    setSealPreview(null);
    setRemoveSeal(true);
  }

  function save(): void {
    if (!form.name.trim()) {
      toast("请填写抬头名称", "error");
      return;
    }
    if (!form.companyName.trim()) {
      toast("请填写英文公司名称", "error");
      return;
    }
    try {
      // 与保存口径一致：校验网址，自动补全 https://，拒绝非 http(s) 协议
      normalizeWebsite(form.website);
    } catch (error) {
      toast(error instanceof Error ? error.message : "公司网址格式不正确", "error");
      return;
    }
    startSaving(async () => {
      const result = await saveCompanyLetterhead({
        id: editingId ?? undefined,
        name: form.name,
        companyName: form.companyName,
        address: form.address,
        website: form.website,
        status: form.status,
        isDefault: form.isDefault,
        logo: logo ?? undefined,
        removeLogo: removeLogo && !logo,
        seal: seal ?? undefined,
        removeSeal: removeSeal && !seal,
      });
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      // 已绑定到抬头，不再走取消清理
      pendingLogoKeys.current = [];
      pendingSealKeys.current = [];
      revokePreview();
      revokeSealPreview();
      resetEditor();
      setOpen(false);
      router.refresh();
    });
  }

  function makeDefault(row: LetterheadView): void {
    if (busyId) {
      return;
    }
    setBusyId(row.id);
    void setDefaultCompanyLetterhead(row.id).then((result) => {
      setBusyId(null);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      router.refresh();
    });
  }

  function toggleStatus(row: LetterheadView): void {
    if (busyId) {
      return;
    }
    const next = row.status === "active" ? "inactive" : "active";
    setBusyId(row.id);
    void setCompanyLetterheadStatus(row.id, next).then((result) => {
      setBusyId(null);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      router.refresh();
    });
  }

  function confirmDelete(): void {
    const target = deleteTarget;
    if (!target || deleting) {
      return;
    }
    setDeleting(true);
    void deleteCompanyLetterhead(target.id).then((result) => {
      setDeleting(false);
      setDeleteTarget(null);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      router.refresh();
    });
  }

  if (!canView) {
    return (
      <Alert tone="warning">无权查看企业设置：当前账号缺少「查看组织架构」权限。</Alert>
    );
  }

  const activeCount = letterheads.filter((item) => item.status === "active").length;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-zinc-900">公司抬头库</h2>
          <p className="mt-0.5 text-[12px] text-zinc-500">
            维护多份公司抬头（多主体 / 多出口公司 / 多品牌），默认抬头供报价单等单据信纸复用 ·
            当前 {letterheads.length} 份，启用 {activeCount} 份
          </p>
        </div>
        {canManage ? (
          <Button type="button" className="gap-1.5" onClick={openCreate}>
            <PlusIcon size={14} />
            新增抬头
          </Button>
        ) : (
          <p className="text-[12px] text-zinc-500">需要「管理组织架构」权限（当前仅 L1）</p>
        )}
      </div>

      {letterheads.length === 0 ? (
        <EmptyState>
          还没有公司抬头。新增第一份后会自动成为默认抬头，报价单等单据即可直接引用。
        </EmptyState>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {letterheads.map((row) => {
            const busy = busyId === row.id;
            const websiteLink = websiteHref(row.website);
            return (
              <article
                key={row.id}
                className={`rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5 ${cardHover}`}
              >
                <div className="flex items-start gap-3">
                  <LogoThumb src={logoUrl(row)} alt={`${row.name} LOGO`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="truncate text-[14px] font-semibold text-zinc-900">{row.name}</h3>
                      {row.isDefault ? <Badge tone="ok">默认抬头</Badge> : null}
                      {row.status === "inactive" ? <Badge>已停用</Badge> : null}
                    </div>
                    <p className="mt-0.5 truncate text-[12.5px] font-medium text-zinc-700">
                      {row.companyName}
                    </p>
                    <dl className="mt-1 space-y-0.5 text-[11.5px] leading-relaxed text-zinc-500">
                      {row.address ? (
                        <div className="flex gap-1.5">
                          <dt className="shrink-0 text-zinc-400">地址</dt>
                          <dd className="min-w-0 truncate">{row.address}</dd>
                        </div>
                      ) : null}
                      {row.website ? (
                        <div className="flex gap-1.5">
                          <dt className="shrink-0 text-zinc-400">网址</dt>
                          <dd className="min-w-0 truncate">
                            {websiteLink ? (
                              <a
                                href={websiteLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-apple-blue hover:underline"
                                title={websiteLink}
                              >
                                {websiteDisplay(row.website)}
                              </a>
                            ) : (
                              row.website
                            )}
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                  </div>
                </div>

                {canManage ? (
                  <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-black/[0.04] pt-2.5 text-[12px]">
                    {row.status === "active" && !row.isDefault ? (
                      <button type="button" className={linkBtn} disabled={busy} onClick={() => makeDefault(row)}>
                        设为默认
                      </button>
                    ) : null}
                    <button type="button" className={`${linkBtn} inline-flex items-center gap-1`} disabled={busy} onClick={() => openEdit(row)}>
                      <EditIcon size={12} />
                      编辑
                    </button>
                    <button type="button" className={linkBtn} disabled={busy} onClick={() => toggleStatus(row)}>
                      {row.status === "active" ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      className={`${linkBtn} inline-flex items-center gap-1 text-rose-600 hover:text-rose-700`}
                      disabled={busy}
                      onClick={() => setDeleteTarget(row)}
                    >
                      <TrashIcon size={12} />
                      删除
                    </button>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      )}

      <Modal
        open={open}
        onClose={closeEditor}
        pending={saving || logoUploading || sealUploading}
        title={editingId ? "编辑公司抬头" : "新增公司抬头"}
        description="英文信息用于出口单据信纸展示"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={closeEditor}
              disabled={saving || logoUploading || sealUploading}
            >
              取消
            </Button>
            <Button type="button" onClick={save} disabled={saving || logoUploading || sealUploading}>
              {saving
                ? "保存中…"
                : logoUploading
                  ? "LOGO 上传中…"
                  : sealUploading
                    ? "公章上传中…"
                    : "保存"}
            </Button>
          </>
        }
      >
        <div className="grid gap-3.5 sm:grid-cols-2">
          <label>
            <span className={fieldLabel}>抬头名称 *</span>
            <input
              className={input}
              value={form.name}
              maxLength={60}
              placeholder="如：主公司 / 出口主体 / 分公司"
              disabled={saving}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
          </label>
          <label>
            <span className={fieldLabel}>英文公司名称 *</span>
            <input
              className={input}
              value={form.companyName}
              maxLength={160}
              placeholder="Company Name"
              disabled={saving}
              onChange={(event) => setForm({ ...form, companyName: event.target.value })}
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>英文地址</span>
            <textarea
              className={`${input} resize-y`}
              rows={2}
              value={form.address}
              maxLength={240}
              placeholder="Address"
              disabled={saving}
              onChange={(event) => setForm({ ...form, address: event.target.value })}
            />
          </label>
          <label className="sm:col-span-2">
            <span className={fieldLabel}>公司网址（Website）</span>
            <input
              className={input}
              value={form.website}
              maxLength={240}
              placeholder="example.com 或 https://example.com"
              disabled={saving}
              onChange={(event) => setForm({ ...form, website: event.target.value })}
            />
            <span className="mt-1 block text-[11px] text-zinc-400">
              可留空；保存时自动补全 https://，仅支持 http / https
            </span>
          </label>
          <p className="rounded-xl bg-apple-canvas px-3 py-2 text-[11px] leading-relaxed text-zinc-500 sm:col-span-2">
            对外联系人、电话与邮箱不再固定在抬头里：开报价单时从成员中选择「对外联系方式」，
            只固化到当前单据快照，不修改员工主档。
          </p>

          <div className="sm:col-span-2">
            <span className={fieldLabel}>公司 LOGO</span>
            <div className="flex items-start gap-3">
              <LogoThumb src={logoPreview} alt="LOGO 预览" />
              <div className="min-w-0 flex-1">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className={fileInput}
                  disabled={saving || logoUploading}
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.target.value = "";
                    void handleLogoSelect(file);
                  }}
                />
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                  <span>PNG / JPG / WEBP / GIF，不超过 2 MB</span>
                  {logoPreview || logo ? (
                    <button
                      type="button"
                      className="text-rose-600 hover:underline"
                      disabled={saving || logoUploading}
                      onClick={handleRemoveLogo}
                    >
                      移除 LOGO
                    </button>
                  ) : null}
                  {logoUploading ? <span className="text-apple-blue">上传中…</span> : null}
                </div>
                <p className="mt-1 text-[11px] text-zinc-400">
                  替换 LOGO 会在保存成功后清理旧文件；取消编辑不会改动已保存的 LOGO。
                </p>
              </div>
            </div>
          </div>

          <div className="sm:col-span-2">
            <span className={fieldLabel}>公司公章（审批通过的合同自动加盖）</span>
            <div className="flex items-start gap-3">
              <LogoThumb src={sealPreview} alt="公章预览" />
              <div className="min-w-0 flex-1">
                <input
                  type="file"
                  accept="image/png,image/jpeg"
                  className={fileInput}
                  disabled={saving || sealUploading}
                  onChange={(event) => {
                    const file = event.target.files?.[0] ?? null;
                    event.target.value = "";
                    void handleSealSelect(file);
                  }}
                />
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
                  <span>仅支持 PNG / JPG（推荐透明底 PNG），不超过 2 MB</span>
                  {sealPreview || seal ? (
                    <button
                      type="button"
                      className="text-rose-600 hover:underline"
                      disabled={saving || sealUploading}
                      onClick={handleRemoveSeal}
                    >
                      移除公章
                    </button>
                  ) : null}
                  {sealUploading ? <span className="text-apple-blue">上传中…</span> : null}
                </div>
                <p className="mt-1 text-[11px] text-zinc-400">
                  合同审批通过后，合同预览与导出的 PDF 会在卖方签署区自动加盖本公章；草稿、待审批、退回状态不显示。
                </p>
              </div>
            </div>
          </div>

          <label>
            <span className={fieldLabel}>状态</span>
            <span className="block">
              <Select
                field
                value={form.status}
                disabled={saving}
                onValueChange={(value) => {
                  const status = value === "inactive" ? "inactive" : "active";
                  setForm({ ...form, status, isDefault: status === "inactive" ? false : form.isDefault });
                }}
                options={[
                  { value: "active", label: "启用" },
                  { value: "inactive", label: "停用" },
                ]}
              />
            </span>
          </label>
          <label className="flex items-end gap-2 pb-2">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-zinc-300"
              checked={form.isDefault}
              disabled={saving || form.status === "inactive"}
              onChange={(event) => setForm({ ...form, isDefault: event.target.checked })}
            />
            <span className="text-[12.5px] text-zinc-700">设为默认抬头</span>
            <span className="text-[11px] text-zinc-400">同一时刻仅一份</span>
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除公司抬头"
        description={
          deleteTarget
            ? `确认删除「${deleteTarget.name}」？${
                deleteTarget.isDefault ? "删除后会自动顺延下一条可用抬头为默认。" : ""
              }删除后不可恢复。`
            : ""
        }
        confirmLabel="删除"
        danger
        pending={deleting}
        onCancel={() => {
          if (!deleting) {
            setDeleteTarget(null);
          }
        }}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
