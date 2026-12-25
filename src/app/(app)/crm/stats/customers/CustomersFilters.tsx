"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Search } from "lucide-react";

import { Select } from "@/components/ui/select";
import { CountrySelect } from "@/components/crm/CountrySelect";
import { btnBlue, btnGhost, fieldLabel, input } from "@/components/knowledge/tokens";

export interface CustomerStatsFilters {
  dim: string;
  from: string;
  to: string;
  owner: string;
  customerType: string;
  region: string;
  source: string;
}

export function CustomersFilters({
  filters,
  owners,
  options,
}: {
  filters: CustomerStatsFilters;
  owners: { id: string; name: string }[];
  options: {
    customerType: { code: string; label: string }[];
    region: { code: string; label: string }[];
    source: { code: string; label: string }[];
  };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState(filters);

  const customerTypes = options?.customerType ?? [];
  const regions = options?.region ?? [];
  const sources = options?.source ?? [];

  function push(next: CustomerStatsFilters) {
    const params = new URLSearchParams();
    params.set("dim", next.dim || "owner");
    for (const key of ["from", "to", "owner", "customerType", "region", "source"] as const) {
      if (next[key]) {
        params.set(key, next[key]);
      }
    }
    startTransition(() => {
      router.push(`/crm/stats/customers?${params.toString()}`);
    });
  }

  return (
    <form
      className="flex flex-wrap items-end gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        push(draft);
      }}
    >
      <label className="w-[146px]">
        <span className={fieldLabel}>建档开始</span>
        <input
          type="date"
          className={`${input} h-10`}
          value={draft.from}
          onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
        />
      </label>
      <label className="w-[146px]">
        <span className={fieldLabel}>建档结束</span>
        <input
          type="date"
          className={`${input} h-10`}
          value={draft.to}
          onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
        />
      </label>
      <label className="w-[132px]">
        <span className={fieldLabel}>业务员</span>
        <Select
          field
          className="w-full"
          value={draft.owner}
          onValueChange={(value) => setDraft((current) => ({ ...current, owner: value }))}
          options={[
            { value: "", label: "全部业务员" },
            ...owners.map((owner) => ({ value: owner.id, label: owner.name })),
          ]}
        />
      </label>
      <label className="w-[124px]">
        <span className={fieldLabel}>客户类型</span>
        <Select
          field
          className="w-full"
          value={draft.customerType}
          onValueChange={(value) => setDraft((current) => ({ ...current, customerType: value }))}
          options={[
            { value: "", label: "全部类型" },
            ...customerTypes.map((item) => ({ value: item.code, label: item.label })),
          ]}
        />
      </label>
      <div className="w-[168px]">
        <span className={fieldLabel}>国家 / 地区</span>
        <CountrySelect
          className="w-full"
          variant="filter"
          value={draft.region}
          onValueChange={(value) => setDraft((current) => ({ ...current, region: value }))}
          options={regions}
          placeholder="国家：全部"
          emptyOptionLabel="国家：全部"
        />
      </div>
      <label className="w-[124px]">
        <span className={fieldLabel}>客户来源</span>
        <Select
          field
          className="w-full"
          value={draft.source}
          onValueChange={(value) => setDraft((current) => ({ ...current, source: value }))}
          options={[
            { value: "", label: "全部来源" },
            ...sources.map((item) => ({ value: item.code, label: item.label })),
          ]}
        />
      </label>
      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          className={btnGhost}
          disabled={pending}
          onClick={() => {
            const next = {
              ...draft,
              from: "",
              to: "",
              owner: "",
              customerType: "",
              region: "",
              source: "",
            };
            setDraft(next);
            push(next);
          }}
        >
          重置
        </button>
        <button type="submit" className={btnBlue} disabled={pending}>
          <Search className="h-4 w-4" />
          {pending ? "统计中…" : "统计"}
        </button>
      </div>
    </form>
  );
}
