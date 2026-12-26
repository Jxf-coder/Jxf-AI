/**
 * 顶栏铃铛计数刷新事件：写操作成功后通知客户端角标立即重新拉取计数，
 * 不依赖整页刷新（Shell 位于共享 layout，服务器 revalidate 当前页不会重渲染它）。
 */
export const BELL_REFRESH_EVENT = "jxf:bell-refresh";

export function requestBellRefresh(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(BELL_REFRESH_EVENT));
  }
}
