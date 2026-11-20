import AccountsPage from "../accounts/AccountsPage";

export const dynamic = "force-dynamic";

/** 公共客户领用：页内两个 Tab，公共池与重点池共用同一套列表能力 */
export default async function CrmPoolPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const tab = Array.isArray(raw.tab) ? raw.tab[0] : raw.tab;
  return <AccountsPage view={tab === "key" ? "key" : "pool"} searchParams={searchParams} />;
}
