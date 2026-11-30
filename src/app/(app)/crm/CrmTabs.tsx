"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { ChevronDown } from "lucide-react";

import { sectionNav, sectionNavActive, sectionNavIdle } from "@/components/knowledge/tokens";
import { usePermission } from "@/components/permissions/usePermission";

/**
 * 外贸CRM 板块的二级导航。
 *
 * 一级栏目横向排列，带子页面的栏目悬浮展开下拉；点击一级栏目进入默认子页。
 * 未上线的栏目保持灰色占位，不提供链接。
 */
type NavItem = { href: string; label: string };
type NavGroup = {
  label: string;
  href?: string;
  items?: NavItem[];
  stage?: string;
};

const ITEMS: NavGroup[] = [
  { label: "工作台", href: "/crm/workbench" },
  {
    label: "客户",
    href: "/crm/accounts",
    items: [
      { href: "/crm/accounts", label: "客户查询" },
      { href: "/crm/archives", label: "客户档案管理" },
      { href: "/crm/pool", label: "公共客户领用" },
    ],
  },
  {
    label: "产品",
    href: "/crm/products",
    items: [
      { href: "/crm/products", label: "产品档案管理" },
      { href: "/crm/products/categories", label: "产品类别设置" },
      { href: "/crm/products/query", label: "产品查询" },
    ],
  },
  {
    label: "报价",
    href: "/crm/quotes",
    items: [
      { href: "/crm/quotes", label: "出口报价单" },
      { href: "/crm/quotes/query", label: "报价查询" },
    ],
  },
  {
    label: "合同",
    href: "/crm/contracts",
    items: [
      { href: "/crm/contracts", label: "出口合同" },
      { href: "/crm/contracts/approvals", label: "合同审批" },
      { href: "/crm/contracts/query", label: "合同查询" },
      { href: "/crm/contracts/items", label: "合同明细查询" },
      { href: "/crm/contracts/shipments", label: "出货情况明细" },
      { href: "/crm/contracts/sales", label: "销售明细查询" },
      { href: "/crm/contracts/receivables", label: "应收款查询" },
    ],
  },
  {
    label: "样品",
    href: "/crm/samples",
    items: [
      { href: "/crm/samples", label: "样品寄样" },
      { href: "/crm/samples/inbound", label: "来样登记" },
      { href: "/crm/samples/outbound", label: "样品出库" },
    ],
  },
  {
    label: "邮件",
    href: "/crm/mail",
    items: [
      { href: "/crm/mail", label: "邮件管理" },
      { href: "/crm/mail/bulk", label: "邮件群发" },
      { href: "/crm/mail/bulk/tasks", label: "群发任务" },
      { href: "/crm/mail/distribution", label: "邮件分发" },
      { href: "/crm/mail/unmerge", label: "邮件归并撤销" },
      { href: "/crm/mail/settings", label: "邮件设置" },
    ],
  },
  {
    label: "提醒",
    href: "/crm/reminders",
    items: [
      { href: "/crm/reminders", label: "提醒中心" },
      { href: "/crm/reminders/rules", label: "提醒规则" },
    ],
  },
  {
    label: "统计",
    href: "/crm/stats/customers",
    items: [
      { href: "/crm/stats/customers", label: "客户统计" },
      { href: "/crm/stats/sales", label: "销售统计" },
      { href: "/crm/stats/countries", label: "出口国家情况" },
    ],
  },
  { label: "设置", href: "/crm/settings" },
];

export function CrmTabs({ canMergeArchive = false }: { canMergeArchive?: boolean }) {
  const pathname = usePathname();
  const { can } = usePermission();
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  // 群发与分发入口按权限隐藏；页面路由与 Server Action 守卫仍作为兜底
  const canCrm = can("crm:read");
  const canMail = can("mail:account_read") || can("mail:account_manage") || can("mail:send");
  const canMailManage = can("mail:account_manage");
  const canCampaign = can("mail:campaign");
  const canDistribution = can("mail:distribute") || can("mail:account_manage");
  const canProduct = can("trade:product_read");
  const canQuote = can("trade:quote_read");
  const canContract = can("trade:contract_read");
  const canSample = can("trade:sample_read");
  const canReminder = can("crm:reminder_read");
  const canReminderManage = can("crm:reminder_manage");
  const canStats = can("crm:read") || canContract;
  const items = ITEMS.flatMap((item) => {
    if (item.label === "客户" && !canCrm) {
      return [];
    }
    if (item.label === "邮件" && !canMail) {
      return [];
    }
    if (item.label === "产品" && !canProduct) {
      return [];
    }
    if (item.label === "报价" && !canQuote) {
      return [];
    }
    if (item.label === "合同" && !canContract) {
      return [];
    }
    if (item.label === "样品" && !canSample) {
      return [];
    }
    if (item.label === "提醒" && !canReminder) {
      return [];
    }
    if (item.label === "统计" && !canStats) {
      return [];
    }
    if (item.label === "客户") {
      return [
        {
          ...item,
          items: canMergeArchive
            ? [...(item.items ?? []), { href: "/crm/accounts/merged", label: "已合并档案核对" }]
            : (item.items ?? []),
        },
      ];
    }
    if (!item.items || (item.label !== "邮件" && item.label !== "提醒")) {
      return [item];
    }
    return [
      {
        ...item,
        items: item.items.filter((child) => {
          if (item.label === "提醒") {
            return child.href !== "/crm/reminders/rules" || canReminderManage;
          }
          if (!canCampaign && (child.href === "/crm/mail/bulk" || child.href === "/crm/mail/bulk/tasks")) {
            return false;
          }
          if (!canDistribution && child.href === "/crm/mail/distribution") {
            return false;
          }
          if (!canMailManage && child.href === "/crm/mail/settings") {
            return false;
          }
          return true;
        }),
      },
    ];
  });

  return (
    <nav className={sectionNav} aria-label="外贸CRM">
      {items.map((item) => {
        if (!item.href) {
          return (
            <span
              key={item.label}
              className={`${sectionNavIdle} cursor-default opacity-40`}
              title={`${item.stage} 上线`}
            >
              {item.label}
              <span className="ml-1 text-[10px] text-zinc-400">{item.stage}</span>
            </span>
          );
        }

        const links = item.items?.map((child) => child.href) ?? [item.href];
        const active = links.some(
          (href) => pathname === href || pathname.startsWith(`${href}/`),
        );
        const hasMenu = Boolean(item.items?.length);

        return (
          <div
            key={item.label}
            className="relative"
            onMouseEnter={() => hasMenu && setOpenGroup(item.label)}
            onMouseLeave={() => hasMenu && setOpenGroup((current) => (current === item.label ? null : current))}
          >
            <Link
              href={item.href}
              className={active ? sectionNavActive : sectionNavIdle}
              aria-current={active ? "page" : undefined}
              aria-haspopup={hasMenu ? "menu" : undefined}
              aria-expanded={hasMenu ? openGroup === item.label : undefined}
            >
              <span>{item.label}</span>
              {hasMenu ? (
                <ChevronDown
                  className={`ml-1 h-3 w-3 shrink-0 transition-transform duration-150 ${
                    openGroup === item.label ? "rotate-180" : ""
                  }`}
                />
              ) : null}
              {active ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 -bottom-px h-[2px] rounded-full bg-apple-blue"
                />
              ) : null}
            </Link>

            {hasMenu && openGroup === item.label ? (
              <div className="absolute left-0 top-full z-40 pt-2" role="menu">
                <div className="min-w-[168px] animate-[menu-in_0.14s_ease] rounded-xl border border-black/[0.06] bg-white p-1.5 shadow-xl">
                  {item.items?.map((child) => {
                    const childActive =
                      pathname === child.href || pathname.startsWith(`${child.href}/`);
                    return (
                      <Link
                        key={child.href}
                        href={child.href}
                        role="menuitem"
                        className={`block whitespace-nowrap rounded-lg px-3 py-2 text-[13px] transition-colors ${
                          childActive
                            ? "bg-apple-canvas font-semibold text-zinc-900"
                            : "text-zinc-600 hover:bg-apple-canvas hover:text-zinc-900"
                        }`}
                      >
                        {child.label}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}
