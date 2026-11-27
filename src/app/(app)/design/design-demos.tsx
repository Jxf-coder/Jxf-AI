"use client";

import { useState } from "react";

import { EmptyState } from "@/components/knowledge/EmptyState";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/drawer";
import { Modal } from "@/components/ui/modal";
import { NoticeBar } from "@/components/ui/notice-bar";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableHeader } from "@/components/ui/table";
import { TableSkeleton } from "@/components/ui/table-skeleton";

const cell = "px-3 py-2 text-[12px] text-zinc-700";

/** /design 的交互组件样张：只展示真实组件的默认态，不承载业务数据 */
export function DesignDemos() {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [switchOn, setSwitchOn] = useState(true);
  const [notice, setNotice] = useState(true);
  const [collapseOpen, setCollapseOpen] = useState(true);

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
