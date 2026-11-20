"use client";

import { useRef, type MouseEvent as ReactMouseEvent } from "react";

/**
 * 表头分隔线拖动调宽：客户档案管理列表与联系记录表共用同一套事件逻辑，
 * 避免每个列表各写一份 mousemove / mouseup 绑定。
 *
 * 拖动时让「下一列」反向补偿同样的像素，保证分隔线之后的所有列位置不动，
 * 不会出现拖一列、后面整排列跟着位移的情况。宽度上下限由调用方的
 * 列定义通过 clamp 决定，松手后由调用方自身的 localStorage 副作用负责持久化。
 */
export function useColumnResize<
  K extends string,
  T extends { key: K; width: number; visible: boolean },
>(
  settings: T[],
  setSettings: (updater: (current: T[]) => T[]) => void,
  clamp: (key: K, width: number) => number,
) {
  const resizeRef = useRef<{ key: K; startX: number; startWidth: number } | null>(null);

  return function startResize(key: K, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    const width = settings.find((item) => item.key === key)?.width ?? 120;
    resizeRef.current = { key, startX: event.clientX, startWidth: width };

    function onMove(moveEvent: MouseEvent) {
      const state = resizeRef.current;
      if (!state) {
        return;
      }
      const delta = moveEvent.clientX - state.startX;
      setSettings((current) => {
        const index = current.findIndex((item) => item.key === state.key);
        if (index < 0) {
          return current;
        }
        const target = current[index];
        const desired = clamp(state.key, state.startWidth + delta);
        const neighbor = current.slice(index + 1).find((item) => item.visible);
        if (!neighbor) {
          return current.map((item) =>
            item.key === state.key ? { ...item, width: desired } : item,
          );
        }
        // 邻居反向吸收同样宽度：分隔线右侧的列保持原位，只移动被拖的那条分隔线
        const wantedDelta = desired - target.width;
        const neighborWidth = clamp(neighbor.key, neighbor.width - wantedDelta);
        const absorbed = neighbor.width - neighborWidth;
        const targetWidth = clamp(state.key, target.width + absorbed);
        return current.map((item) => {
          if (item.key === state.key) {
            return { ...item, width: targetWidth };
          }
          if (item.key === neighbor.key) {
            return { ...item, width: neighborWidth };
          }
          return item;
        });
      });
    }

    function onUp() {
      resizeRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
}
