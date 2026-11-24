import Link from "next/link";

import {
  badge,
  btnBlue,
  btnGhost,
  card,
  headerRow,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";

const ENTRIES = [
  { href: "/crm/workbench", label: "工作台" },
  { href: "/crm/archives", label: "客户档案" },
  { href: "/crm/products", label: "产品档案" },
  { href: "/crm/quotes", label: "报价单" },
  { href: "/crm/contracts", label: "合同" },
];

/** 外贸 CRM 的 404：单条单据不存在、已删除或没有查看权限时统一落到这里 */
export default function CrmNotFound() {
  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>没有找到这条记录</h1>
          <p className={pageSubtitle}>
            它可能已被删除、编号有误，或当前账号没有查看权限。可以先回到列表重新查找。
          </p>
        </div>
        <span className={badge("muted")}>404</span>
      </div>

      <div className={`${card} mt-4`}>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link href="/crm/workbench" className={btnBlue}>
            返回工作台
          </Link>
          {ENTRIES.slice(1).map((entry) => (
            <Link key={entry.href} href={entry.href} className={btnGhost}>
              {entry.label}
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
