"use client";

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";

export interface ColumnResizeOptions<K extends string = string> {
  /**
   * 拖动时是否让相邻可见列反向补偿同样的宽度。
   * 默认 true，保持报价、合同等既有页面的行为。
   */
  compensateNeighbor?: boolean;
  /**
   * 级联调整：被拖列的宽度差依次转移给相邻可见列（默认先取右侧列，再取左侧列），
   * 保证表格总宽度不变，不会因为拖动某一列出现右侧空白或突然溢出。
   */
  cascade?: boolean;
  /** 级联调整时每列的最低宽度，未提供时按 64px 处理 */
  minWidthFor?: (key: K) => number;
}

const FALLBACK_MIN_WIDTH = 64;

/**
 * 表头分隔线拖动调宽：客户档案管理列表与联系记录表共用同一套事件逻辑，
 * 避免每个列表各写一份 mousemove / mouseup 绑定。
 *
 * 默认让「下一列」反向补偿同样的像素，保证分隔线之后的所有列位置不动；
 * 宽度上下限由调用方的列定义通过 clamp 决定，松手后由调用方自身的
 * localStorage 副作用负责持久化。
 */
export function useColumnResize<
  K extends string,
  T extends { key: K; width: number; visible: boolean },
>(
  settings: T[],
  setSettings: (updater: (current: T[]) => T[]) => void,
  clamp: (key: K, width: number) => number,
  options: ColumnResizeOptions<K> = {},
) {
  const { compensateNeighbor = true, cascade = false, minWidthFor } = options;
  const resizeRef = useRef<{ key: K; startX: number; startWidth: number } | null>(null);

  return function startResize(
    key: K,
    event: ReactMouseEvent<HTMLElement>,
    /** 1：分隔线右移变宽；-1：用于贴右边缘的操作列，左移变宽 */
    direction: 1 | -1 = 1,
  ) {
    event.preventDefault();
    const width = settings.find((item) => item.key === key)?.width ?? 120;
    resizeRef.current = { key, startX: event.clientX, startWidth: width };

    function onMove(moveEvent: MouseEvent) {
      const state = resizeRef.current;
      if (!state) {
        return;
      }
      const delta = (moveEvent.clientX - state.startX) * direction;
      setSettings((current) => {
        const index = current.findIndex((item) => item.key === state.key);
        if (index < 0) {
          return current;
        }
        const target = current[index];
        const desired = clamp(state.key, state.startWidth + delta);
        if (cascade) {
          return redistributeWidths(current, state.key, desired, minWidthFor);
        }
        if (!compensateNeighbor) {
          // 只移动被拖动的这条分隔线，其余列宽保持不变
          return current.map((item) =>
            item.key === state.key ? { ...item, width: desired } : item,
          );
        }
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

/**
 * 级联转移列宽：放大被拖列时，从右侧可见列开始依次借用宽度（最低 64px），
 * 右侧不够再向左借；缩小被拖列时把释放的宽度交给最近的可见列。
 * 整个过程保持总宽度不变。
 */
function redistributeWidths<K extends string, T extends { key: K; width: number; visible: boolean }>(
  current: T[],
  key: K,
  desired: number,
  minWidthFor?: (key: K) => number,
): T[] {
  const index = current.findIndex((item) => item.key === key);
  if (index < 0) {
    return current;
  }
  const target = current[index];
  const delta = desired - target.width;
  if (delta === 0) {
    return current;
  }
  const minOf = (itemKey: K) => minWidthFor?.(itemKey) ?? FALLBACK_MIN_WIDTH;
  // 先右后左：优先消耗/补给紧邻的右侧列，右侧没有可见列时再向左
  const neighbors: number[] = [];
  for (let i = index + 1; i < current.length; i += 1) {
    if (current[i].visible) {
      neighbors.push(i);
    }
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    if (current[i].visible) {
      neighbors.push(i);
    }
  }
  const widths = new Map<K, number>(current.map((item) => [item.key, item.width]));

  if (delta > 0) {
    let need = delta;
    for (const neighborIndex of neighbors) {
      if (need <= 0) {
        break;
      }
      const item = current[neighborIndex];
      const slack = item.width - minOf(item.key);
      if (slack <= 0) {
        continue;
      }
      const take = Math.min(slack, need);
      widths.set(item.key, item.width - take);
      need -= take;
    }
    widths.set(key, target.width + (delta - need));
  } else {
    const freed = -delta;
    widths.set(key, target.width - freed);
    const receiverIndex = neighbors[0];
    if (typeof receiverIndex === "number") {
      const receiver = current[receiverIndex];
      widths.set(receiver.key, receiver.width + freed);
    } else {
      // 没有任何其它可见列时保持原宽度，避免整表跳变
      widths.set(key, target.width);
    }
  }

  return current.map((item) => {
    const next = widths.get(item.key);
    return next === undefined || next === item.width ? item : { ...item, width: next };
  });
}

/**
 * 让可见列总宽度适配容器可用宽度：
 * - 容器够宽：按现有宽度占比放大铺满，避免右侧空白；
 * - 容器不足：按占比压缩到刚好适配，每列不低于 64px；
 * - 仅当容器宽度连所有可见列的最低宽度都放不下时，才保持最低宽度、
 *   由表格出现横向滚动条。
 * 隐藏列保留原宽度，不参与本次分配。
 */
export function fitColumnWidths<
  K extends string,
  T extends { key: K; width: number; visible: boolean },
>(
  settings: T[],
  available: number,
  minWidthFor: (key: K) => number,
): T[] {
  if (!Number.isFinite(available) || available <= 0) {
    return settings;
  }
  const visible = settings.filter((item) => item.visible);
  if (visible.length === 0) {
    return settings;
  }

  let minTotal = 0;
  for (const item of visible) {
    minTotal += minWidthFor(item.key);
  }
  const target = Math.max(Math.round(available), minTotal);

  // 按现有宽度占比缩放；低于最低宽度的列先固定，剩余空间再分给其它列
  const widths = new Map<K, number>();
  let flexible = visible.map((item) => {
    const min = minWidthFor(item.key);
    return { key: item.key, base: Math.max(min, Math.round(item.width)), min };
  });
  let remaining = target;
  for (let guard = 0; guard <= flexible.length + 1 && flexible.length > 0; guard += 1) {
    const baseTotal = flexible.reduce((sum, item) => sum + item.base, 0);
    const tooSmall = flexible.filter((item) => {
      const share =
        baseTotal > 0 ? (remaining * item.base) / baseTotal : remaining / flexible.length;
      return share < item.min;
    });
    if (tooSmall.length === 0) {
      break;
    }
    const fixedKeys = new Set(tooSmall.map((item) => item.key));
    for (const item of tooSmall) {
      widths.set(item.key, item.min);
      remaining -= item.min;
    }
    flexible = flexible.filter((item) => !fixedKeys.has(item.key));
  }
  if (flexible.length > 0) {
    const baseTotal = flexible.reduce((sum, item) => sum + item.base, 0);
    let assigned = 0;
    flexible.forEach((item, index) => {
      if (index === flexible.length - 1) {
        return;
      }
      const share =
        baseTotal > 0
          ? Math.floor((remaining * item.base) / baseTotal)
          : Math.floor(remaining / flexible.length);
      widths.set(item.key, share);
      assigned += share;
    });
    // 取整余数补到最后一列，保证总和严格等于目标宽度
    widths.set(flexible[flexible.length - 1].key, remaining - assigned);
  }

  let changed = false;
  const next = settings.map((item) => {
    if (!item.visible) {
      return item;
    }
    const width = widths.get(item.key) ?? item.width;
    if (width === item.width) {
      return item;
    }
    changed = true;
    return { ...item, width };
  });
  return changed ? next : settings;
}

/**
 * 监听表格容器的可用宽度，用于换算列宽动态上限与铺满分配。
 * 使用回调 ref 接收节点，兼容「骨架屏 → 真实表格」切换后才挂载的场景。
 */
export function useColumnViewport<T extends HTMLElement>() {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!node) {
      return;
    }
    const update = () => setWidth(node.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);

  return { ref: setNode, width };
}
