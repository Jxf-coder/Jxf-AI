"use client";

import { useEffect, useRef, useState } from "react";

export type ToastTone = "success" | "error" | "info";

interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  leaving: boolean;
}

type ToastListener = (item: ToastItem) => void;

const listeners = new Set<ToastListener>();
let nextId = 1;

/** 全局轻提示：悬浮页面顶部居中，5 秒后淡出，点击立即消失，不占布局空间 */
export function toast(message: string, tone: ToastTone = "success"): void {
  if (!message) {
    return;
  }
  const item: ToastItem = { id: nextId++, message, tone, leaving: false };
  listeners.forEach((listener) => listener(item));
}

const TONE_CLASS: Record<ToastTone, string> = {
  success: "text-[color:var(--ok)]",
  error: "text-[color:var(--error)]",
  info: "text-apple-blue",
};

const LAYER =
  "pointer-events-none fixed inset-x-0 top-4 z-toast flex flex-col items-center gap-2 px-4";

/** 队列项外壳：与旧 `.toast` 规则逐值一致，只把进出场动画改为两个互斥类 */
const ITEM =
  "pointer-events-auto max-w-[min(32rem,92vw)] cursor-pointer rounded-full bg-white/[0.94] px-[0.9375rem] py-2 " +
  "text-center text-[0.8125rem] font-medium leading-[1.45] break-words " +
  "shadow-[var(--shadow-pop),var(--hairline)] backdrop-blur-[24px] backdrop-saturate-[1.8]";
const ENTER = "animate-[toast-in_0.18s_ease]";
const LEAVE = "animate-[toast-out_0.22s_ease_forwards]";

export function ToastViewport() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>[]>());

  useEffect(() => {
    function clearItem(id: number) {
      const pending = timers.current.get(id) ?? [];
      pending.forEach(clearTimeout);
      timers.current.delete(id);
    }

    function dismiss(id: number) {
      clearItem(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
    }

    function handle(item: ToastItem) {
      setItems((prev) => [...prev.slice(-2), item]);
      const exitTimer = setTimeout(() => {
        setItems((prev) =>
          prev.map((row) => (row.id === item.id ? { ...row, leaving: true } : row)),
        );
        const removeTimer = setTimeout(() => dismiss(item.id), 220);
        timers.current.set(item.id, [removeTimer]);
      }, 5000);
      timers.current.set(item.id, [exitTimer]);
    }

    listeners.add(handle);
    return () => {
      listeners.delete(handle);
      timers.current.forEach((pending) => pending.forEach(clearTimeout));
      timers.current.clear();
    };
  }, []);

  // 点击页面任意位置（含轻提示本身）立即收起
  // 延迟注册：避免把「触发 toast 的那一次点击」也算作关闭点击
  useEffect(() => {
    if (items.length === 0) {
      return;
    }
    function handleClick() {
      timers.current.forEach((pending) => pending.forEach(clearTimeout));
      timers.current.clear();
      setItems([]);
    }
    const register = window.setTimeout(() => {
      window.addEventListener("click", handleClick);
    }, 0);
    return () => {
      window.clearTimeout(register);
      window.removeEventListener("click", handleClick);
    };
  }, [items.length]);

  if (items.length === 0) {
    return null;
  }

  return (
    <div aria-live="polite" className={LAYER}>
      {items.map((item) => (
        <div
          key={item.id}
          role="status"
          className={`${ITEM} ${TONE_CLASS[item.tone]} ${item.leaving ? LEAVE : ENTER}`}
        >
          {item.message}
        </div>
      ))}
    </div>
  );
}
