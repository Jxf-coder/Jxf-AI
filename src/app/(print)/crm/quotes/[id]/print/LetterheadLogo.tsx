"use client";

import { useState } from "react";

/** 信纸 LOGO：加载失败时降级为文字占位，避免出现破图 */
export function LetterheadLogo({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-zinc-300 bg-zinc-50 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-400">
        Logo
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className="h-14 w-auto max-w-[180px] object-contain"
    />
  );
}
