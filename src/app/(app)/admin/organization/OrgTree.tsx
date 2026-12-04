"use client";

import { useEffect, useMemo, useState } from "react";
import type { DragEvent, ReactNode } from "react";
import Link from "next/link";

import { usePermission } from "@/components/permissions/usePermission";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toast";

import {
  checkMemberBlockers,
  deleteDepartment,
  moveMember,
  previewMemberMove,
  removeMember,
  reorderDepartments,
  requestMemberRemoval,
  type MemberMoveImpact,
} from "./actions";

export interface OrgDepartment {
  id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
}

export interface OrgMember {
  id: string;
  user_id: string;
  department_id: string;
  access_level: "L1" | "L2" | "L3";
  title: string;
  email: string | null;
  phone: string | null;
  name: string | null;
}

type DragItem =
  | { kind: "department"; id: string; name: string; parentId: string | null }
  | { kind: "member"; id: string; name: string; departmentId: string };

interface PendingMove {
  membershipId: string;
  memberName: string;
  fromName: string;
  toId: string;
  toName: string;
}

interface PendingRemoval {
  membershipId: string;
  memberName: string;
}

interface PendingHandover {
  membershipId: string;
  memberName: string;
  groups: Array<{ assetType: string; label: string; count: number }>;
}

/** 客户、报价、合同、寄样与提醒只能交接给同部门成员；与服务端校验保持一致，仅用于收窄下拉候选 */
const DEPARTMENT_BOUND_ASSET_TYPES = new Set([
  "crm_account",
  "quote",
  "contract",
  "sample_shipment",
  "reminder",
]);

interface PendingDepartmentDelete {
  departmentId: string;
  departmentName: string;
}

/** 树形渲染防爆：默认最多渲染 4 层，超深层级需手动展开 */
const MAX_TREE_DEPTH = 4;
/** 单次渲染的部门总量上限，防止极端数据量导致 DOM 过载 */
const MAX_DEPARTMENTS = 400;
/** 单个部门默认展示的成员上限 */
const MAX_MEMBERS_PER_DEPARTMENT = 50;

function LevelBadge({ level }: { level: "L1" | "L2" | "L3" }) {
  return (
    <Badge className={`level-${level.toLowerCase()}`}>{level === "L1" ? "老板" : level}</Badge>
  );
}

export function OrgTree({
  departments,
  members,
}: {
  departments: OrgDepartment[];
  members: OrgMember[];
}) {
  const { can, check } = usePermission();
  const canManageOrg = can("org:manage");
  const canManageMembers = can("member:manage");
  const canOpenProfiles = can("member:view", "DEPT_TREE");
  const readOnlyReason = check("org:manage").reason || check("member:manage").reason;

  const [dragging, setDragging] = useState<DragItem | null>(null);
  const [hoverDepartmentId, setHoverDepartmentId] = useState<string | null>(null);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [pendingHandover, setPendingHandover] = useState<PendingHandover | null>(null);
  const [handoverTargets, setHandoverTargets] = useState<Record<string, string>>({});
  const [pendingDepartmentDelete, setPendingDepartmentDelete] =
    useState<PendingDepartmentDelete | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [expandedDeepIds, setExpandedDeepIds] = useState<ReadonlySet<string>>(new Set());

  /** 移动成员前的影响预览：打开确认框时按真实数据计算，只读 */
  const [moveImpact, setMoveImpact] = useState<MemberMoveImpact | null>(null);
  const [moveImpactError, setMoveImpactError] = useState<string | null>(null);
  const [moveImpactLoading, setMoveImpactLoading] = useState(false);

  useEffect(() => {
    if (!pendingMove) {
      setMoveImpact(null);
      setMoveImpactError(null);
      setMoveImpactLoading(false);
      return;
    }
    let cancelled = false;
    setMoveImpact(null);
    setMoveImpactError(null);
    setMoveImpactLoading(true);
    void (async () => {
      const result = await previewMemberMove(pendingMove.membershipId, pendingMove.toId);
      if (cancelled) {
        return;
      }
      if (result.ok) {
        setMoveImpact(result.impact);
      } else {
        setMoveImpactError(result.message);
      }
      setMoveImpactLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [pendingMove]);

  const departmentNames = useMemo(
    () => new Map(departments.map((department) => [department.id, department.name])),
    [departments],
  );

  const handoverRecipientOptions = useMemo(() => {
    const leaving = pendingHandover
      ? members.find((member) => member.id === pendingHandover.membershipId)
      : null;
    const seen = new Set<string>();
    const seenSameDepartment = new Set<string>();
    const all: Array<{ value: string; label: string }> = [];
    const sameDepartment: Array<{ value: string; label: string }> = [];
    for (const member of members) {
      if (member.id === pendingHandover?.membershipId) {
        continue;
      }
      const option = {
        value: member.user_id,
        label: `${member.name || member.phone || "未命名成员"} · ${
          departmentNames.get(member.department_id) ?? "未知部门"
        }`,
      };
      if (!seen.has(member.user_id)) {
        seen.add(member.user_id);
        all.push(option);
      }
      if (
        leaving &&
        member.department_id === leaving.department_id &&
        !seenSameDepartment.has(member.user_id)
      ) {
        seenSameDepartment.add(member.user_id);
        sameDepartment.push(option);
      }
    }
    return { all, sameDepartment };
  }, [members, departmentNames, pendingHandover]);

  const childrenOf = useMemo(() => {
    const map = new Map<string | null, OrgDepartment[]>();
    for (const department of departments) {
      const key = department.parent_id;
      const bucket = map.get(key);
      if (bucket) {
        bucket.push(department);
      } else {
        map.set(key, [department]);
      }
    }
    return map;
  }, [departments]);

  const membersOf = useMemo(() => {
    const map = new Map<string, OrgMember[]>();
    for (const member of members) {
      const bucket = map.get(member.department_id);
      if (bucket) {
        bucket.push(member);
      } else {
        map.set(member.department_id, [member]);
      }
    }
    return map;
  }, [members]);

  const departmentIds = useMemo(
    () => new Set(departments.map((department) => department.id)),
    [departments],
  );

  const roots = useMemo(
    () =>
      departments.filter(
        (department) =>
          department.parent_id === null || !departmentIds.has(department.parent_id),
      ),
    [departments, departmentIds],
  );

  function handleDragOver(event: DragEvent<HTMLElement>, departmentId: string) {
    if (!dragging) {
      return;
    }
    if (dragging.kind === "department" ? !canManageOrg : !canManageMembers) {
      return;
    }
    if (dragging.kind === "department" && dragging.id === departmentId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (hoverDepartmentId !== departmentId) {
      setHoverDepartmentId(departmentId);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLElement>, departmentId: string) {
    if (hoverDepartmentId !== departmentId) {
      return;
    }
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) {
      return;
    }
    setHoverDepartmentId(null);
  }

  function handleDrop(event: DragEvent<HTMLElement>, target: OrgDepartment) {
    event.preventDefault();
    event.stopPropagation();
    setHoverDepartmentId(null);

    const item = dragging;
    setDragging(null);

    if (!item) {
      return;
    }
    if (item.kind === "department" ? !canManageOrg : !canManageMembers) {
      return;
    }

    if (item.kind === "member") {
      if (item.departmentId === target.id) {
        toast(`「${item.name}」已经在「${target.name}」，无需移动`, "info");
        return;
      }
      // 跨部门属于高风险操作：先弹确认框，防止拖拽误触
      setPendingMove({
        membershipId: item.id,
        memberName: item.name,
        fromName: departmentNames.get(item.departmentId) ?? "原部门",
        toId: target.id,
        toName: target.name,
      });
      return;
    }

    if (item.id === target.id) {
      return;
    }
    if (item.parentId !== target.parent_id) {
      toast("只能在同一上级部门下拖动排序", "error");
      return;
    }

    setIsPending(true);
    void (async () => {
      try {
        const result = await reorderDepartments(item.id, target.id);
        if (result.ok) {
          toast(`已将「${item.name}」移到「${target.name}」前方`, "success");
        } else {
          toast(result.message, "error");
        }
      } finally {
        setIsPending(false);
      }
    })();
  }

  function confirmMove() {
    if (!pendingMove || isPending) {
      return;
    }
    const move = pendingMove;
    setIsPending(true);
    void (async () => {
      try {
        const result = await moveMember(move.membershipId, move.toId);
        if (result.ok) {
          toast(`已将「${move.memberName}」从「${move.fromName}」调整到「${move.toName}」`, "success");
        } else {
          toast(result.message, "error");
        }
      } finally {
        setPendingMove(null);
        setIsPending(false);
      }
    })();
  }

  /** 移出前先预检：有资产走交接审批；有运行中工作则先改派 */
  function handleRemovalRequest(membershipId: string, memberName: string) {
    if (isPending || !canManageMembers) {
      return;
    }
    setIsPending(true);
    void (async () => {
      try {
        const result = await checkMemberBlockers(membershipId);
        if (!result.ok) {
          toast(result.message, "error");
          return;
        }
        if (result.openWork > 0) {
          toast(`「${memberName}」还有 ${result.openWork} 个运行中的工作，请先改派后再移出`, "error");
          return;
        }
        if (result.groups.length > 0) {
          setPendingHandover({ membershipId, memberName, groups: result.groups });
          setHandoverTargets(
            Object.fromEntries(result.groups.map((group) => [group.assetType, ""])),
          );
          return;
        }
        setPendingRemoval({ membershipId, memberName });
      } finally {
        setIsPending(false);
      }
    })();
  }

  /** 提交离职交接审批：成员立即冻结，L1 在审批中心通过后正式停用 */
  function confirmHandover() {
    if (!pendingHandover || isPending) {
      return;
    }
    const target = pendingHandover;
    const assignments = target.groups.map((group) => ({
      assetType: group.assetType,
      toUserId: handoverTargets[group.assetType] ?? "",
    }));
    if (assignments.some((item) => !item.toUserId)) {
      toast("请为每一类资产选择接收人", "error");
      return;
    }

    setIsPending(true);
    void (async () => {
      try {
        const result = await requestMemberRemoval(target.membershipId, assignments);
        if (result.ok) {
          toast(`已提交「${target.memberName}」的离职交接审批，审批通过前该账号已冻结`, "success");
        } else {
          toast(result.message, "error");
        }
      } finally {
        setPendingHandover(null);
        setHandoverTargets({});
        setIsPending(false);
      }
    })();
  }

  function confirmRemoval() {
    if (!pendingRemoval || isPending) {
      return;
    }
    const removal = pendingRemoval;
    setIsPending(true);
    void (async () => {
      try {
        const result = await removeMember(removal.membershipId);
        if (result.ok) {
          toast(`已将「${removal.memberName}」移出，可在「已停用成员」中恢复`, "success");
        } else {
          toast(result.message, "error");
        }
      } finally {
        setPendingRemoval(null);
        setIsPending(false);
      }
    })();
  }

  function confirmDepartmentDeletion() {
    if (!pendingDepartmentDelete || isPending) {
      return;
    }
    const target = pendingDepartmentDelete;
    setIsPending(true);
    void (async () => {
      try {
        const result = await deleteDepartment(target.departmentId);
        if (result.ok) {
          toast(`已删除部门「${target.departmentName}」`, "success");
        } else {
          toast(result.message, "error");
        }
      } finally {
        setPendingDepartmentDelete(null);
        setIsPending(false);
      }
    })();
  }

  // 每次渲染重置预算，防止超宽树一次性挂载过多节点
  const renderBudget = { departments: 0 };

  function renderDepartment(department: OrgDepartment, depth: number): ReactNode {
    if (renderBudget.departments >= MAX_DEPARTMENTS) {
      return null;
    }
    renderBudget.departments += 1;

    const departmentMembers = membersOf.get(department.id) ?? [];
    const children = childrenOf.get(department.id) ?? [];
    const visibleMembers = departmentMembers.slice(0, MAX_MEMBERS_PER_DEPARTMENT);
    const hiddenMemberCount = departmentMembers.length - visibleMembers.length;
    const deeperLocked =
      depth + 1 >= MAX_TREE_DEPTH &&
      children.length > 0 &&
      !expandedDeepIds.has(department.id);
    const isRoot = department.parent_id === null;
    const droppable =
      dragging !== null &&
      (dragging.kind === "department" ? canManageOrg : canManageMembers);

    return (
      <li
        key={department.id}
        className={`org-node${hoverDepartmentId === department.id ? " is-drop-target" : ""}`}
        onDragOver={(event) => handleDragOver(event, department.id)}
        onDragLeave={(event) => handleDragLeave(event, department.id)}
        onDrop={(event) => handleDrop(event, department)}
      >
        <div
          className={`dept-node${dragging?.kind === "department" && dragging.id === department.id ? " is-dragging" : ""}`}
          draggable={canManageOrg && !isRoot}
          onDragStart={(event) => {
            event.stopPropagation();
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", department.id);
            setDragging({
              kind: "department",
              id: department.id,
              name: department.name,
              parentId: department.parent_id,
            });
          }}
          onDragEnd={() => {
            setDragging(null);
            setHoverDepartmentId(null);
          }}
          title={canManageOrg && !isRoot ? "按住拖拽可调整同级顺序" : undefined}
        >
          {canManageOrg && !isRoot ? (
            <span className="dept-grip" aria-hidden="true">
              ⠿
            </span>
          ) : null}
          <span className="dept-name">{department.name}</span>
          <span className="dept-count">{departmentMembers.length} 人</span>
          {canManageOrg && !isRoot ? (
            <button
              type="button"
              className="link-danger dept-delete"
              onClick={() => {
                // 非空部门直接拦截：必须先移出成员、删除子部门，避免反复弹窗却删不掉
                if (departmentMembers.length > 0 || children.length > 0) {
                  const parts = [
                    departmentMembers.length > 0 ? `${departmentMembers.length} 名成员` : null,
                    children.length > 0 ? `${children.length} 个子部门` : null,
                  ].filter(Boolean);
                  toast(`「${department.name}」下仍有${parts.join("、")}，请先清空后再删除该部门`, "error");
                  return;
                }
                setPendingDepartmentDelete({
                  departmentId: department.id,
                  departmentName: department.name,
                });
              }}
            >
              删除部门
            </button>
          ) : null}
        </div>

        {departmentMembers.length > 0 ? (
          <>
            <ul className="member-cards">
              {visibleMembers.map((member) => {
              const displayName = member.name?.trim() || member.phone || member.email || "未命名成员";
              return (
                <li
                  key={member.id}
                  className={`member-card${dragging?.kind === "member" && dragging.id === member.id ? " is-dragging" : ""}`}
                  draggable={canManageMembers}
                  onDragStart={(event) => {
                    event.stopPropagation();
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", member.id);
                    setDragging({
                      kind: "member",
                      id: member.id,
                      name: displayName,
                      departmentId: member.department_id,
                    });
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setHoverDepartmentId(null);
                  }}
                  title={canManageMembers ? "按住拖拽可移动到其他部门" : undefined}
                >
                  <span className="member-identity">
                    <LevelBadge level={member.access_level} />
                    {canOpenProfiles ? (
                      <Link
                        className="member-name member-name-link"
                        href={`/me/profile?userId=${member.user_id}`}
                        onPointerDown={(event) => event.stopPropagation()}
                      >
                        {displayName}
                      </Link>
                    ) : (
                      <strong className="member-name">{displayName}</strong>
                    )}
                    <span className="member-title">· {member.title || "—"}</span>
                  </span>
                  {canManageMembers && member.access_level !== "L1" ? (
                    <button
                      type="button"
                      className="link-danger"
                      onClick={() => handleRemovalRequest(member.id, displayName)}
                    >
                      移出
                    </button>
                  ) : null}
                </li>
                );
            })}
            </ul>
            {hiddenMemberCount > 0 ? (
              <p className="dept-empty">
                另有 {hiddenMemberCount} 名成员未展示（单部门最多展示 {MAX_MEMBERS_PER_DEPARTMENT} 人，
                可在「员工管理」中筛选查看）
              </p>
            ) : null}
          </>
        ) : (
          <p className="dept-empty">{droppable ? "暂无成员 · 可拖入成员" : "暂无成员"}</p>
        )}

        {children.length > 0 ? (
          deeperLocked ? (
            <div className="dept-more">
              <span>
                还有 {children.length} 个下级部门已折叠（最多渲染 {MAX_TREE_DEPTH} 层）
              </span>
              <Button
                variant="ghost"
                onClick={() =>
                  setExpandedDeepIds((current) => {
                    const next = new Set(current);
                    next.add(department.id);
                    return next;
                  })
                }
              >
                展开本级
              </Button>
            </div>
          ) : (
            <ul className={`role-tree role-tree-depth-${Math.min(depth + 1, 3)}`}>
              {children.map((child) => renderDepartment(child, depth + 1))}
            </ul>
          )
        ) : null}
      </li>
    );
  }

  return (
    <>
      {canManageOrg || canManageMembers ? (
        <p className="hint drag-hint">
          {canManageOrg ? "按住部门行可拖动调整同级顺序。" : null}
          {canManageMembers ? "按住成员名片可拖动到其他部门，跨部门调整会二次确认。" : null}
        </p>
      ) : (
        <p className="hint">当前为只读视图：{readOnlyReason || "缺少管理权限"}</p>
      )}

      <ul className="role-tree">
        {roots.map((department) => renderDepartment(department, 0))}
      </ul>

      {departments.length > MAX_DEPARTMENTS ? (
        <p className="hint">
          部门数量超过 {MAX_DEPARTMENTS}，已仅渲染前 {MAX_DEPARTMENTS} 个；可通过「员工管理」按部门筛选查看。
        </p>
      ) : null}

      {pendingMove ? (
        <ConfirmDialog
          open
          cardClassName="handover-card"
          title="确认调整成员部门？"
          description={
            <>
              将「{pendingMove.memberName}」从「{pendingMove.fromName}」移动到「{pendingMove.toName}」。
              调整后，按部门生效的权限与数据可见范围会立即改变。
            </>
          }
          confirmLabel="确定移动"
          cancelVariant="secondary"
          pending={isPending}
          onConfirm={confirmMove}
          onCancel={() => setPendingMove(null)}
        >
          {moveImpactLoading ? <p className="hint">正在计算影响范围…</p> : null}
          {moveImpactError ? (
            <p className="hint">影响预览暂不可用：{moveImpactError}。仍可继续移动。</p>
          ) : null}
          {moveImpact ? (
            <div className="handover-groups">
              <section className="handover-group">
                <h4 className="handover-group-title">组织与人员</h4>
                <div className="handover-item">
                  <span className="handover-item-label">原部门 · 在岗（含子部门）</span>
                  <span>
                    {moveImpact.from.name} · {moveImpact.from.subtreeHeadcount} 人
                  </span>
                </div>
                <div className="handover-item">
                  <span className="handover-item-label">目标部门 · 在岗（含子部门）</span>
                  <span>
                    {moveImpact.to.name} · {moveImpact.to.subtreeHeadcount} 人
                  </span>
                </div>
              </section>

              <section className="handover-group">
                <h4 className="handover-group-title">数据可见范围</h4>
                {moveImpact.visibility ? (
                  <>
                    <div className="handover-item">
                      <span className="handover-item-label">客户档案可见</span>
                      <span>
                        {moveImpact.visibility.accountsBefore} →{" "}
                        {moveImpact.visibility.accountsAfter}
                      </span>
                    </div>
                    <div className="handover-item">
                      <span className="handover-item-label">知识库卡片可见</span>
                      <span>
                        {moveImpact.visibility.cardsBefore} → {moveImpact.visibility.cardsAfter}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="handover-item">
                    <span className="handover-item-label">客户与知识库</span>
                    <span>L1 全租户可见，不受部门调整影响</span>
                  </div>
                )}
                <div className="handover-item">
                  <span className="handover-item-label">单资源分享</span>
                  <span>{moveImpact.shares} 项 · 指向具体资源，不随部门迁移</span>
                </div>
                {moveImpact.deptExceptions.length > 0 ? (
                  moveImpact.deptExceptions.map((item) => (
                    <div className="handover-item" key={`${item.domain}:${item.capability}`}>
                      <span className="handover-item-label">
                        部门级数据例外 · {item.domain} / {item.capability}
                      </span>
                      <span>
                        {item.count} 个部门 ·{" "}
                        {item.includesTarget ? "含目标部门" : "不含目标部门，需复核"}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="handover-item">
                    <span className="handover-item-label">部门级数据例外</span>
                    <span>无</span>
                  </div>
                )}
              </section>

              <section className="handover-group">
                <h4 className="handover-group-title">受影响的权限</h4>
                <div className="handover-item">
                  <span className="handover-item-label">等级与角色模板（不随部门改变）</span>
                  <span>
                    {moveImpact.level} ·{" "}
                    {moveImpact.customTemplate
                      ? moveImpact.templateName ?? "专用模板"
                      : "等级默认模板"}
                  </span>
                </div>
                <div className="handover-item">
                  <span className="handover-item-label">按部门生效的授权</span>
                  <span>
                    模板 {moveImpact.deptScopedTemplateNodes} 项 · 个人覆盖{" "}
                    {moveImpact.deptScopedPersonalNodes} 项
                  </span>
                </div>
                {moveImpact.modules.length > 0 ? (
                  <div className="handover-item">
                    <span className="handover-item-label">涉及模块</span>
                    <span>
                      {moveImpact.modules
                        .map((module) => `${module.nameZh} ${module.count}`)
                        .join(" · ")}
                    </span>
                  </div>
                ) : null}
                {moveImpact.unaffectedPersonalNodes > 0 ? (
                  <div className="handover-item">
                    <span className="handover-item-label">不受影响（全租户 / 仅本人）</span>
                    <span>个人覆盖 {moveImpact.unaffectedPersonalNodes} 项</span>
                  </div>
                ) : null}
              </section>
            </div>
          ) : null}
        </ConfirmDialog>
      ) : null}

      {pendingRemoval ? (
        <ConfirmDialog
          open
          title="确认移出成员？"
          description={
            <>
              移出后，「{pendingRemoval.memberName}」将无法再登录 Jxf-AI 工作台。
              其历史审计日志和创建的部门资产将被保留。
            </>
          }
          confirmLabel="确认移出"
          danger
          pending={isPending}
          onConfirm={confirmRemoval}
          onCancel={() => setPendingRemoval(null)}
        />
      ) : null}

      {pendingHandover ? (
        <ConfirmDialog
          open
          title={`离职交接 · ${pendingHandover.memberName}`}
          description="提交后该成员立即冻结、无法登录；客户、报价、合同、寄样、提醒与资产按类别整批转移，L1 在「审批中心」通过后完成交接并正式停用。"
          cardClassName="handover-card"
          confirmLabel="提交交接审批"
          pending={isPending}
          onConfirm={confirmHandover}
          onCancel={() => {
            setPendingHandover(null);
            setHandoverTargets({});
          }}
        >
          <div className="handover-groups">
            {pendingHandover.groups.map((group) => {
              const options = DEPARTMENT_BOUND_ASSET_TYPES.has(group.assetType)
                ? handoverRecipientOptions.sameDepartment
                : handoverRecipientOptions.all;
              return (
                <section className="handover-group" key={group.assetType}>
                  <h4 className="handover-group-title">
                    {group.label} · {group.count} 项
                  </h4>
                  <div className="handover-item">
                    <span className="handover-item-label">接收人</span>
                    <Select
                      className="handover-recipient"
                      value={handoverTargets[group.assetType] ?? ""}
                      aria-label={`${group.label}接收人`}
                      options={[{ value: "", label: "选择接收人" }, ...options]}
                      onValueChange={(value) =>
                        setHandoverTargets((current) => ({
                          ...current,
                          [group.assetType]: value,
                        }))
                      }
                    />
                  </div>
                </section>
              );
            })}
            {pendingHandover.groups.some((group) =>
              DEPARTMENT_BOUND_ASSET_TYPES.has(group.assetType),
            ) && handoverRecipientOptions.sameDepartment.length === 0 ? (
              <p className="hint">
                客户、报价、合同、寄样与提醒只能交接给同部门成员，当前部门没有可选接收人。
              </p>
            ) : null}
          </div>
        </ConfirmDialog>
      ) : null}

      {pendingDepartmentDelete ? (
        <ConfirmDialog
          open
          title="确认删除部门？"
          description={
            <>
              删除后，「{pendingDepartmentDelete.departmentName}」将从组织架构中移除，此操作不可撤销。
              当前部门下已无成员与子部门。
            </>
          }
          confirmLabel="删除部门"
          danger
          pending={isPending}
          onConfirm={confirmDepartmentDeletion}
          onCancel={() => setPendingDepartmentDelete(null)}
        />
      ) : null}
    </>
  );
}
