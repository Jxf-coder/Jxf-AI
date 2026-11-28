"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { ArrowDown, ArrowUp, ArrowUpDown, Pencil, Plus, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { EmptyState } from "@/components/knowledge/EmptyState";
import {
  badge,
  btnBlue,
  btnGhost,
  cardTitle,
  fieldLabel,
  input,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";
import { tableStickyTd, tableStickyTh } from "@/components/knowledge/tokens";

import { CategoryTree, type CategoryNode } from "../CategoryTree";
import { deleteCategory, moveCategory, reorderCategories, saveCategory } from "../actions";

export interface CategoryRow extends CategoryNode {
  productCount: number;
}

const panel = "min-w-0 rounded-2xl border border-hairline bg-white p-4 shadow-card sm:p-5";
const TH =
  "whitespace-nowrap px-3 py-2.5 text-left text-[10.5px] font-semibold uppercase tracking-[0.08em] text-zinc-400";
const TD = "whitespace-nowrap px-3 py-2.5 text-[12px] text-zinc-700 tabular-nums";
/** 右侧固定操作列：与行悬停同底色，发丝内阴影分隔 */
const STICKY_HEAD = `${TH} ${tableStickyTh}`;
const STICKY_CELL =
  `${tableStickyTd} px-3 py-2.5`;
const rowAction =
  "inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-800 disabled:opacity-40";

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
  const [shortCode, setShortCode] = useState("");
  const [parentId, setParentId] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<CategoryRow | null>(null);
  const [reorderMode, setReorderMode] = useState(false);
  const [draftOrder, setDraftOrder] = useState<string[]>([]);

  const children = useMemo(
    () =>
      categories
        .filter((category) => (category.parentId ?? "") === selectedParent)
        .sort((a, b) => a.sort - b.sort || a.code.localeCompare(b.code)),
    [categories, selectedParent],
  );

  /** 切换父级时退出排序模式，避免草稿顺序串到别的层级 */
  useEffect(() => {
    setReorderMode(false);
    setDraftOrder([]);
  }, [selectedParent]);

  const displayRows = useMemo(() => {
    if (!reorderMode) {
      return children;
    }
    const byId = new Map(children.map((category) => [category.id, category]));
    const ordered = draftOrder
      .map((id) => byId.get(id))
      .filter((row): row is CategoryRow => Boolean(row));
    return ordered.length === children.length ? ordered : children;
  }, [reorderMode, draftOrder, children]);

  const isAllView = selectedParent === "";

  /**
   * 「所有类别」视图：整棵树拍平展示（父在前、子在后），并保留层级深度。
   * 之前这里只列根级类别，导致新建的子类别在主列表里看不到、也无法编辑删除。
   */
  const flattened = useMemo(() => {
    const byParent = new Map<string, CategoryRow[]>();
    for (const category of categories) {
      const key = category.parentId ?? "";
      const bucket = byParent.get(key);
      if (bucket) {
        bucket.push(category);
      } else {
        byParent.set(key, [category]);
      }
    }
    const compare = (a: CategoryRow, b: CategoryRow) =>
      a.sort - b.sort || a.code.localeCompare(b.code);
    for (const bucket of byParent.values()) {
      bucket.sort(compare);
    }
    const rows: { row: CategoryRow; depth: number }[] = [];
    const visited = new Set<string>();
    const walk = (parentId: string, depth: number) => {
      for (const row of byParent.get(parentId) ?? []) {
        visited.add(row.id);
        rows.push({ row, depth });
        walk(row.id, depth + 1);
      }
    };
    walk("", 0);
    for (const category of categories) {
      if (!visited.has(category.id)) {
        rows.push({ row: category, depth: 0 });
      }
    }
    return rows;
  }, [categories]);

  const rows = isAllView ? flattened : displayRows.map((row) => ({ row, depth: 0 }));

  /** 编辑时不允许把上级指向自己或自己的后代，避免形成环 */
  const blockedParentIds = useMemo(() => {
    const blocked = new Set<string>();
    if (!editingId) {
      return blocked;
    }
    blocked.add(editingId);
    let changed = true;
    while (changed) {
      changed = false;
      for (const category of categories) {
        if (category.parentId && blocked.has(category.parentId) && !blocked.has(category.id)) {
          blocked.add(category.id);
          changed = true;
        }
      }
    }
    return blocked;
  }, [categories, editingId]);

  const parentName = selectedParent
    ? categories.find((category) => category.id === selectedParent)?.name ?? "未命名类别"
    : "所有类别";

  function openCreate() {
    setEditingId(null);
    setCode("");
    setName("");
    setShortCode("");
    setParentId(selectedParent);
    setOpen(true);
  }

  function openEdit(row: CategoryRow) {
    setEditingId(row.id);
    setCode(row.code);
    setName(row.name);
    setShortCode(row.shortCode ?? "");
    setParentId(row.parentId ?? "");
    setOpen(true);
  }

  function submit() {
    startTransition(async () => {
      const result = await saveCategory({
        id: editingId ?? undefined,
        code,
        name,
        shortCode,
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

  function enterReorder() {
    setDraftOrder(children.map((row) => row.id));
    setReorderMode(true);
  }

  function moveDraft(index: number, direction: "up" | "down") {
    const target = direction === "up" ? index - 1 : index + 1;
    setDraftOrder((current) => {
      if (target < 0 || target >= current.length) {
        return current;
      }
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function saveReorder() {
    startTransition(async () => {
      const result = await reorderCategories(selectedParent, draftOrder);
      if (!result.ok) {
        toast(result.message, "error");
        return;
      }
      toast(result.message);
      setReorderMode(false);
      setDraftOrder([]);
      router.refresh();
    });
  }

  return (
    <section className={pageWrap}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className={pageTitle}>产品类别设置</h1>
          <p className={pageSubtitle}>
            类别是租户级共享主数据，L2 及以上可维护；删除前需先清空子类别与产品。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a href="/crm/products" className={btnGhost}>
            返回产品档案
          </a>
          {canWrite && reorderMode ? (
            <>
              <button type="button" className={btnGhost} disabled={pending} onClick={() => setReorderMode(false)}>
                取消排序
              </button>
              <button type="button" className={btnBlue} disabled={pending} onClick={saveReorder}>
                {pending ? "保存中…" : "保存顺序"}
              </button>
            </>
          ) : null}
          {canWrite && !reorderMode && !isAllView && children.length > 1 ? (
            <button type="button" className={btnGhost} onClick={enterReorder}>
              <ArrowUpDown className="h-4 w-4" />
              调整顺序
            </button>
          ) : null}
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
              <span className="ml-2 text-[11px] font-normal tabular-nums text-zinc-500">
                {isAllView ? `共 ${rows.length} 个类别（含子类）` : `${children.length} 个直接下级`}
              </span>
            </h2>
            {reorderMode ? (
              <span className="text-[11px] text-amber-600">排序为草稿状态，点击「保存顺序」后生效</span>
            ) : null}
          </div>

          {rows.length === 0 ? (
            <EmptyState>该类别下还没有子类别。</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse">
                <thead>
                  <tr className="border-b border-black/[0.06]">
                    <th className={TH}>排序</th>
                    <th className={TH}>类别代码</th>
                    <th className={TH}>类别名称</th>
                    <th className={TH}>类别简码</th>
                    <th className={TH}>产品数</th>
                    <th className={STICKY_HEAD}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ row, depth }, index) => (
                    <tr
                      key={row.id}
                      className={`group border-b border-black/[0.04] last:border-0 transition-colors ${
                        reorderMode ? "bg-amber-50/40" : "hover:bg-apple-hover-tint"
                      }`}
                    >
                      <td className={TD}>{index + 1}</td>
                      <td className={TD}>{row.code}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-[12px] font-medium text-zinc-900">
                        <span
                          className="inline-flex items-center gap-1.5"
                          style={{ paddingLeft: `${depth * 14}px` }}
                          title={
                            depth > 0
                              ? `${categories.find((item) => item.id === row.parentId)?.name ?? "上级"} / ${row.name}`
                              : row.name
                          }
                        >
                          {depth > 0 ? <span className="text-zinc-300" aria-hidden>└</span> : null}
                          {row.name}
                          {depth > 0 ? (
                            <span className="rounded-full bg-apple-canvas px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">
                              子类
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td className={TD}>{row.shortCode || "—"}</td>
                      <td className="px-3 py-2.5">
                        <span className={badge(row.productCount > 0 ? "blue" : "muted")}>
                          {row.productCount}
                        </span>
                      </td>
                      <td className={STICKY_CELL}>
                        <div className="flex items-center justify-end gap-1">
                          {reorderMode ? (
                            <>
                              <button
                                type="button"
                                className={rowAction}
                                title="上移"
                                disabled={pending || index === 0}
                                onClick={() => moveDraft(index, "up")}
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                className={rowAction}
                                title="下移"
                                disabled={pending || index === displayRows.length - 1}
                                onClick={() => moveDraft(index, "down")}
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </button>
                            </>
                          ) : (
                            <>
                              {!isAllView ? (
                                <>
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
                                    disabled={!canWrite || pending || index === displayRows.length - 1}
                                    onClick={() => move(row, "down")}
                                  >
                                    <ArrowDown className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              ) : null}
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
                            </>
                          )}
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
            <span className={fieldLabel}>类别简码</span>
            <input
              className={input}
              value={shortCode}
              maxLength={40}
              onChange={(event) => setShortCode(event.target.value)}
              placeholder="用于列表紧凑展示，可留空"
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>上级类别</span>
            <Select
              field
              value={parentId}
              onValueChange={setParentId}
              options={[
                { value: "", label: "（根级）" },
                ...flattened
                  .filter(({ row }) => !blockedParentIds.has(row.id))
                  .map(({ row, depth }) => ({
                    value: row.id,
                    label: `${"— ".repeat(depth)}${row.code} ${row.name}`,
                  })),
              ]}
            />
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
