"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import {
  ChevronRightIcon,
  FileTextIcon,
  FolderIcon,
  LayersIcon,
} from "@/components/ui/icons";
import { Select } from "@/components/ui/select";
import {
  folderLabel,
  isFolderKey,
  isUploadableFolder,
  STANDARD_FOLDERS,
} from "@/lib/knowledge/folders";
import type {
  TreeFolder,
  TreeItem,
  WorkspaceTree as WorkspaceTreeData,
} from "@/lib/knowledge/workspace";

import { emptyTrashAction, searchTreeAction } from "../actions";

interface WorkspaceTreeProps {
  tree: WorkspaceTreeData;
}

const DOC_STATUS_LABEL: Record<string, string> = {
  parsed: "已解析",
  needs_ocr: "待 OCR",
  failed: "解析失败",
  revoked: "已撤回",
};

const CARD_STATUS_LABEL: Record<string, string> = {
  pending: "待确认",
  confirmed: "已确认",
  dropped: "已丢弃",
};

function statusDot(status: string): string {
  if (status === "parsed" || status === "confirmed") return "bg-emerald-500";
  if (status === "pending" || status === "needs_ocr") return "bg-amber-500";
  if (status === "failed") return "bg-rose-500";
  return "bg-zinc-400";
}

function itemStatusLabel(item: TreeItem): string {
  const table = item.kind === "card" ? CARD_STATUS_LABEL : DOC_STATUS_LABEL;
  return table[item.status] ?? item.status;
}

/** 左侧常驻目录：公司资料（共享） + 各一级产品类别 → 10 个标准目录 */
export function WorkspaceTree({ tree }: WorkspaceTreeProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  // 布局无法读取 searchParams：页签、选中项、搜索词与上传目标全部从 URL 派生，
  // 这样切换页签只替换右侧内容，目录本身不会重新查询。
  const tab = searchParams.get("tab") ?? "scout";
  const query = (searchParams.get("treeQ") ?? "").trim().slice(0, 60);
  const rawFolder = searchParams.get("treeFolder") ?? "";
  const folder = isFolderKey(rawFolder) ? rawFolder : "";
  const docId = searchParams.get("doc") ?? "";
  const cardId = searchParams.get("card") ?? "";
  const selected: { kind: "doc" | "card"; id: string } | null = docId
    ? { kind: "doc", id: docId }
    : cardId
      ? { kind: "card", id: cardId }
      : null;

  // 与卡片筛选的 category（业务分类文本）区分：上传目标的产品类别用 productCategory
  const categoryParam = searchParams.get("productCategory") ?? "";
  const folderParam = searchParams.get("folder") ?? "";
  // 与 resolveUploadTarget 的预填规则一致：回收站不能作为上传目标
  const target = isUploadableFolder(folderParam)
    ? { categoryId: categoryParam, folderKey: folderParam }
    : null;

  const [matches, setMatches] = useState<TreeItem[]>([]);
  const [searching, setSearching] = useState(false);
  const searchSeq = useRef(0);

  // 标题搜索：URL 里带 treeQ 时按需回服务端检索，不受目录 500 条上限影响
  useEffect(() => {
    if (!query) {
      searchSeq.current += 1;
      setMatches([]);
      setSearching(false);
      return;
    }
    const seq = searchSeq.current + 1;
    searchSeq.current = seq;
    setSearching(true);
    let cancelled = false;
    searchTreeAction(query, folder)
      .then((result) => {
        if (!cancelled && searchSeq.current === seq) {
          setMatches(result);
        }
      })
      .catch(() => {
        if (!cancelled && searchSeq.current === seq) {
          setMatches([]);
        }
      })
      .finally(() => {
        if (!cancelled && searchSeq.current === seq) {
          setSearching(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [query, folder]);

  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => ({
    "section:shared": true,
  }));
  /** 待二次确认清空的目录（按一级类别区分，公司资料用 shared） */
  const [emptyingFor, setEmptyingFor] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState("");
  const searchFormRef = useRef<HTMLFormElement>(null);

  const isOpen = (key: string, fallback = false) => expanded[key] ?? fallback;

  function toggle(key: string) {
    setExpanded((current) => ({ ...current, [key]: !current[key] }));
  }

  async function emptyTrash(categoryId: string | null) {
    const scopeKey = categoryId ?? "shared";
    if (emptyingFor !== scopeKey) {
      setEmptyingFor(scopeKey);
      return;
    }
    setEmptyingFor(null);
    setClearing(true);
    const result = await emptyTrashAction(categoryId);
    setClearing(false);
    setNotice(result.message);
    if (result.ok) {
      router.refresh();
    }
  }

  function itemRow(item: TreeItem, depth: number, keepQuery = false) {
    const active = selected?.kind === (item.kind === "card" ? "card" : "doc") && selected.id === item.id;
    const base =
      item.kind === "card"
        ? `/knowledge?tab=scout&card=${item.id}`
        : `/knowledge?tab=scout&doc=${item.id}`;
    const href = keepQuery && query
      ? `${base}&treeQ=${encodeURIComponent(query)}${folder ? `&treeFolder=${encodeURIComponent(folder)}` : ""}`
      : base;
    return (
      <Link
        key={`${item.kind}:${item.id}`}
        href={href}
        scroll={false}
        // 目录里可能有上百个条目，且都指向同一路由：关闭预取，避免远程链路下预取请求挤占带宽
        prefetch={false}
        title={`${item.title} · ${itemStatusLabel(item)}`}
        aria-current={active ? "true" : undefined}
        className={`flex items-center gap-2 rounded-lg py-1.5 pr-2 text-[12px] transition-colors ${
          active
            ? "bg-white text-zinc-900 ring-1 ring-black/5"
            : "text-zinc-600 hover:bg-white/70 hover:text-zinc-900"
        }`}
        style={{ paddingLeft: `${depth * 10 + 6}px` }}
      >
        {item.kind === "card" ? (
          <LayersIcon size={13} className="shrink-0 text-zinc-400" />
        ) : (
          <FileTextIcon size={13} className="shrink-0 text-zinc-400" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{item.title}</span>
          {item.location ? (
            <span className="block truncate text-[10px] text-zinc-400">{item.location}</span>
          ) : null}
        </span>
        <span className={`ml-2 h-1.5 w-1.5 shrink-0 rounded-full ${statusDot(item.status)}`} />
      </Link>
    );
  }

  /** 目录点击 = 预填上传目标：目录 + 归属（公司资料或一级产品类别） */
  function folderHref(folderKey: string, categoryId: string | null): string {
    const params = new URLSearchParams({ tab: "scout", folder: folderKey });
    if (categoryId) {
      params.set("productCategory", categoryId);
    }
    return `/knowledge?${params.toString()}`;
  }

  function isTargetFolder(folderKey: string, categoryId: string | null): boolean {
    return (
      target !== null &&
      target.folderKey === folderKey &&
      (target.categoryId ?? "") === (categoryId ?? "")
    );
  }

  function folderBlock(
    folder: TreeFolder,
    depth: number,
    keyPrefix: string,
    categoryId: string | null,
  ) {
    const key = `${keyPrefix}:${folder.key}`;
    const open = isOpen(key);
    const hasItems = folder.items.length > 0;
    const active = isTargetFolder(folder.key, categoryId);
    return (
      <div key={key}>
        <div
          className={`flex items-center gap-1 rounded-lg pr-2 transition-colors ${
            active ? "bg-white ring-1 ring-black/5" : ""
          }`}
          style={{ paddingLeft: `${depth * 10 + 6}px` }}
        >
          <button
            type="button"
            onClick={() => hasItems && toggle(key)}
            aria-expanded={hasItems ? open : undefined}
            aria-label={`展开 ${folder.label}`}
            tabIndex={hasItems ? 0 : -1}
            className={`flex h-6 w-4 shrink-0 items-center justify-center rounded ${
              hasItems ? "text-zinc-400 hover:text-zinc-700" : "invisible"
            }`}
          >
            <ChevronRightIcon
              size={12}
              className={`transition-transform ${open ? "rotate-90" : ""}`}
            />
          </button>
          <Link
            href={folderHref(folder.key, categoryId)}
            scroll={false}
            // 目录节点只切换上传目标（同为 /knowledge），无需预取整页
            prefetch={false}
            aria-current={active ? "true" : undefined}
            title={`上传到 ${folder.label}`}
            className={`flex min-w-0 flex-1 items-center gap-1.5 py-1 text-[12px] transition-colors ${
              active
                ? "font-medium text-zinc-900"
                : "text-zinc-600 hover:text-zinc-900"
            }`}
          >
            <FolderIcon size={13} className="shrink-0 text-zinc-400" />
            <span className="truncate">{folder.label}</span>
            <span className="ml-auto shrink-0 text-[10px] tabular-nums text-zinc-400">
              {folder.items.length}
            </span>
          </Link>
        </div>
        {open && hasItems ? (
          <>
            {folder.items.map((item) => itemRow(item, depth + 1))}
            {folder.key === "99-trash" ? (
              <div
                className="flex justify-end pr-1"
                style={{ paddingLeft: `${(depth + 1) * 10 + 6}px` }}
              >
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void emptyTrash(categoryId)}
                  className="rounded-md px-1 py-0.5 text-[10px] text-zinc-400 transition-colors hover:text-zinc-700 disabled:opacity-50"
                >
                  {clearing
                    ? "清空中…"
                    : emptyingFor === (categoryId ?? "shared")
                      ? "确认清空"
                      : "清空回收站"}
                </button>
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    );
  }

  function sectionHead(key: string, label: string, count: number) {
    const open = isOpen(key);
    return (
      <button
        type="button"
        onClick={() => toggle(key)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[12px] font-semibold text-zinc-700 transition-colors hover:bg-white/70"
      >
        <ChevronRightIcon
          size={14}
          className={`shrink-0 text-zinc-400 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span className="truncate">{label}</span>
        <span className="ml-auto shrink-0 text-[10px] font-normal tabular-nums text-zinc-400">
          {count}
        </span>
      </button>
    );
  }

  return (
    <aside
      aria-label="知识库目录"
      className="min-w-0 max-h-[360px] overflow-y-auto rounded-2xl border border-hairline bg-transparent p-2 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)]"
    >
      <p className="px-2 pb-1 pt-1 text-[11px] font-medium text-zinc-500">知识库目录</p>

      <form ref={searchFormRef} action="/knowledge" method="get" className="px-1 pb-2">
        <input type="hidden" name="tab" value={tab} />
        {/* key 只用于 URL 变化后重置非受控值，必须加前缀：
            搜索词与目录同时为空时若都用空串作 key，React 会判为重复 key */}
        <input
          key={`tree-q:${query}`}
          name="treeQ"
          defaultValue={query}
          maxLength={60}
          placeholder="搜索标题…"
          aria-label="搜索知识库标题"
          className="ui-control ui-control-sm h-auto w-full py-1"
        />
        <Select
          key={`tree-folder:${folder}`}
          className="mt-1.5 w-full"
          name="treeFolder"
          defaultValue={folder}
          aria-label="限定搜索目录"
          onValueChange={() => searchFormRef.current?.requestSubmit()}
          options={[
            { value: "", label: "全部目录" },
            ...STANDARD_FOLDERS.map((item) => ({ value: item.key, label: item.label })),
          ]}
        />
      </form>

      {query ? (
        <div className="mb-2 rounded-xl border border-black/[0.05] bg-white/80 p-1">
          <p className="px-1.5 py-1 text-[11px] text-zinc-500">
            搜索「{query}」 · {folder ? folderLabel(folder) : "全部目录"} ·{" "}
            {searching ? "搜索中…" : `${matches.length} 条`}
          </p>
          {!searching && matches.length === 0 ? (
            <p className="px-1.5 pb-1 text-[11px] text-zinc-400">没有匹配的知识卡或文档</p>
          ) : (
            matches.map((item) => itemRow(item, 1, true))
          )}
          <Link
            href={`/knowledge?tab=${tab}${folder ? `&treeFolder=${encodeURIComponent(folder)}` : ""}`}
            scroll={false}
            className="block px-1.5 py-1 text-[11px] text-zinc-400 transition-colors hover:text-zinc-700"
          >
            清除搜索
          </Link>
        </div>
      ) : null}

      {tree.sections.map((section) => {
        const sectionKey = `section:${section.key}`;
        const sectionCount = section.folders.reduce((sum, folder) => sum + folder.items.length, 0);
        return (
          <div key={section.key}>
            {sectionHead(sectionKey, section.name, sectionCount)}
            {isOpen(sectionKey) ? (
              <div className="mb-1">
                {section.folders.map((folder) =>
                  folderBlock(folder, 2, sectionKey, section.categoryId),
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      {tree.totals.truncated ? (
        <p className="px-2 pt-1 text-[10px] leading-relaxed text-zinc-400">
          条目较多，目录仅显示最近 500 条；用上方搜索可定位更早的内容
        </p>
      ) : null}

      {notice ? (
        <p role="status" className="px-2 py-1 text-[11px] text-zinc-500">
          {notice}
        </p>
      ) : null}
    </aside>
  );
}
