"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import {
  badge,
  btnBlue,
  btnGhost,
  cardTitle,
  emptyState,
  fieldLabel,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";

import { CategoryTree, type CategoryNode } from "../CategoryTree";
import { deleteCategory, moveCategory, saveCategory } from "../actions";

export interface CategoryRow extends CategoryNode {
  productCount: number;
}

const panel = "rounded-2xl border border-slate-200/60 bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]";
const TH = "whitespace-nowrap px-3 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-zinc-500";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
const rowAction =
  "inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-slate-100 hover:text-zinc-800 disabled:opacity-40";

export function CategoriesClient({
  categories,
  canWrite,
}: {
  categories: CategoryRow[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selectedParent, setSelectedParent] = useState("");
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<CategoryRow | null>(null);

  const children = useMemo(
    () =>
      categories
        .filter((category) => (category.parentId ?? "") === selectedParent)
        .sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)),
    [categories, selectedParent],
  );

  const parentName = selectedParent
    ? categories.find((category) => category.id === selectedParent)?.name ?? "未命名类别"
    : "所有类别";

  function openCreate() {
    setEditingId(null);
    setCode("");
    setName("");
    setParentId(selectedParent);
    setOpen(true);
  }

  function openEdit(row: CategoryRow) {
    setEditingId(row.id);
    setCode(row.code);
    setName(row.name);
    setParentId(row.parentId ?? "");
    setOpen(true);
  }

  function submit() {
    startTransition(async () => {
      const result = await saveCategory({
        id: editingId ?? undefined,
        code,
        name,
        parentId,
      });
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setOpen(false);
      router.refresh();
    });
  }

  function confirmDelete() {
    const target = deleteTarget;
    if (!target) return;
    startTransition(async () => {
      const result = await deleteCategory(target.id);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setDeleteTarget(null);
      router.refresh();
    });
  }

  function move(row: CategoryRow, direction: "up" | "down") {
    startTransition(async () => {
      const result = await moveCategory(row.id, direction);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      router.refresh();
    });
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={pageTitle}>产品类别设置</h1>
          <p className={pageSubtitle}>
            类别为租户级多级树，产品通过类别归类；删除前需先清空子类别与产品。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/crm/products" className={btnGhost}>
            返回产品档案
          </a>
          {canWrite ? (
            <button type="button" className={btnBlue} onClick={openCreate}>
              <Plus className="h-4 w-4" />
              新增类别
            </button>
          ) : null}
        </div>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className={`${panel} h-fit`}>
          <h2 className={`${cardTitle} mb-3 text-[13px]`}>类别树</h2>
          <CategoryTree
            categories={categories}
            selected={selectedParent}
            onSelect={setSelectedParent}
            rootLabel="产品类别"
            showCode={false}
          />
        </aside>

        <div className={panel}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className={`${cardTitle} text-[13px]`}>
              {parentName}
              <span className="ml-2 text-[11px] font-normal text-zinc-500">{children.length} 个直接下级</span>
            </h2>
          </div>

          {children.length === 0 ? (
            <div className={emptyState}>该类别下还没有子类别。</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06]">
                    <th className={TH}>排序</th>
                    <th className={TH}>类别代码</th>
                    <th className={TH}>类别名称</th>
                    <th className={TH}>产品数</th>
                    <th className={TH}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {children.map((row, index) => (
                    <tr key={row.id} className="border-b border-black/[0.04] last:border-0 hover:bg-slate-50/60">
                      <td className={TD}>{index + 1}</td>
                      <td className={TD}>{row.code}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-[12px] font-medium text-zinc-900">
                        {row.name}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={badge(row.productCount > 0 ? "blue" : "muted")}>
                          {row.productCount}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            className={rowAction}
                            title="上移"
                            disabled={!canWrite || pending || index === 0}
                            onClick={() => move(row, "up")}
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            className={rowAction}
                            title="下移"
                            disabled={!canWrite || pending || index === children.length - 1}
                            onClick={() => move(row, "down")}
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          {canWrite ? (
                            <>
                              <button
                                type="button"
                                className={rowAction}
                                title="编辑"
                                onClick={() => openEdit(row)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                className={`${rowAction} hover:bg-rose-50 hover:text-rose-600`}
                                title="删除"
                                onClick={() => setDeleteTarget(row)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <Modal
        open={open}
        title={editingId ? "编辑类别" : "新增类别"}
        description={editingId ? "调整名称或上级类别" : `上级：${parentName}`}
        wide={false}
        pending={pending}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        footer={
          <>
            <button type="button" className={btnGhost} disabled={pending} onClick={() => setOpen(false)}>
              取消
            </button>
            <button type="button" className={btnBlue} disabled={pending} onClick={submit}>
              {pending ? "保存中…" : "保存"}
            </button>
          </>
        }
      >
        <div className="grid gap-3.5">
          <label className="block">
            <span className={fieldLabel}>类别代码 *</span>
            <input className={input} value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
          <label className="block">
            <span className={fieldLabel}>类别名称 *</span>
            <input className={input} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="block">
            <span className={fieldLabel}>上级类别</span>
            <select
              className={`${input} appearance-none`}
              value={parentId}
              onChange={(event) => setParentId(event.target.value)}
            >
              <option value="">（根级）</option>
              {categories
                .filter((category) => category.id !== editingId)
                .map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.code} {category.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除类别"
        description={
          deleteTarget
            ? `确认删除「${deleteTarget.name}」？存在子类别或产品时会被阻止。`
            : undefined
        }
        confirmLabel="删除"
        danger
        pending={pending}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
