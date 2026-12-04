"use client";

import { useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/collapsible";
import { Select, type SelectOption } from "@/components/ui/select";
import { PERMISSION_SCOPE_LABEL } from "@/lib/permissions/scope";
import type { AdminGrantMap, AdminMember, AdminModule, AdminTemplate } from "@/types/permission-admin";
import type { PermissionKey, PermissionScope } from "@/types/permission";
import type { AccessLevel } from "@/types/profile";

import { RiskBadge, ScopeSelect } from "./parts";

type MemberMode = "inherit" | "allow" | "deny";

export function MemberPanel({
  modules,
  ceilings,
  members,
  templates,
  roleTemplates,
  selectedMemberId,
  draft,
  onSelectMember,
  onModeChange,
  onScopeChange,
  expiry,
  onExpiryChange,
  onTemplateChange,
  templateSaving,
  onReset,
  resetting,
}: {
  modules: AdminModule[];
  ceilings: Record<AccessLevel, readonly PermissionKey[]>;
  members: AdminMember[];
  templates: Record<AccessLevel, AdminGrantMap>;
  roleTemplates: AdminTemplate[];
  selectedMemberId: string;
  draft: AdminGrantMap;
  onSelectMember: (userId: string) => void;
  onModeChange: (key: PermissionKey, mode: MemberMode) => void;
  onScopeChange: (key: PermissionKey, scope: PermissionScope) => void;
  /** 个人授权统一到期日（YYYY-MM-DD）；空串表示永久 */
  expiry: string;
  onExpiryChange: (value: string) => void;
  onTemplateChange: (templateKey: string) => void;
  templateSaving: boolean;
  onReset: () => void;
  resetting: boolean;
}) {
  const [memberSearch, setMemberSearch] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [nodeSearch, setNodeSearch] = useState("");

  const selected = members.find((member) => member.userId === selectedMemberId) ?? null;
  const template = selected ? templates[selected.level] ?? {} : {};
  const templateCount = Object.values(template).filter((grant) => grant.effect === "allow").length;
  const overrideCount = Object.keys(draft).length;
  const allowed = useMemo(
    () => new Set<PermissionKey>(selected ? ceilings[selected.level] : []),
    [ceilings, selected],
  );

  const templateName = selected?.roleTemplateKey
    ? roleTemplates.find((item) => item.id === selected.roleTemplateKey)?.name ?? "专用模板"
    : "等级默认模板";

  /** 部门权限摘要：先按该等级默认模板统计「默认可见模块」，再补个人覆盖额外开启的模块 */
  const selectedLevel = selected?.level;
  const moduleSummary = useMemo(() => {
    const templateMap = selectedLevel ? templates[selectedLevel] ?? {} : {};
    const visible: AdminModule[] = [];
    const personalOnly: AdminModule[] = [];
    for (const module of modules) {
      if (module.nodes.some((node) => templateMap[node.key]?.effect === "allow")) {
        visible.push(module);
        continue;
      }
      if (module.nodes.some((node) => draft[node.key]?.effect === "allow")) {
        personalOnly.push(module);
      }
    }
    return { visible, personalOnly };
  }, [modules, templates, selectedLevel, draft]);

  const filteredMembers = useMemo(() => {
    const keyword = memberSearch.trim().toLowerCase();
    if (!keyword) {
      return members;
    }
    return members.filter(
      (member) =>
        (member.name ?? "").toLowerCase().includes(keyword) ||
        (member.phone ?? "").includes(keyword) ||
        (member.departmentName ?? "").toLowerCase().includes(keyword),
    );
  }, [memberSearch, members]);

  const keyword = nodeSearch.trim().toLowerCase();

  return (
    <div className="perm-layout">
      <aside className="perm-member-list">
        <input
          className="perm-search perm-search-block"
          value={memberSearch}
          onChange={(event) => setMemberSearch(event.target.value)}
          placeholder="搜索成员、手机号、部门"
          aria-label="搜索成员"
        />
        <div className="perm-member-scroll">
          {filteredMembers.length === 0 ? (
            <p className="perm-empty">没有匹配的成员。</p>
          ) : (
            filteredMembers.map((member) => {
              const active = member.userId === selectedMemberId;
              const initial = (member.name || member.phone || "J").trim().charAt(0).toUpperCase();
              return (
                <button
                  key={member.userId}
                  type="button"
                  className={`perm-member${active ? " is-active" : ""}`}
                  onClick={() => onSelectMember(member.userId)}
                >
                  <span className="perm-avatar">{initial}</span>
                  <span className="perm-member-meta">
                    <span className="perm-member-name">
                      {member.name || member.phone || "未命名成员"}
                      <Badge className={`level-${(member.level ?? "L3").toLowerCase()}`}>
                        {member.level === "L1" ? "老板" : member.level || "—"}
                      </Badge>
                    </span>
                    <span className="perm-member-dept">{member.departmentName || "—"}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <div className="perm-panel">
        {!selected ? (
          <p className="perm-empty">请选择左侧成员。</p>
        ) : (
          <>
            <div className="perm-panel-head">
              <div>
                <h2 className="perm-panel-title">
                  {selected.name || selected.phone || "未命名成员"}
                  <Badge className={`level-${(selected.level ?? "L3").toLowerCase()}`}>
                    {selected.level === "L1" ? "老板" : selected.level || "—"}
                  </Badge>
                </h2>
                <p className="perm-panel-subtitle">
                  {selected.departmentName || "—"}
                  {selected.phone ? ` · ${selected.phone}` : ""} · 模板 {templateCount} 项 · 个人覆盖{" "}
                  {overrideCount} 项
                </p>
              </div>
              <div className="perm-panel-actions">
                <input
                  className="perm-search"
                  value={nodeSearch}
                  onChange={(event) => setNodeSearch(event.target.value)}
                  placeholder="搜索权限点、Key"
                  aria-label="搜索成员权限点"
                />
                {selected.level !== "L1" ? (
                  <label className="flex items-center gap-2 whitespace-nowrap text-[12px] text-zinc-500">
                    <span>授权到期</span>
                    <input
                      type="date"
                      className="perm-search"
                      value={expiry}
                      min={new Date().toLocaleDateString("en-CA")}
                      onChange={(event) => onExpiryChange(event.target.value)}
                      aria-label="个人授权统一到期日"
                      title="留空表示永久；修改后应用到当前成员的全部个人授权"
                    />
                  </label>
                ) : null}
                {selected.level !== "L1" ? (
                  <label className="flex items-center gap-2 whitespace-nowrap text-[12px] text-zinc-500">
                    <span>专用模板</span>
                    <Select
                      className="perm-mode-select"
                      value={selected.roleTemplateKey ?? ""}
                      disabled={templateSaving}
                      aria-label="专用角色模板"
                      options={[
                        { value: "", label: `等级默认（${selected.level}）` },
                        ...roleTemplates
                          .filter(
                            (template) =>
                              template.level === selected.level &&
                              template.id !== selected.level.toLowerCase(),
                          )
                          .map((template) => ({ value: template.id, label: template.name })),
                      ]}
                      onValueChange={onTemplateChange}
                    />
                  </label>
                ) : null}
                <Button
                  variant="secondary"
                  onClick={onReset}
                  disabled={resetting || overrideCount === 0 || selected.level === "L1"}
                >
                  {resetting ? "恢复中…" : "恢复默认"}
                </Button>
              </div>
            </div>

            {selected.level !== "L1" ? (
              <div className="perm-note">
                <span>
                  <strong>部门权限摘要</strong>：{selected.departmentName || "—"} · {selected.level} ·{" "}
                  {templateName}
                </span>
                <br />
                <span>
                  默认可见 {moduleSummary.visible.length}/{modules.length} 个模块
                  {moduleSummary.visible.length > 0
                    ? `：${moduleSummary.visible.map((module) => module.nameZh).join("、")}`
                    : ""}
                </span>
                <br />
                <span>
                  未开启{" "}
                  {modules.length - moduleSummary.visible.length - moduleSummary.personalOnly.length}{" "}
                  个模块 · 各节点实际范围仍按作用域（本部门 / 本部门及子部门等）计算
                </span>
                {moduleSummary.personalOnly.length > 0 ? (
                  <>
                    <br />
                    <span>
                      个人覆盖额外开启：
                      {moduleSummary.personalOnly.map((module) => module.nameZh).join("、")}
                    </span>
                  </>
                ) : null}
              </div>
            ) : null}

            {selected.level === "L1" ? (
              <p className="perm-note">L1 默认拥有全部非保护区权限，无需配置个人授权。</p>
            ) : (
              modules.map((module) => {
                const nodes = module.nodes.filter((node) => {
                  if (!allowed.has(node.key)) {
                    return false;
                  }
                  if (!keyword) {
                    return true;
                  }
                  return (
                    (node.nameZh ?? "").toLowerCase().includes(keyword) ||
                    (node.key ?? "").toLowerCase().includes(keyword) ||
                    (node.description ?? "").toLowerCase().includes(keyword)
                  );
                });
                if (nodes.length === 0) {
                  return null;
                }

                const open = !collapsed.has(module.key);
                return (
                  <CollapsibleSection
                    key={module.key}
                    open={open}
                    onToggle={() =>
                      setCollapsed((current) => {
                        const next = new Set(current);
                        if (next.has(module.key)) {
                          next.delete(module.key);
                        } else {
                          next.add(module.key);
                        }
                        return next;
                      })
                    }
                    title={module.nameZh}
                    description={module.description}
                    meta={`${nodes.length} 项`}
                  >
                    {nodes.map((node) => {
                      const override = draft[node.key];
                      const templateGrant = template[node.key];
                      const mode: MemberMode = override ? override.effect : "inherit";
                      const enabled = mode === "allow";

                      const modeOptions: SelectOption[] = [
                        {
                          value: "inherit",
                          label: `继承${
                            templateGrant
                              ? `（${
                                  templateGrant.effect === "deny"
                                    ? "拒绝"
                                    : PERMISSION_SCOPE_LABEL[templateGrant.scope]
                                }）`
                              : "（未开启）"
                          }`,
                        },
                        { value: "allow", label: "允许" },
                        { value: "deny", label: "拒绝" },
                      ];

                      return (
                        <div className="perm-row" key={node.key}>
                          <div className="perm-row-main">
                            <div className="perm-row-title">
                              <span className="perm-row-name">{node.nameZh}</span>
                              <RiskBadge risk={node.risk} />
                              {override ? (
                                <span
                                  className={`perm-tag ${
                                    override.effect === "deny" ? "perm-tag-deny" : "perm-tag-allow"
                                  }`}
                                >
                                  {override.effect === "deny" ? "拒绝" : "覆盖"}
                                </span>
                              ) : (
                                <span className="perm-tag perm-tag-template">继承模板</span>
                              )}
                            </div>
                            <p className="perm-row-desc">{node.description}</p>
                            <code className="perm-key">{node.key}</code>
                          </div>

                          <div className="perm-row-controls">
                            {!node.grantable ? (
                              <span className="perm-muted">系统保留</span>
                            ) : (
                              <>
                                <div className="perm-row-scope">
                                  {enabled && override ? (
                                    <ScopeSelect
                                      node={node}
                                      value={override.scope}
                                      onChange={(scope) => onScopeChange(node.key, scope)}
                                    />
                                  ) : (
                                    <span className="perm-muted">—</span>
                                  )}
                                </div>
                                <Select
                                  className="perm-mode-select"
                                  value={mode}
                                  aria-label={`${node.nameZh}授权方式`}
                                  options={modeOptions}
                                  onValueChange={(next) => onModeChange(node.key, next as MemberMode)}
                                />
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </CollapsibleSection>
                );
              })
            )}
          </>
        )}
      </div>
    </div>
  );
}
