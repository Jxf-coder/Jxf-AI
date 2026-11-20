import { redirect } from "next/navigation";

import AccountsPage from "./AccountsPage";

export const dynamic = "force-dynamic";

export default async function CrmAccountsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  // 兼容旧链接：公共池/重点池已拆成独立页面
  const legacyView = Array.isArray(raw.view) ? raw.view[0] : raw.view;
  if (legacyView === "pool" || legacyView === "key") {
    redirect(legacyView === "key" ? "/crm/pool?tab=key" : "/crm/pool");
  }

  return <AccountsPage view="mine" searchParams={Promise.resolve(raw)} />;
}
