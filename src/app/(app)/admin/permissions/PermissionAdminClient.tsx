"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import { grantSignature } from "@/lib/permissions/grant-signature";
import type {
  AdminGrant,
  AdminGrantMap,
  AdminMember,
  AdminModule,
  AdminTemplate,
} from "@/types/permission-admin";
import type { PermissionKey, PermissionScope } from "@/types/permission";
import type { AccessLevel } from "@/types/profile";

import { MemberPanel } from "./MemberPanel";
import { TemplatePanel } from "./TemplatePanel";
import { defaultScope } from "./parts";
import { resetMemberGrants, saveMemberGrants, saveTemplateGrants, setMemberRoleTemplate } from "./actions";

type AdminMode = "roles" | "grants";

type PendingConfirm =
  | { kind: "template"; level: AccessLevel }
  | { kind: "member"; userId: string }
  | { kind: "reset" }
  | null;

function buildTemplateMap(templates: AdminTemplate[]): Record<AccessLevel, AdminGrantMap> {
  const find = (level: AccessLevel) => {
    const template = templates.find((item) => item.level === level);
    return template ? { ...template.grants } : {};
  };
  return { L1: find("L1"), L2: find("L2"), L3: find("L3") };
}

function buildMemberMap(members: AdminMember[]): Record<string, AdminGrantMap> {
  const map: Record<string, AdminGrantMap> = {};
  for (const member of members) {
    map[member.userId] = { ...member.grants };
  }
  return map;
}

function grantsEqual(a: AdminGrantMap, b: AdminGrantMap): boolean {
  const aKeys = Object.keys(a) as PermissionKey[];
  const bKeys = Object.keys(b) as PermissionKey[];
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  return aKeys.every((key) => {
    const left = a[key];
    const right = b[key];
    return Boolean(
      left &&
        right &&
        left.scope === right.scope &&
        left.effect === right.effect &&
        (left.expiresAt ?? "") === (right.expiresAt ?? ""),
    );
  });
}

/** 保存时带上打开页面时的基线，服务端据此判断是否已被其他管理员修改 */
function signatureOf(map: AdminGrantMap): string {
  return grantSignature(
    Object.entries(map).map(([permissionKey, grant]) => ({
      permissionKey,
      scope: grant.scope,
      effect: grant.effect,
    })),
  );
}

export function PermissionAdminClient({
  mode,
  modules,
  templates,
  members,
  currentUserId,
  ceilings,
}: {
  mode: AdminMode;
  modules: AdminModule[];
  templates: AdminTemplate[];
  members: AdminMember[];
  currentUserId: string;
  ceilings: Record<AccessLevel, readonly PermissionKey[]>;
}) {
  const router = useRouter();
  const [templateLevel, setTemplateLevel] = useState<AccessLevel>("L2");
  const [templateSearch, setTemplateSearch] = useState("");
  const [collapsedModules, setCollapsedModules] = useState<ReadonlySet<string>>(new Set());

  const [savedTemplates, setSavedTemplates] = useState<Record<AccessLevel, AdminGrantMap>>(() =>
    buildTemplateMap(templates),
  );
  const [templateDrafts, setTemplateDrafts] = useState<Record<AccessLevel, AdminGrantMap>>(() =>
    buildTemplateMap(templates),
  );
  const [savedMemberGrants, setSavedMemberGrants] = useState<Record<string, AdminGrantMap>>(() =>
    buildMemberMap(members),
  );
  const [memberDrafts, setMemberDrafts] = useState<Record<string, AdminGrantMap>>(() =>
    buildMemberMap(members),
  );

  const initialMemberId =
    members.find((member) => member.level !== "L1")?.userId ?? members[0]?.userId ?? "";
  const [selectedMemberId, setSelectedMemberId] = useState(initialMemberId);
  /** 个人授权统一到期日（YYYY-MM-DD）；空串表示永久 */
  const [memberExpiry, setMemberExpiry] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const member of members) {
      const values = [
        ...new Set(
          Object.values(member.grants)
            .map((grant) => grant.expiresAt ?? "")
            .filter((value) => value !== ""),
        ),
      ];
      map[member.userId] = values.length === 1 ? values[0] : "";
    }
    return map;
  });

  const [pending, setPending] = useState<string | null>(null);
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [templateSaving, setTemplateSaving] = useState(false);
  const [templateKeys, setTemplateKeys] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(members.map((member) => [member.userId, member.roleTemplateKey])),
  );
  const [confirming, setConfirming] = useState<PendingConfirm>(null);
  /**
   * 关闭开关前的授权暂存（仅前端内存，键为「角色等级:权限节点」）。
   * 同一轮未保存编辑里重新开启时优先恢复，避免作用域被重置为默认值。
   */
  const templateGrantMemory = useRef<Record<string, AdminGrant>>({});

  function clearTemplateGrantMemory() {
    templateGrantMemory.current = {};
  }

  const selectedMember = members.find((member) => member.userId === selectedMemberId) ?? null;
  const activeTemplate = templates.find((template) => template.level === templateLevel) ?? null;

  const templateDraft = templateDrafts[templateLevel] ?? {};
  const savedTemplateDraft = savedTemplates[templateLevel] ?? {};
  const memberDraft = memberDrafts[selectedMemberId] ?? {};
  const savedMemberDraft = savedMemberGrants[selectedMemberId] ?? {};

  const templateDirty = !grantsEqual(templateDraft, savedTemplateDraft);
  const memberDirty = !grantsEqual(memberDraft, savedMemberDraft);
  const dirty = mode === "roles" ? templateDirty : memberDirty;
  const saveReadOnly = mode === "roles" ? templateLevel === "L1" : selectedMember?.level === "L1";

  const nodesByKey = useMemo(() => {
    const map = new Map<PermissionKey, AdminModule["nodes"][number]>();
    for (const module of modules) {
      for (const node of module.nodes) {
        map.set(node.key, node);
      }
    }
    return map;
  }, [modules]);

  useEffect(() => {
    if (!dirty) {
      return;
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  /**
   * 站内导航离开保护：有未保存改动时拦截页面内的链接点击，改用确认层询问。
   * App Router 没有原生路由拦截，这里只处理 a[href] 的站内跳转；
   * 刷新 / 关闭标签由 beforeunload 负责，浏览器后退不在拦截范围内。
   */
  useEffect(() => {
    if (!dirty || pendingHref !== null) {
      return;
    }
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      const target = event.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) {
        return;
      }
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) {
        return;
      }
      // 同页面仅改 hash 的锚点不视为离开
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setPendingHref(`${url.pathname}${url.search}${url.hash}`);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dirty, pendingHref]);

  function changeTemplateLevel(level: AccessLevel) {
    if (level === templateLevel) {
      return;
    }
    if (templateDirty) {
      setConfirming({ kind: "template", level });
      return;
    }
    setTemplateLevel(level);
    clearTemplateGrantMemory();
  }

  function selectMember(userId: string) {
    if (userId === selectedMemberId) {
      return;
    }
    if (memberDirty) {
      setConfirming({ kind: "member", userId });
      return;
    }
    setSelectedMemberId(userId);
    clearTemplateGrantMemory();
  }

  function updateTemplateGrant(key: PermissionKey, grant: AdminGrant | null) {
    setTemplateDrafts((current) => {
      const next = { ...current[templateLevel] };
      if (grant) {
        next[key] = grant;
      } else {
        delete next[key];
      }
      return { ...current, [templateLevel]: next };
    });
  }

  function updateMemberGrant(key: PermissionKey, grant: AdminGrant | null) {
    setMemberDrafts((current) => {
      const next = { ...(current[selectedMemberId] ?? {}) };
      if (grant) {
        next[key] = grant;
      } else {
        delete next[key];
      }
      return { ...current, [selectedMemberId]: next };
    });
  }

  function toggleTemplateNode(key: PermissionKey, enabled: boolean) {
    const node = nodesByKey.get(key);
    if (!node) {
      return;
    }
    const memoryKey = `${templateLevel}:${key}`;
    if (enabled) {
      // 重新开启：优先恢复关闭前的授权，只有从未授权过才用默认作用域
      const restored = templateDrafts[templateLevel]?.[key] ?? templateGrantMemory.current[memoryKey];
      updateTemplateGrant(key, restored ?? { scope: defaultScope(node), effect: "allow" });
      return;
    }
    // 关闭：记录当前授权（草稿优先，其次已保存值），供本轮编辑内重新开启时恢复
    const current = templateDrafts[templateLevel]?.[key] ?? savedTemplates[templateLevel]?.[key];
    if (current) {
      templateGrantMemory.current[memoryKey] = current;
    }
    updateTemplateGrant(key, null);
  }

  function changeTemplateScope(key: PermissionKey, scope: PermissionScope) {
    const current = templateDrafts[templateLevel]?.[key];
    if (!current) {
      return;
    }
    updateTemplateGrant(key, { ...current, scope });
  }

  function changeMemberMode(key: PermissionKey, mode: "inherit" | "allow" | "deny") {
    if (!selectedMember || selectedMember.level === "L1") {
      return;
    }
    const node = nodesByKey.get(key);
    if (!node) {
      return;
    }
    if (mode === "inherit") {
      updateMemberGrant(key, null);
      return;
    }
    const existing = memberDraft[key];
    const templateGrant = savedTemplates[selectedMember.level]?.[key];
    const fallbackScope =
      existing?.scope ??
      (templateGrant?.effect === "allow" ? templateGrant.scope : undefined) ??
      defaultScope(node);
    updateMemberGrant(key, {
      scope: fallbackScope,
      effect: mode,
      expiresAt: existing?.expiresAt ?? memberExpiry[selectedMember.userId] ?? null,
    });
  }

  function changeMemberScope(key: PermissionKey, scope: PermissionScope) {
    const current = memberDraft[key];
    if (!current) {
      return;
    }
    updateMemberGrant(key, { ...current, scope });
  }

  /** 统一设置个人授权到期日：空值表示永久，同时更新当前草稿里的所有覆盖项 */
  function changeMemberExpiry(value: string) {
    if (!selectedMember) {
      return;
    }
    const userId = selectedMember.userId;
    setMemberExpiry((current) => ({ ...current, [userId]: value }));
    setMemberDrafts((current) => {
      const next: AdminGrantMap = { ...(current[userId] ?? {}) };
      for (const key of Object.keys(next) as PermissionKey[]) {
        const grant = next[key];
        if (!grant) {
          continue;
        }
        next[key] = { ...grant, expiresAt: value || null };
      }
      return { ...current, [userId]: next };
    });
  }

  async function handleSaveTemplate() {
    if (!activeTemplate || templateLevel === "L1" || pending) {
      return;
    }
    const allowed = new Set(ceilings[templateLevel]);
    const grants = (Object.entries(templateDraft) as Array<[PermissionKey, AdminGrant]>)
      .filter(([permissionKey]) => allowed.has(permissionKey))
      .map(([permissionKey, grant]) => ({
        permissionKey,
        scope: grant.scope,
        effect: grant.effect,
      }));

    setPending("template");
    try {
      const result = await saveTemplateGrants({
        templateId: activeTemplate.id,
        grants,
        baseSignature: signatureOf(savedTemplateDraft),
      });
      if (result.ok) {
        const savedMap = Object.fromEntries(
          grants.map((grant) => [grant.permissionKey, { scope: grant.scope, effect: grant.effect }]),
        ) as AdminGrantMap;
        setSavedTemplates((current) => ({ ...current, [templateLevel]: savedMap }));
        setTemplateDrafts((current) => ({ ...current, [templateLevel]: savedMap }));
        clearTemplateGrantMemory();
        toast("角色权限已更新，已登录的相关用户将在下一次页面刷新或重新加载时生效", "success");
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    } finally {
      setPending(null);
    }
  }

  async function handleSaveMember() {
    if (!selectedMember || selectedMember.level === "L1" || pending) {
      return;
    }
    const allowed = new Set(ceilings[selectedMember.level]);
    const grants = (Object.entries(memberDraft) as Array<[PermissionKey, AdminGrant]>)
      .filter(([permissionKey]) => allowed.has(permissionKey) && nodesByKey.get(permissionKey)?.grantable)
      .map(([permissionKey, grant]) => ({
        permissionKey,
        scope: grant.scope,
        effect: grant.effect,
        expiresAt: grant.expiresAt ?? null,
      }));

    setPending("member");
    try {
      const result = await saveMemberGrants({
        userId: selectedMember.userId,
        grants,
        baseSignature: signatureOf(savedMemberDraft),
      });
      if (result.ok) {
        const savedMap = Object.fromEntries(
          grants.map((grant) => [
            grant.permissionKey,
            { scope: grant.scope, effect: grant.effect, expiresAt: grant.expiresAt ?? null },
          ]),
        ) as AdminGrantMap;
        setSavedMemberGrants((current) => ({
          ...current,
          [selectedMember.userId]: savedMap,
        }));
        setMemberDrafts((current) => ({
          ...current,
          [selectedMember.userId]: savedMap,
        }));
        toast(result.message, "success");
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    } finally {
      setPending(null);
    }
  }

  function requestResetMember() {
    if (!selectedMember || selectedMember.level === "L1" || resetting) {
      return;
    }
    setConfirming({ kind: "reset" });
  }

  async function performResetMember() {
    if (!selectedMember || selectedMember.level === "L1" || resetting) {
      return;
    }

    setResetting(true);
    try {
      const result = await resetMemberGrants({ userId: selectedMember.userId });
      if (result.ok) {
        setMemberDrafts((current) => ({ ...current, [selectedMember.userId]: {} }));
        setSavedMemberGrants((current) => ({ ...current, [selectedMember.userId]: {} }));
        toast(result.message, "success");
        router.refresh();
      } else {
        toast(result.message, "error");
      }
    } finally {
      setResetting(false);
    }
  }

  async function changeMemberTemplate(templateKey: string) {
    if (!selectedMember || selectedMember.level === "L1" || templateSaving || pending) {
      return;
    }
    setTemplateSaving(true);
    try {
      const result = await setMemberRoleTemplate({
        userId: selectedMember.userId,
        templateKey,
      });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setTemplateKeys((current) => ({
          ...current,
          [selectedMember.userId]: templateKey || null,
        }));
        router.refresh();
      }
    } finally {
      setTemplateSaving(false);
    }
  }

  function discardChanges() {
    if (mode === "roles") {
      setTemplateDrafts((current) => ({
        ...current,
        [templateLevel]: { ...savedTemplates[templateLevel] },
      }));
    } else {
      setMemberDrafts((current) => ({
        ...current,
        [selectedMemberId]: { ...savedMemberGrants[selectedMemberId] },
      }));
    }
    clearTemplateGrantMemory();
  }

  function saveActiveTab() {
    if (mode === "roles") {
      void handleSaveTemplate();
    } else {
      void handleSaveMember();
    }
  }

  const confirmCopy =
    confirming?.kind === "template"
      ? {
          title: "放弃未保存的模板更改？",
          description: "当前角色模板有未保存的更改，切换等级后将丢失这些更改。",
          confirmLabel: "放弃并切换",
        }
      : confirming?.kind === "member"
        ? {
            title: "放弃未保存的授权更改？",
            description: "当前成员有未保存的授权更改，切换成员后将丢失这些更改。",
            confirmLabel: "放弃并切换",
          }
        : confirming?.kind === "reset"
          ? {
              title: "恢复默认权限？",
              description: `确定恢复「${selectedMember?.name?.trim() || selectedMember?.phone || "该成员"}」为角色模板默认权限吗？`,
              confirmLabel: "恢复默认",
            }
          : null;

  function handleConfirm() {
    const current = confirming;
    setConfirming(null);
    if (!current) {
      return;
    }
    if (current.kind === "template") {
      setTemplateLevel(current.level);
      clearTemplateGrantMemory();
      return;
    }
    if (current.kind === "member") {
      setSelectedMemberId(current.userId);
      clearTemplateGrantMemory();
      return;
    }
    void performResetMember();
  }

  return (
    <div className="perm-root">
      {mode === "roles" ? (
        <>
          <div className="perm-toolbar">
            <div className="perm-segmented" role="group" aria-label="角色等级">
              {(["L1", "L2", "L3"] as AccessLevel[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  className={`perm-segment${templateLevel === level ? " is-active" : ""}`}
                  onClick={() => changeTemplateLevel(level)}
                >
                  {level === "L1" ? "L1 老板" : level === "L2" ? "L2 管理者" : "L3 成员"}
                </button>
              ))}
            </div>
            <p className="perm-toolbar-hint">
              {templateLevel === "L1"
                ? "L1 默认拥有全部非保护区权限，模板只读。"
                : "只显示该等级上限内的节点；写类动作不能使用「本部门及子部门」。"}
            </p>
          </div>

          <TemplatePanel
            modules={modules}
            ceiling={ceilings[templateLevel]}
            draft={templateLevel === "L1" ? savedTemplates.L1 : templateDraft}
            readOnly={templateLevel === "L1"}
            search={templateSearch}
            onSearch={setTemplateSearch}
            collapsed={collapsedModules}
            onToggleModule={(moduleKey) =>
              setCollapsedModules((current) => {
                const next = new Set(current);
                if (next.has(moduleKey)) {
                  next.delete(moduleKey);
                } else {
                  next.add(moduleKey);
                }
                return next;
              })
            }
            onToggleNode={toggleTemplateNode}
            onScopeChange={changeTemplateScope}
          />
        </>
      ) : (
        <MemberPanel
          modules={modules}
          ceilings={ceilings}
          members={members.map((member) => {
            const withTemplate = {
              ...member,
              roleTemplateKey: templateKeys[member.userId] ?? member.roleTemplateKey,
            };
            return member.userId === currentUserId
              ? { ...withTemplate, name: `${member.name || member.phone || "我"}（我）` }
              : withTemplate;
          })}
          templates={savedTemplates}
          roleTemplates={templates}
          selectedMemberId={selectedMemberId}
          draft={memberDraft}
          onSelectMember={selectMember}
          onModeChange={changeMemberMode}
          onScopeChange={changeMemberScope}
          expiry={memberExpiry[selectedMemberId] ?? ""}
          onExpiryChange={changeMemberExpiry}
          onTemplateChange={changeMemberTemplate}
          templateSaving={templateSaving}
          onReset={requestResetMember}
          resetting={resetting}
        />
      )}

      <div className="perm-savebar">
        <div className="perm-savebar-text">
          <strong>
            {saveReadOnly ? "当前视图只读" : dirty ? "未保存的更改" : "暂无未保存更改"}
          </strong>
          <span>
            {mode === "roles"
              ? `角色模板 ${templateLevel}`
              : `成员「${selectedMember?.name || selectedMember?.phone || ""}」`}
          </span>
        </div>
        <div className="perm-savebar-actions">
          <Button
            variant="ghost"
            onClick={discardChanges}
            disabled={!dirty || pending !== null || saveReadOnly}
          >
            放弃
          </Button>
          <Button onClick={saveActiveTab} disabled={!dirty || pending !== null || saveReadOnly}>
            {pending === "template" || pending === "member" ? "保存中…" : "保存更改"}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirming !== null}
        title={confirmCopy?.title ?? ""}
        description={confirmCopy?.description}
        confirmLabel={confirmCopy?.confirmLabel}
        danger={confirming?.kind === "reset"}
        pending={resetting}
        onConfirm={handleConfirm}
        onCancel={() => setConfirming(null)}
      />

      <ConfirmDialog
        open={pendingHref !== null}
        title="放弃未保存的更改并离开？"
        description="当前有未保存的授权更改，离开本页后将丢失这些更改。"
        confirmLabel="放弃并离开"
        danger
        onConfirm={() => {
          const href = pendingHref;
          setPendingHref(null);
          discardChanges();
          if (href) {
            router.push(href);
          }
        }}
        onCancel={() => setPendingHref(null)}
      />
    </div>
  );
}
