"use client";

import { useEffect, useState } from "react";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible";
import { ColumnResizeTable } from "@/components/ui/column-resize-table";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Modal } from "@/components/ui/modal";
import { NoticeBar } from "@/components/ui/notice-bar";
import { Pagination } from "@/components/ui/pagination";
import { RowActionMenu } from "@/components/ui/row-action-menu";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableHeader } from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";
import { Tabs } from "@/components/ui/tabs";
import { useColumnResize, useColumnViewport } from "@/components/ui/use-column-resize";

const cell = "px-3 py-2 text-[12px] text-zinc-700";

/** /design 专用列宽存储键：只用于演示拖拽持久化，不写任何业务列配置 */
const DEMO_COLUMN_STORAGE_KEY = "design_column_resize_demo";

const DEMO_COLUMN_DEFS = [
  { key: "code", label: "编号", width: 160 },
  { key: "name", label: "客户名称", width: 240 },
  { key: "amount", label: "金额", width: 140 },
] as const;

type DemoColumnKey = (typeof DEMO_COLUMN_DEFS)[number]["key"];
type DemoSettings = { key: DemoColumnKey; label: string; width: number; visible: boolean };

const DEMO_ROWS: { code: string; name: string; amount: string }[] = [
  { code: "C-1001", name: "华强进出口", amount: "128,400.00" },
  { code: "C-1002", name: "明远涂料", amount: "86,200.00" },
  { code: "C-1003", name: "海岸油墨", amount: "42,000.00" },
];

function defaultSettings(): DemoSettings[] {
  return DEMO_COLUMN_DEFS.map((item) => ({ key: item.key, label: item.label, width: item.width, visible: true }));
}

function loadSettings(): DemoSettings[] {
  const base = defaultSettings();
  if (typeof window === "undefined") {
    return base;
  }
  try {
    const raw = window.localStorage.getItem(DEMO_COLUMN_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<Record<DemoColumnKey, number>>;
    return base.map((item) => ({
      ...item,
      width: typeof parsed[item.key] === "number" ? Math.min(Math.max(parsed[item.key] as number, 80), 520) : item.width,
    }));
  } catch {
    return base;
  }
}

/** ColumnResizeTable 演示：样例列 + 演示存储键，验证拖拽与持久化真实可用 */
function ColumnResizeDemo() {
  const [settings, setSettings] = useState<DemoSettings[]>(defaultSettings);
  const viewport = useColumnViewport<HTMLDivElement>();
  const onResize = useColumnResize<DemoColumnKey, DemoSettings>(
    settings,
    setSettings,
    (_key, width) => Math.min(Math.max(width, 80), 520),
    { cascade: true },
  );

  useEffect(() => {
    setSettings(loadSettings());
  }, []);

  useEffect(() => {
    const widths = Object.fromEntries(settings.map((item) => [item.key, item.width]));
    window.localStorage.setItem(DEMO_COLUMN_STORAGE_KEY, JSON.stringify(widths));
  }, [settings]);

  return (
    <div className="rounded-xl border border-hairline p-3">
      <p className="mb-1 text-[11px] font-semibold text-zinc-600">ColumnResizeTable（样例列）</p>
      <p className="mb-2 text-[11px] text-zinc-400">
        拖动表头分隔线调宽；列宽仅写入演示键 <code>{DEMO_COLUMN_STORAGE_KEY}</code>，不触碰业务列配置。
      </p>
      <ColumnResizeTable<DemoColumnKey, { code: string; name: string; amount: string }>
        columns={settings}
        rows={DEMO_ROWS}
        rowKey={(row) => row.code}
        renderCell={(row, column) => (
          <span className={column.key === "amount" ? `${cell} tabular-nums` : cell}>{row[column.key]}</span>
        )}
        onResize={onResize}
        viewportRef={viewport.ref}
        action={{
          width: 96,
          label: "操作",
          render: () => <span className="text-[12px] text-apple-blue">查看</span>,
        }}
      />
    </div>
  );
}

/** /design 的交互组件样张：只展示真实组件的默认态，不承载业务数据 */
export function DesignDemos() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [switchOn, setSwitchOn] = useState(true);
  const [notice, setNotice] = useState(true);
  const [collapseOpen, setCollapseOpen] = useState(true);
  const [demoTab, setDemoTab] = useState("profile");
  const [rowMenu, setRowMenu] = useState<{
    top: number;
    left: number;
    variant: "compact" | "account";
  } | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={() => setConfirmOpen(true)}>
          打开 ConfirmDialog
        </Button>
        <Button variant="secondary" onClick={() => setModalOpen(true)}>
          打开 Modal
        </Button>
        <Button variant="ghost" onClick={() => setDrawerOpen(true)}>
          打开 Drawer
        </Button>
        <Button variant="danger">危险操作</Button>
        <Switch checked={switchOn} onChange={setSwitchOn} label="开关样张" />
      </div>

      {notice ? (
        <NoticeBar kind="info" onClose={() => setNotice(false)}>
          提示条：全局唯一 NoticeBar（info / error + 关闭）。
        </NoticeBar>
      ) : (
        <Button variant="ghost" onClick={() => setNotice(true)}>
          重新显示 NoticeBar
        </Button>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">Alert · banner</p>
          <Alert tone="info" className="mt-2">
            页面级持久提示：需要用户阅读时使用，不代替 Toast 的动作回执。
          </Alert>
        </div>
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">Alert · inline</p>
          <Alert tone="error" variant="inline" className="mt-2 mb-0">
            表单级错误说明：与 Toast（瞬时）生命周期不同。
          </Alert>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">SkeletonGroup + Skeleton</p>
          <SkeletonGroup label="骨架样张" className="mt-2 space-y-2">
            <Skeleton className="h-3 w-2/3 rounded-full bg-black/[0.06]" />
            <Skeleton className="h-3 w-1/3 rounded-full bg-black/[0.04]" />
          </SkeletonGroup>
        </div>
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">EmptyState</p>
          <EmptyState className="mt-2">暂无数据时使用统一空态。</EmptyState>
        </div>
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">Badge</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Badge>中性</Badge>
            <Badge tone="ok">已完成</Badge>
            <Badge tone="error">失败</Badge>
            <Badge tone="accent">主邮箱</Badge>
            <Badge className="level-l1">老板</Badge>
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">Tabs · subnav</p>
          <Tabs
            ariaLabel="Tabs 下划线样张"
            value={demoTab}
            onValueChange={setDemoTab}
            items={[
              { key: "profile", label: "档案" },
              { key: "interactions", label: "联系记录" },
              { key: "quotes", label: "报价历史", hint: "新" },
            ]}
          />
        </div>
        <div className="rounded-xl border border-hairline p-3">
          <p className="text-[11px] font-semibold text-zinc-600">Tabs · perm</p>
          <Tabs
            variant="perm"
            ariaLabel="Tabs 胶囊样张"
            className="mt-2"
            value="tree"
            items={[
              { key: "tree", label: "组织架构", href: "/admin/organization" },
              { key: "members", label: "员工管理", href: "/admin/organization?tab=members" },
            ]}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-hairline">
        <p className="border-b border-hairline px-3 py-2 text-[11px] font-semibold text-zinc-600">
          Table / TableHeader / TableBody（Grid 结构）
        </p>
        <Table>
          <div className="px-3">
            <TableHeader columns="1fr 2fr">
              <span className="px-3 py-2 text-[10.5px] uppercase tracking-[0.08em] text-zinc-400">字段</span>
              <span className="px-3 py-2 text-[10.5px] uppercase tracking-[0.08em] text-zinc-400">值</span>
            </TableHeader>
            <TableBody>
              <li className="grid grid-cols-[1fr_2fr]">
                <span className={cell}>客户名称</span>
                <span className={cell}>华强进出口</span>
              </li>
            </TableBody>
          </div>
        </Table>
      </div>

      <ColumnResizeDemo />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-hairline p-3">
          <p className="mb-2 text-[11px] font-semibold text-zinc-600">TableSkeleton</p>
          <TableSkeleton rows={3} columns={3} label="表格骨架样张" />
        </div>
        <div className="rounded-xl border border-hairline p-3">
          <p className="mb-2 text-[11px] font-semibold text-zinc-600">Pagination（summary）</p>
          <Pagination page={2} pageCount={5} summary="共 48 条" bordered onPrev={() => {}} onNext={() => {}} />
        </div>
      </div>

      <CollapsibleSection
        open={collapseOpen}
        onToggle={() => setCollapseOpen((current) => !current)}
        title="CollapsibleSection 样张"
        description="详情页分组"
      >
        <p className="text-[12px] text-zinc-500">可折叠区块的展开态。</p>
      </CollapsibleSection>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-hairline p-3">
          <p className="mb-2 text-[11px] font-semibold text-zinc-600">RowActionMenu · compact</p>
          <Button
            variant="secondary"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setRowMenu({ top: rect.bottom + 6, left: rect.left, variant: "compact" });
            }}
          >
            打开 RowActionMenu（compact）
          </Button>
        </div>
        <div className="rounded-xl border border-hairline p-3">
          <p className="mb-2 text-[11px] font-semibold text-zinc-600">RowActionMenu · account</p>
          <Button
            variant="secondary"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setRowMenu({ top: rect.bottom + 6, left: rect.left, variant: "account" });
            }}
          >
            打开 RowActionMenu（account）
          </Button>
        </div>
      </div>

      {rowMenu ? (
        <RowActionMenu
          top={rowMenu.top}
          left={rowMenu.left}
          variant={rowMenu.variant}
          width={rowMenu.variant === "compact" ? 160 : undefined}
          items={[
            { key: "view", label: "查看详情", onSelect: () => setRowMenu(null) },
            { key: "copy", label: "复制编号", onSelect: () => setRowMenu(null) },
            { key: "archive", label: "归档", tone: "danger", onSelect: () => setRowMenu(null) },
          ]}
          onClose={() => setRowMenu(null)}
        />
      ) : null}

      {confirmOpen ? (
        <ConfirmDialog
          open
          title="确认样张"
          description="ConfirmDialog 的默认取消（ghost）与危险确认（danger）样式。"
          danger
          onConfirm={() => setConfirmOpen(false)}
          onCancel={() => setConfirmOpen(false)}
        />
      ) : null}

      <Modal
        open={modalOpen}
        title="Modal 样张"
        description="表单类弹层，底栏固定操作"
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              取消
            </Button>
            <Button onClick={() => setModalOpen(false)}>保存</Button>
          </>
        }
      >
        <p className="text-[13px] text-zinc-600">内容区独立滚动，长表单不会被底栏挤压。</p>
      </Modal>

      {drawerOpen ? (
        <Drawer
          title="Drawer 样张"
          description="右侧抽屉，标题 + 内容 + 底栏"
          size="md"
          onClose={() => setDrawerOpen(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDrawerOpen(false)}>
                关闭
              </Button>
              <Button onClick={() => setDrawerOpen(false)}>确定</Button>
            </>
          }
        >
          <p className="text-[13px] text-zinc-600">抽屉内容区独立滚动；Esc / 遮罩关闭。</p>
        </Drawer>
      ) : null}
    </div>
  );
}
