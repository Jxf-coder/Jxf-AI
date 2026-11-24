"use client";

import { useEffect } from "react";

import {
  badge,
  btnBlue,
  card,
  headerRow,
  pageSubtitle,
  pageTitle,
  pageWrap,
} from "@/components/knowledge/tokens";

/** 外贸 CRM 的错误边界：保留导航与页头，只替换内容区，避免整页白屏 */
export default function CrmError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        service: "web",
        msg: "crm_render_failed",
        error: error.message,
        digest: error.digest ?? null,
      }),
    );
  }, [error]);

  return (
    <section className={pageWrap}>
      <div className={headerRow}>
        <div>
          <h1 className={pageTitle}>页面加载失败</h1>
          <p className={pageSubtitle}>错误已记录。可先重试；若持续失败，请把页面地址与时间反馈给管理员。</p>
        </div>
        <span className={badge("error")}>ERROR</span>
      </div>

      <div className={`${card} mt-4`}>
        <p className="break-words text-[13px] leading-relaxed text-zinc-700">
          {error.message || "未知错误"}
          {error.digest ? `（digest: ${error.digest}）` : ""}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button type="button" className={btnBlue} onClick={reset}>
            重试
          </button>
          <a className="text-[13px] font-medium text-apple-blue hover:underline" href="/crm/workbench">
            返回工作台
          </a>
        </div>
      </div>
    </section>
  );
}
