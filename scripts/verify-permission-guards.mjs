/**
 * P4 守卫覆盖检查：扫描所有 Server Action、Route Handler 与导出的 MCP 工具。
 *
 * 规则：每个导出入口都必须调用 requireContextPermission() / requirePermission()，
 * 或调用「已受守卫的本地 / 跨文件助手」。跨文件追踪只沿本地导入（@/ 与相对路径），
 * 不做正则猜名字，避免把任意库调用当成守卫。
 *
 * 公开探针、认证框架入口、纯上下文切换与「仅靠 RLS 只读」的入口必须列入白名单并注明原因。
 *
 * 运行：npm run verify:guards
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const ROOT = resolve(process.cwd(), "src", "app");
const SRC_ROOT = resolve(process.cwd(), "src");

/**
 * Server Action / Route Handler 之外的导出能力入口。
 * MCP 工具不在 src/app 下，但每个 run 都直接读写业务数据，必须同样过守卫。
 */
const CAPABILITY_FILES = [resolve(process.cwd(), "src", "lib", "mcp", "tools.ts")];
const CAPABILITY_PATTERN = /const\s+([A-Za-z0-9_]+)\s*:\s*McpToolDefinition\s*=/g;

/**
 * 允许不接权限守卫的入口。
 * reason 必须写清为什么不属于业务写入口，避免白名单变成永久豁免区。
 */
const WHITELIST = new Map([
  [
    "src/app/(app)/actions.ts::switchActiveDepartment",
    "仅切换 httpOnly 的当前部门 Cookie，服务端校验任用归属，不写业务数据",
  ],
  [
    "src/app/api/auth/[...nextauth]/route.ts::GET",
    "Auth.js 框架入口，认证链路自身负责身份校验",
  ],
  [
    "src/app/api/auth/[...nextauth]/route.ts::POST",
    "Auth.js 框架入口，认证链路自身负责身份校验",
  ],
  [
    "src/app/api/health/route.ts::GET",
    "公开就绪探针，供容器编排与负载均衡使用（P0）",
  ],
  [
    "src/app/api/health/live/route.ts::GET",
    "公开存活探针，不依赖数据库与身份（P0）",
  ],
  [
    "src/app/(app)/knowledge/actions.ts::loadRunDetailAction",
    "只读入库批次详情：withUserContext + RLS 逐行判定，越权 0 行按不存在处理",
  ],
  [
    "src/app/(app)/knowledge/cards/actions.ts::loadEvidenceDocumentsAction",
    "只读证据候选文档：withUserContext + RLS 逐行过滤",
  ],
  [
    "src/app/(app)/knowledge/cards/actions.ts::loadEvidenceChunksAction",
    "只读证据候选切片：withUserContext + RLS 逐行过滤",
  ],
  [
    "src/app/api/knowledge/documents/[id]/route.ts::GET",
    "原始文件只读下载：RLS 校验可见性，越权与不存在统一 404",
  ],
  [
    "src/app/api/crm/documents/[id]/route.ts::GET",
    "客户附件只读下载：RLS 跟随 crm_accounts 判可见性，越权与不存在统一 404",
  ],
  [
    "src/app/api/mcp/route.ts::POST",
    "MCP 端点：Bearer 令牌按 hash 反查并绑定在岗任用，工具 scope 与权限点均在工具内校验",
  ],
  [
    "src/app/api/mcp/route.ts::GET",
    "无状态 MCP 端点的非 POST 方法，固定返回 405，不读写数据",
  ],
  [
    "src/app/api/mcp/route.ts::DELETE",
    "无状态 MCP 端点不维护会话，固定返回 405，不读写数据",
  ],
  [
    "src/app/api/metrics/route.ts::GET",
    "只读聚合指标：SECURITY DEFINER 函数仅返回计数，无明细；配置 METRICS_TOKEN 后强制 Bearer 校验，生产环境缺少令牌时 fail-closed 返回 503",
  ],
  [
    "src/app/api/webhooks/pipelines/[id]/route.ts::POST",
    "外部 Webhook：每产线独立令牌（库内只存 SHA-256 哈希，恒定时间比较），以产线发起人上下文运行",
  ],
  [
    "src/app/(app)/crm/archives/[id]/share-actions.ts::shareAccountRead",
    "客户只读共享：函数内显式校验 L1 或客户负责人，且只允许 read 能力，写与管理仍走权限中心",
  ],
  [
    "src/app/(app)/crm/archives/[id]/share-actions.ts::unshareAccountRead",
    "撤销客户只读共享：函数内显式校验 L1 或客户负责人，只允许撤销 read 能力",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::setMailRead",
    "已读标记走 SECURITY DEFINER 函数 app.mail_messages_set_read，按邮件所属账号四层规则判定，只更新 is_read",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::moveMailMessages",
    "移动文件夹由 mail_accounts 写策略与邮件可见性在库内判定，更新 0 行视为无权",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::deleteMailMessages",
    "彻底删除只允许垃圾箱内且需管理者，删除策略与附件归属在库内判定",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::openMailMessage",
    "只读打开邮件：withUserContext + RLS 按所属邮箱判定可见性，越权按不存在处理",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::listCrmContacts",
    "只读联系人候选：withUserContext + RLS 跟随 crm_accounts 可见性",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::syncMailAccount",
    "同步只挑选 app.can_manage_mail_account() 为真的邮箱，无权邮箱在 SQL 层被过滤",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::listMailBackfillTasks",
    "只读补拉任务：withUserContext + RLS 按创建者或邮箱管理者过滤",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::cancelMailBackfill",
    "取消补拉由 RLS 更新策略限制为创建者或邮箱管理者，with check 只允许 status='cancelled'",
  ],
  [
    "src/app/api/mail/attachments/[id]/route.ts::GET",
    "邮件附件只读下载：RLS 按所属邮箱判定可见性，越权与不存在统一 404",
  ],
  [
    "src/app/api/mail/messages/route.ts::GET",
    "邮件列表只读：withUserContext + mail_messages RLS 逐行判定，无邮件权限时返回 403，不写业务数据",
  ],
  [
    "src/app/api/mail/pulse/route.ts::GET",
    "邮件同步状态只读：仅返回当前用户可见邮箱的 last_sync_at 与租约占用，无明细、不写业务数据",
  ],
  [
    "src/app/api/mail/events/route.ts::GET",
    "邮件变更 SSE：会话校验后只按租户订阅 pg_notify，下行事件仅含变更类型，不含主题/正文/地址；MAIL_SSE_ENABLED=0 时 404",
  ],
  [
    "src/app/(app)/crm/mail/actions.ts::requestMailSync",
    "只登记后台收信请求：更新条件带 app.can_manage_mail_account()，无权邮箱在 SQL 层被过滤",
  ],
  [
    "src/app/api/mail/signature/image/[id]/route.ts::GET",
    "签名图片只读：查询条件带 user_id=当前用户，别人的签名一律 404",
  ],
  [
    "src/app/api/mail/compose/image/route.ts::POST",
    "写信正文图片上传：会话鉴权后只落盘到本人 compose-images 目录并返回站内相对地址，不读写业务表；类型限 PNG/JPG/GIF/WEBP 且不超过 5MB",
  ],
  [
    "src/app/(app)/crm/products/actions.ts::loadProductPricing",
    "只读敏感价格：app.product_pricing 在库内按 trade:price_read / trade:floor_price_read 与部门可见性返回，无权限返回 null",
  ],
  [
    "src/app/(app)/crm/products/actions.ts::loadProductPrices",
    "只读多价格表：withUserContext + product_prices RLS 跟随产品可见性，越权返回空结果",
  ],
  [
    "src/app/api/crm/products/image/[id]/route.ts::GET",
    "产品图片只读：RLS 按产品可见范围判定，越权与不存在统一 404",
  ],
  [
    "src/app/(app)/crm/quotes/form-actions.ts::loadQuoteDocuments",
    "报价相关文档只读列表：withUserContext + quote_documents RLS 跟随报价可见性，越权返回空列表",
  ],
  [
    "src/app/api/crm/quotes/documents/[id]/route.ts::GET",
    "报价相关文档只读下载：RLS 跟随报价可见性，越权与不存在统一 404",
  ],
  [
    "src/app/api/crm/quotes/evidence/[id]/route.ts::GET",
    "客户确认证据只读下载：RLS 跟随报价可见性，越权与不存在统一 404",
  ],
  [
    "src/app/(app)/crm/contracts/form-actions.ts::loadContractDocuments",
    "合同相关文件只读列表：withUserContext + contract_documents RLS 跟随合同可见性，越权返回空列表",
  ],
  [
    "src/app/api/crm/contracts/documents/[id]/route.ts::GET",
    "合同相关文件只读下载：RLS 跟随合同可见性，越权与不存在统一 404",
  ],
  [
    "src/app/(app)/knowledge/actions.ts::searchTreeAction",
    "只读目录标题搜索：withUserContext 内查询 documents / knowledge_cards，可见性完全由 RLS 判定",
  ],
  [
    "src/app/(app)/crm/archives/[id]/inquiry-actions.ts::extractInquiryFromMails",
    "只读询盘提取：先查 crm_accounts（RLS 判客户可见），再查 mail_messages（RLS 按所属邮箱判定），不写业务数据",
  ],
  [
    "src/app/(app)/crm/mail/compose/actions.ts::searchMailRecipients",
    "只读收件人联想：withUserContext + crm_contacts / crm_accounts RLS，只返回邮箱与姓名",
  ],
  [
    "src/app/(app)/crm/mail/compose/actions.ts::searchComposeAccounts",
    "只读客户检索：SQL 内固定私海/共享范围（privateAccountScopeSql）+ RLS，公海未领用与他人私海不返回",
  ],
  [
    "src/app/(app)/crm/mail/compose/actions.ts::loadComposeAccountMethods",
    "只读客户联系方式：SQL 内固定私海/共享范围 + RLS，无权时返回 data=null",
  ],
  [
    "src/app/(app)/crm/quotes/approval-actions.ts::submitQuoteForApproval",
    "写状态只经 SECURITY DEFINER 函数 app.quote_submit：库内校验本人/可写部门/等级，并写审批轨迹",
  ],
  [
    "src/app/(app)/crm/quotes/approval-actions.ts::withdrawQuoteApproval",
    "写状态只经 SECURITY DEFINER 函数 app.quote_withdraw：库内限制提交人本人或 L1 且仅待审批状态",
  ],
  [
    "src/app/(app)/crm/quotes/approval-actions.ts::decideQuoteApproval",
    "写状态只经 SECURITY DEFINER 函数 app.quote_decide：库内校验审批等级、部门写范围与不得自审",
  ],
  [
    "src/app/(app)/crm/accounts/merged/actions.ts::fetchMergeAuditChanges",
    "已合并档案审计变更只读：先过 JXF_MERGE_ARCHIVE_USER_IDS 单用户白名单，再经 withUserContext + RLS 读 crm_accounts，越权按不存在处理",
  ],
  [
    "src/app/(app)/me/notifications/actions.ts::markNotificationRead",
    "只把本人通知置为已读：UPDATE 由 RLS 限定 user_id = 当前用户，越权更新 0 行，不涉及业务数据",
  ],
  [
    "src/app/(app)/me/notifications/actions.ts::markAllNotificationsRead",
    "一键已读同样由 RLS 限定本人通知，越权更新 0 行，不涉及业务数据",
  ],
]);

const FUNCTION_PATTERN = /export\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)/g;
const EXPORT_ARROW_PATTERN =
  /export\s+const\s+([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_]+)\s*=>/g;
const ROUTE_CONST_PATTERN = /export\s+const\s*\{([^}]+)\}\s*=\s*handlers/g;
const IMPORT_PATTERN = /import\s*(?:type\s*)?\{([^}]+)\}\s*from\s*["']([^"']+)["']/g;
/**
 * 守卫入口：requirePermission / requireContextPermission / requireProtectedCapability，
 * 以及包装了守卫的领域助手（命名必须以 Permission / Capability 结尾，且内部调用前者）。
 */
const GUARD_CALL_PATTERN = /\brequire[A-Za-z]*(?:Permission|Capability)\s*\(/;
/** 直接抛 PermissionDeniedError 同样视为守卫（如 assertCanManage / L1-only 审批） */
const GUARD_THROW_PATTERN = /\bthrow\s+new\s+PermissionDeniedError\s*\(/;

const moduleCache = new Map();

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** 解析 @/ 与相对路径；只认本地模块，外部包一律返回 null */
function resolveImport(spec, fromFile) {
  let base;
  if (spec.startsWith("@/")) {
    base = join(SRC_ROOT, spec.slice(2));
  } else if (spec.startsWith(".")) {
    base = resolve(dirname(fromFile), spec);
  } else {
    return null;
  }

  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (isFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** 同一文件内的本地函数体：用于识别多个导出入口共用同一个受守卫的包装函数 */
function collectLocalFunctions(source) {
  const map = new Map();
  const pattern = /(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/g;
  for (const match of source.matchAll(pattern)) {
    const start = match.index ?? 0;
    const next = source.indexOf("\nexport ", start + match[0].length);
    map.set(match[1], source.slice(start, next === -1 ? source.length : next));
  }
  return map;
}

function collectImports(source, file) {
  const map = new Map();
  for (const match of source.matchAll(IMPORT_PATTERN)) {
    const target = resolveImport(match[2], file);
    if (!target) {
      continue;
    }
    for (const raw of match[1].split(",")) {
      const cleaned = raw.trim().replace(/^type\s+/, "");
      if (!cleaned) {
        continue;
      }
      const [original, local = original] = cleaned.split(/\s+as\s+/);
      map.set(local.trim(), { file: target, name: original.trim() });
    }
  }
  return map;
}

function collectExports(source) {
  const map = new Map();
  for (const pattern of [FUNCTION_PATTERN, EXPORT_ARROW_PATTERN]) {
    for (const match of source.matchAll(pattern)) {
      const start = match.index ?? 0;
      const next = source.indexOf("\nexport ", start + match[0].length);
      map.set(match[1], source.slice(start, next === -1 ? source.length : next));
    }
  }
  return map;
}

function loadModule(file) {
  if (moduleCache.has(file)) {
    return moduleCache.get(file);
  }
  const source = readFileSync(file, "utf8");
  const module = {
    file,
    source,
    locals: collectLocalFunctions(source),
    imports: collectImports(source, file),
    exports: collectExports(source),
  };
  moduleCache.set(file, module);
  return module;
}

function isGuarded(body, module, seen = new Set()) {
  if (GUARD_CALL_PATTERN.test(body) || GUARD_THROW_PATTERN.test(body)) {
    return true;
  }

  for (const [name, localBody] of module.locals) {
    if (seen.has(`local:${module.file}:${name}`)) {
      continue;
    }
    if (new RegExp(`\\b${name}\\s*\\(`).test(body)) {
      seen.add(`local:${module.file}:${name}`);
      if (isGuarded(localBody, module, seen)) {
        return true;
      }
    }
  }

  for (const [localName, target] of module.imports) {
    if (!new RegExp(`\\b${localName}\\s*\\(`).test(body)) {
      continue;
    }
    const key = `module:${target.file}:${target.name}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const targetModule = loadModule(target.file);
    const targetBody = targetModule.exports.get(target.name);
    if (targetBody && isGuarded(targetBody, targetModule, seen)) {
      return true;
    }
  }

  return false;
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...walk(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

function toKey(file, name) {
  const rel = relative(process.cwd(), file).split(sep).join("/");
  return `${rel}::${name}`;
}

function collectEntries(source, patterns = [FUNCTION_PATTERN, EXPORT_ARROW_PATTERN]) {
  const entries = [];

  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1];
      const start = match.index ?? 0;
      const next = source.indexOf("\nexport ", start + match[0].length);
      entries.push({ name, body: source.slice(start, next === -1 ? source.length : next) });
    }
  }

  for (const match of source.matchAll(ROUTE_CONST_PATTERN)) {
    for (const rawName of match[1].split(",")) {
      const name = rawName.trim();
      if (name) {
        entries.push({ name, body: "" });
      }
    }
  }

  return entries;
}

const files = walk(ROOT).filter(
  (file) => file.endsWith("actions.ts") || file.endsWith("route.ts"),
);

const scans = [
  ...files.map((file) => ({ file, patterns: undefined })),
  ...CAPABILITY_FILES.filter(isFile).map((file) => ({ file, patterns: [CAPABILITY_PATTERN] })),
];

let total = 0;
let covered = 0;
const whitelisted = [];
const uncovered = [];

for (const { file, patterns } of scans) {
  const source = readFileSync(file, "utf8");
  const module = loadModule(file);
  for (const entry of collectEntries(source, patterns)) {
    total += 1;
    const guarded = isGuarded(entry.body, module);

    if (guarded) {
      covered += 1;
      continue;
    }

    const key = toKey(file, entry.name);
    if (WHITELIST.has(key)) {
      whitelisted.push(key);
      continue;
    }

    uncovered.push(key);
  }
}

for (const key of whitelisted) {
  console.log(`[SKIP] ${key} :: ${WHITELIST.get(key)}`);
}

if (uncovered.length > 0) {
  for (const key of uncovered) {
    console.error(`[FAIL] ${key} 未接入权限守卫`);
  }
  console.error(
    `\n[guards] files=${scans.length} entries=${total} covered=${covered} whitelisted=${whitelisted.length} uncovered=${uncovered.length}`,
  );
  process.exitCode = 1;
} else {
  console.log(
    `\n[guards] files=${scans.length} entries=${total} covered=${covered} whitelisted=${whitelisted.length} uncovered=0`,
  );
}
