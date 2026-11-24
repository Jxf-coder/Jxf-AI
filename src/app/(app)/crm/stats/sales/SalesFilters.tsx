"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Search } from "lucide-react";

import { Select } from "@/components/ui/select";
import { btnBlue, btnGhost, fieldLabel, input } from "@/components/knowledge/tokens";

export interface SalesStatsFilters {
  view: string;
  from: string;
  to: string;
  currency: string;
  owner: string;
}

const CURRENCIES = ["USD", "EUR", "CNY", "GBP", "JPY", "AUD", "CAD"];

export function SalesFilters({
  filters,
  owners,
}: {
  filters: SalesStatsFilters;
  owners: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState(filters);
  const ownerOptions = owners ?? [];

  function push(next: SalesStatsFilters) {
    const params = new URLSearchParams();
    params.set("view", next.view || "volume");
    for (const key of ["from", "to", "currency", "owner"] as const) {
      if (next[key]) {
        params.set(key, next[key]);
      }
    }
    startTransition(() => {
      router.push(`/crm/stats/sales?${params.toString()}`);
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
        <span className={fieldLabel}>签约开始</span>
        <input
          type="date"
          className={`${input} h-10`}
          value={draft.from}
          onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
        />
      </label>
      <label className="w-[146px]">
        <span className={fieldLabel}>签约结束</span>
        <input
          type="date"
          className={`${input} h-10`}
          value={draft.to}
          onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
        />
      </label>
      <label className="w-[120px]">
        <span className={fieldLabel}>币种</span>
        <Select
          field
          className="w-full"
          value={draft.currency}
          onValueChange={(value) => setDraft((current) => ({ ...current, currency: value }))}
          options={[
            { value: "", label: "全部币种" },
            ...CURRENCIES.map((code) => ({ value: code, label: code })),
          ]}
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
            ...ownerOptions.map((owner) => ({ value: owner.id, label: owner.name })),
          ]}
        />
      </label>
      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          className={btnGhost}
          disabled={pending}
          onClick={() => {
            const next = { ...draft, from: "", to: "", currency: "", owner: "" };
            setDraft(next);
            push(next);
          }}
        >
          重置
        </button>
        <button type="submit" className={btnBlue} disabled={pending}>
          <Search className="h-4 w-4" />
          {pending ? "查询中…" : "查询"}
        </button>
      </div>
    </form>
  );
}
