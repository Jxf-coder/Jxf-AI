"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { usePermission } from "@/components/permissions/usePermission";
import { BrandMark } from "@/components/brand/BrandMark";
import { AiIcon, BellIcon, ChatIcon, CloseIcon, KnowledgeIcon, LayersIcon, MenuIcon, PlugIcon, SearchIcon, SkillIcon, UserIcon } from "@/components/ui/icons";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { DepartmentSwitcher, type DepartmentOption } from "@/components/shell/DepartmentSwitcher";
import { ProfileMenu } from "@/components/shell/ProfileMenu";

interface ShellProps {
  email: string;
  name: string;
  siteName: string;
  accessLevel: string | null;
  activeDepartmentId: string | null;
  memberships: DepartmentOption[];
  pendingApprovals: number;
  pendingClaimApprovals: number;
  pendingReminders: number;
  pendingWorkReviews: number;
  children: ReactNode;
}

export function Shell({
  email,
  name,
  siteName,
  accessLevel,
  activeDepartmentId,
  memberships,
  pendingApprovals,
  pendingClaimApprovals,
  pendingReminders,
  pendingWorkReviews,
  children,
}: ShellProps) {
  const { can } = usePermission();
  const pathname = usePathname();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement | null>(null);

  const chatLink = can("skill:use") ? (
    <Link
      href="/chat"
      className={`nav-item nav-item-primary${pathname.startsWith("/chat") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/chat") ? "page" : undefined}
    >
      <span className="nav-icon">
        <ChatIcon size={18} />
      </span>
      <span className="nav-label">Agent</span>
    </Link>
  ) : null;

  const mcpLink = can("token:issue") ? (
    <Link
      href="/settings/mcp"
      className={`nav-item${pathname.startsWith("/settings/mcp") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/settings/mcp") ? "page" : undefined}
    >
      <span className="nav-icon">
        <PlugIcon size={18} />
      </span>
      <span className="nav-label">MCP 连接</span>
    </Link>
  ) : null;

  const knowledgeLink = can("knowledge:read") ? (
    <Link
      href="/knowledge"
      className={`nav-item${pathname.startsWith("/knowledge") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/knowledge") ? "page" : undefined}
    >
      <span className="nav-icon">
        <KnowledgeIcon size={18} />
      </span>
      <span className="nav-label">知识库</span>
    </Link>
  ) : null;

  const crmLink = can("crm:read") ? (
    <Link
      href="/crm"
      className={`nav-item${pathname.startsWith("/crm") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/crm") ? "page" : undefined}
    >
      <span className="nav-icon">
        <UserIcon size={18} />
      </span>
      <span className="nav-label">外贸CRM</span>
    </Link>
  ) : null;

  const pipelinesLink = can("pipeline:use") ? (
    <Link
      href="/pipelines"
      className={`nav-item${pathname.startsWith("/pipelines") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/pipelines") ? "page" : undefined}
    >
      <span className="nav-icon">
        <LayersIcon size={18} />
      </span>
      <span className="nav-label">自动化</span>
    </Link>
  ) : null;

  const skillsLink = can("skill:use") ? (
    <Link
      href="/skills"
      className={`nav-item${pathname.startsWith("/skills") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/skills") ? "page" : undefined}
    >
      <span className="nav-icon">
        <SkillIcon size={18} />
      </span>
      <span className="nav-label">Skill</span>
    </Link>
  ) : null;

  const aiEmployeesLink = (
    <Link
      href="/ai-employees"
      className={`nav-item${pathname.startsWith("/ai-employees") ? " is-active" : ""}`}
      aria-current={pathname.startsWith("/ai-employees") ? "page" : undefined}
    >
      <span className="nav-icon">
        <AiIcon size={18} />
      </span>
      <span className="nav-label">AI 员工</span>
      {pendingWorkReviews > 0 ? (
        <span className="nav-badge">{pendingWorkReviews > 99 ? "99+" : pendingWorkReviews}</span>
      ) : null}
    </Link>
  );

  const canReminder = can("crm:reminder_read");
  const approvalTotal = pendingApprovals + pendingClaimApprovals;
  const reminderTotal = canReminder ? pendingReminders : 0;
  const bellTotal = approvalTotal + reminderTotal;
  const showBell = can("member:manage") || pendingClaimApprovals > 0 || reminderTotal > 0;

  const bellItems = [
    can("member:manage") || pendingApprovals > 0
      ? { key: "approvals", label: "交接审批", count: pendingApprovals, href: "/me/approvals" }
      : null,
    can("member:manage") || pendingClaimApprovals > 0
      ? {
          key: "claims",
          label: "客户领用申请",
          count: pendingClaimApprovals,
          href: "/me/approvals",
        }
      : null,
    canReminder
      ? { key: "reminders", label: "提醒中心", count: pendingReminders, href: "/crm/reminders" }
      : null,
  ].filter(
    (item): item is { key: string; label: string; count: number; href: string } => item !== null,
  );

  const navContent = (
    <>
      {chatLink}
      {mcpLink}
      {crmLink ? (
        <div className="nav-section">
          <p className="nav-section-label">Business</p>
          {crmLink}
        </div>
      ) : null}
      <div className="nav-section">
        <p className="nav-section-label">Workspace</p>
        {knowledgeLink}
        {skillsLink}
        {pipelinesLink}
      </div>
      <div className="nav-section">
        <p className="nav-section-label">AI Employees</p>
        {aiEmployeesLink}
      </div>
    </>
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(true);
      }
      if (event.key === "Escape") {
        setDrawerOpen(false);
        setBellOpen(false);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!bellOpen) {
      return;
    }
    function onMouseDown(event: MouseEvent) {
      if (bellRef.current && !bellRef.current.contains(event.target as Node)) {
        setBellOpen(false);
      }
    }
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [bellOpen]);

  useEffect(() => {
    if (!drawerOpen) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [drawerOpen]);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-header">
          <BrandMark size="md" label={siteName} />
        </div>

        {/* 主侧边栏只承载主业务（Agent / 知识库）；管理入口收敛到顶栏与个人菜单 */}
        <nav className="sidebar-nav" aria-label="主导航">
          {navContent}
        </nav>

        <div className="sidebar-profile">
          <DepartmentSwitcher
            activeDepartmentId={activeDepartmentId}
            memberships={memberships}
          />
          <ProfileMenu email={email} name={name} accessLevel={accessLevel} />
        </div>
      </aside>

      <div className="app-body">
        <header className="topbar">
          <div className="topbar-inner">
            <span className="topbar-logo">
              <BrandMark size="sm" label={siteName} />
            </span>

            <button
              type="button"
              className="search"
              onClick={() => setPaletteOpen(true)}
              aria-haspopup="dialog"
              aria-label="打开全局搜索"
            >
              <SearchIcon className="search-icon" />
              <span className="search-label">搜索岗位、成员、审计</span>
              <kbd className="search-kbd" title="⌘K / Ctrl K">
                ⌘K
              </kbd>
            </button>

            {showBell ? (
              <div className="relative" ref={bellRef}>
                <button
                  type="button"
                  className="topbar-bell"
                  aria-haspopup="menu"
                  aria-expanded={bellOpen}
                  aria-label={bellTotal > 0 ? `待办提醒，${bellTotal} 条待处理` : "待办中心"}
                  title={bellTotal > 0 ? `待办提醒 · ${bellTotal} 条待处理` : "待办中心"}
                  onClick={() => setBellOpen((current) => !current)}
                >
                  <BellIcon size={18} />
                  {bellTotal > 0 ? (
                    <span className="topbar-bell-count">
                      {bellTotal > 99 ? "99+" : bellTotal}
                    </span>
                  ) : null}
                </button>

                {bellOpen ? (
                  <div
                    role="menu"
                    className="absolute right-0 top-full z-50 mt-2 w-60 overflow-hidden rounded-xl border border-black/[0.06] bg-white p-1.5 shadow-xl"
                  >
                    <p className="px-3 py-1.5 text-[11px] font-semibold text-zinc-400">待办</p>
                    {bellItems.map((item) => (
                      <Link
                        key={item.key}
                        href={item.href}
                        role="menuitem"
                        onClick={() => setBellOpen(false)}
                        className="flex items-center justify-between rounded-lg px-3 py-2 text-[13px] text-zinc-700 transition-colors hover:bg-apple-canvas hover:text-zinc-900"
                      >
                        <span>{item.label}</span>
                        <span
                          className={`text-[11px] tabular-nums ${
                            item.count > 0 ? "font-semibold text-rose-600" : "text-zinc-400"
                          }`}
                        >
                          {item.count > 99 ? "99+" : item.count}
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              className="burger"
              onClick={() => setDrawerOpen(true)}
              aria-label="打开导航菜单"
              aria-expanded={drawerOpen}
            >
              <MenuIcon size={18} />
            </button>
          </div>
        </header>

        <main className="app-main">{children}</main>
      </div>

      {drawerOpen ? (
        <div className="drawer-layer">
          <button
            type="button"
            className="drawer-backdrop"
            aria-label="关闭导航菜单"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="drawer" role="dialog" aria-modal="true" aria-label="导航">
            <div className="drawer-header">
              <BrandMark size="sm" label={siteName} />
              <button type="button" className="drawer-close" aria-label="关闭" onClick={() => setDrawerOpen(false)}>
                <CloseIcon size={18} />
              </button>
            </div>

            <button
              type="button"
              className="drawer-search"
              onClick={() => {
                setDrawerOpen(false);
                setPaletteOpen(true);
              }}
              aria-haspopup="dialog"
              aria-label="打开全局搜索"
            >
              <SearchIcon className="search-icon" />
              <span className="search-label">搜索岗位、成员或页面</span>
            </button>

            <nav className="sidebar-nav" aria-label="移动导航">
              {navContent}
            </nav>

            <div className="drawer-bottom">
              <div className="sidebar-footer">
                <span className="sidebar-dot" aria-hidden="true" />
                私有化部署
              </div>
              <DepartmentSwitcher
                activeDepartmentId={activeDepartmentId}
                memberships={memberships}
              />
              <ProfileMenu email={email} name={name} accessLevel={accessLevel} />
            </div>
          </aside>
        </div>
      ) : null}

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
