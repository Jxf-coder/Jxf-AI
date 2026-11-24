"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Search } from "lucide-react";

import { Select } from "@/components/ui/select";
import { btnBlue, btnGhost, fieldLabel } from "@/components/knowledge/tokens";

const YEARS = Array.from({ length: 8 }, (_, index) => new Date().getFullYear() - index);
const MONTHS = Array.from({ length: 12 }, (_, index) => String(index + 1));

export function CountriesFilters({ year, month }: { year: string; month: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draftYear, setDraftYear] = useState(year);
  const [draftMonth, setDraftMonth] = useState(month);

  function push() {
    const params = new URLSearchParams({ year: draftYear, month: draftMonth });
    startTransition(() => {
      router.push(`/crm/stats/countries?${params.toString()}`);
    });
  }

  return (
    <form
      className="flex flex-wrap items-end gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        push();
      }}
    >
      <label className="w-[140px]">
        <span className={fieldLabel}>年份</span>
        <Select
          field
          className="w-full"
          value={draftYear}
          onValueChange={setDraftYear}
          options={YEARS.map((value) => ({ value: String(value), label: `${value} 年` }))}
        />
      </label>
      <label className="w-[120px]">
        <span className={fieldLabel}>月份</span>
        <Select
          field
          className="w-full"
          value={draftMonth}
          onValueChange={setDraftMonth}
          options={MONTHS.map((value) => ({ value, label: `${value} 月` }))}
        />
      </label>
      <div className="ml-auto flex items-center gap-2">
        <button
          type="button"
          className={btnGhost}
          disabled={pending}
          onClick={() => {
            const now = new Date();
            setDraftYear(String(now.getFullYear()));
            setDraftMonth(String(now.getMonth() + 1));
            startTransition(() => {
              router.push("/crm/stats/countries");
            });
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
