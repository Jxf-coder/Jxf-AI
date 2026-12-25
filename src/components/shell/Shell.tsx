"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";

import { CrmTabs } from "@/app/(app)/crm/CrmTabs";
import { usePermission } from "@/components/permissions/usePermission";
import { BrandMark } from "@/components/brand/BrandMark";
import { AiIcon, ChatIcon, ChevronRightIcon, CloseIcon, KnowledgeIcon, LayersIcon, MenuIcon, PlugIcon, SearchIcon, SkillIcon, UserIcon } from "@/components/ui/icons";
import { Overlay, useOverlaySession } from "@/components/ui/overlay";
import { CommandPalette } from "@/components/shell/CommandPalette";
import { DepartmentSwitcher, type DepartmentOption } from "@/components/shell/DepartmentSwitcher";
import { NavProgress } from "@/components/shell/NavProgress";
import { ProfileMenu } from "@/components/shell/ProfileMenu";
import { SIDEBAR_COLLAPSED_COOKIE } from "@/lib/shell/sidebar-state";

interface ShellProps {
  email: string;
  name: string;
  siteName: string;
  accessLevel: string | null;
  activeDepartmentId: string | null;
  memberships: DepartmentOption[];
  pendingWorkReviews: number;
  /** 服务端从 Cookie 读取的折叠偏好：首屏直接渲染对应状态，避免挂载后再切换 */
  initialSidebarCollapsed: boolean;
  /** 顶栏铃铛：由服务端在 Suspense 内流式补齐，避免阻塞外壳渲染 */
  bellSlot?: ReactNode;
  /** 「已合并档案核对」单用户白名单：决定 CRM 顶部导航是否展示该子项 */
  canMergeArchive: boolean;
  children: ReactNode;
}

export function Shell({
  email,
  name,
  siteName,
  accessLevel,
  activeDepartmentId,
  memberships,
  pendingWorkReviews,
  initialSidebarCollapsed,
  bellSlot,
  canMergeArchive,
  children,
}: ShellProps) {
  const { can } = usePermission();
  const pathname = usePathname();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** 桌面端主导航手工折叠：收起后仅保留图标窄条，与移动端抽屉互不影响 */
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialSidebarCollapsed);
  /** 点击后立刻高亮目标菜单，不等整次 RSC 往返（高延迟链路下尤其明显） */
  const [pendingHref, setPendingHref] = useState<string | null>(null);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function toggleSidebar() {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    // 写入 Cookie 而非仅在客户端记忆：服务端 layout 首屏即可读到，刷新/新标签页无闪烁
    document.cookie = `${SIDEBAR_COLLAPSED_COOKIE}=${next ? "1" : "0"}; path=/; max-age=${
      60 * 60 * 24 * 365
    }; samesite=lax`;
  }

  useEffect(() => {
    setPendingHref(null);
    if (pendingTimer.current) {
      clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
    }
  }, [pathname]);

  function markPending(href: string) {
    setPendingHref(href);
    if (pendingTimer.current) {
      clearTimeout(pendingTimer.current);
    }
    // 导航失败兜底：15s 后恢复真实路由高亮
    pendingTimer.current = setTimeout(() => setPendingHref(null), 15_000);
  }

  const currentPath = pendingHref ?? pathname;
  const isActive = (prefix: string) => currentPath.startsWith(prefix);
  /** 外贸CRM 板块导航直接嵌在顶栏内，仅 CRM 路由渲染 */
  const isCrm = pathname === "/crm" || pathname.startsWith("/crm/");

  const chatLink = can("skill:use") ? (
    <Link
      href="/chat"
      onClick={() => markPending("/chat")}
      title="Agent"
      className={`nav-item nav-item-primary${isActive("/chat") ? " is-active" : ""}`}
      aria-current={isActive("/chat") ? "page" : undefined}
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
      onClick={() => markPending("/settings/mcp")}
      title="MCP 连接"
      className={`nav-item${isActive("/settings/mcp") ? " is-active" : ""}`}
      aria-current={isActive("/settings/mcp") ? "page" : undefined}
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
      onClick={() => markPending("/knowledge")}
      title="知识库"
      className={`nav-item${isActive("/knowledge") ? " is-active" : ""}`}
      aria-current={isActive("/knowledge") ? "page" : undefined}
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
      onClick={() => markPending("/crm")}
      title="外贸CRM"
      className={`nav-item${isActive("/crm") ? " is-active" : ""}`}
      aria-current={isActive("/crm") ? "page" : undefined}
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
      onClick={() => markPending("/pipelines")}
      title="自动化"
      className={`nav-item${isActive("/pipelines") ? " is-active" : ""}`}
      aria-current={isActive("/pipelines") ? "page" : undefined}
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
      onClick={() => markPending("/skills")}
      title="Skill"
      className={`nav-item${isActive("/skills") ? " is-active" : ""}`}
      aria-current={isActive("/skills") ? "page" : undefined}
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
      onClick={() => markPending("/ai-employees")}
      title="AI 员工"
      className={`nav-item${isActive("/ai-employees") ? " is-active" : ""}`}
      aria-current={isActive("/ai-employees") ? "page" : undefined}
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
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 移动端抽屉：Escape 与 body 滚动锁由共享弹层会话统一处理（仅最上层响应）
  useOverlaySession(drawerOpen, () => setDrawerOpen(false));

  return (
    <div className="app-shell">
      <Suspense fallback={null}>
        <NavProgress />
      </Suspense>

      <aside className={`sidebar${sidebarCollapsed ? " is-collapsed" : ""}`}>
        <div className="sidebar-header">
          <BrandMark size="md" label={siteName} />
          <button
            type="button"
            className="sidebar-toggle"
            onClick={toggleSidebar}
            aria-expanded={!sidebarCollapsed}
            aria-label={sidebarCollapsed ? "展开导航栏" : "收起导航栏"}
            title={sidebarCollapsed ? "展开导航栏" : "收起导航栏"}
          >
            <ChevronRightIcon className="sidebar-toggle-icon" size={15} strokeWidth={1.8} />
          </button>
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
        <header className={`topbar${isCrm ? " has-crm" : ""}`}>
          <div className="topbar-inner">
            <span className="topbar-logo">
              <BrandMark size="sm" label={siteName} />
            </span>

            {isCrm ? (
              <div className="topbar-crm">
                <CrmTabs canMergeArchive={canMergeArchive} />
              </div>
            ) : null}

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

            {bellSlot}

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
        <Overlay
          onClose={() => setDrawerOpen(false)}
          zClassName=""
          layoutClassName="drawer-layer"
          backdropClassName="drawer-backdrop"
          ariaLabel="导航"
        >
          <aside className="drawer">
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
        </Overlay>
      ) : null}

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
