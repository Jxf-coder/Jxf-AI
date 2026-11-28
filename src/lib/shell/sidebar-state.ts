/**
 * 侧栏折叠偏好的持久化 Cookie 名。
 *
 * 由客户端切换时写入，服务端 layout 读取后作为 Shell 初始状态，
 * 保证首屏（含新标签页打开）直接按收起/展开渲染，不出现「先展开再收起」闪烁。
 */
export const SIDEBAR_COLLAPSED_COOKIE = "jxf_sidebar_collapsed";
