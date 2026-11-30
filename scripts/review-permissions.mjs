/**
 * P4-5 定期权限评审快照（只读，不改动授权数据）。
 *
 * 把两份只读报告合成一份可归档的 Markdown 快照：
 *   - report:grants          授权规模 + 过期 / 疑似应清理清单
 *   - report:permission-hotspots  近 N 天权限变更热点
 * 同时写出同名 .sha256 文件（内容哈希 + 生成时间），作为「留痕」证据。
 *
 * 用法：
 *   npm run review:permissions
 *   npm run review:permissions -- --days 30 --stale-days 90 --out docs/reviews
 *   npm run review:permissions -- --tenant <uuid>
 *   npm run review:permissions -- --keep 12        # 只保留最近 12 份快照（默认）
 *   npm run review:permissions -- --no-prune       # 不清理旧快照
 *
 * 说明：
 *   - 只读：不删除、不改动任何授权，也不写 audit_events；
 *   - 「留痕」= 快照文件 + 内容哈希 + 生成时间，审阅结论需人工填写；
 *   - 评审节奏：每月一次，由 L1 执行；快照默认保留最近 12 份（一年），超出部分按文件名时间戳清理；
 *   - 定期执行由外部调度（cron / 计划任务）负责，本脚本不做调度。
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) {
      continue;
    }
    const key = item.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      index += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const TENANT = typeof args.tenant === "string" ? args.tenant : process.env.JXF_TENANT_ID;
const DAYS = Number(args.days ?? 30);
const STALE_DAYS = Number(args["stale-days"] ?? 90);
const OUT_DIR = typeof args.out === "string" ? args.out : "docs/reviews";
// 快照保留份数：默认保留最近 12 份（D4 评审节奏 = 每月一次，即一年），--no-prune 可关闭清理
const RAW_KEEP = Number(args.keep ?? 12);
const KEEP = Number.isFinite(RAW_KEEP) && RAW_KEEP > 0 ? Math.floor(RAW_KEEP) : 12;
const NO_PRUNE = Boolean(args["no-prune"]);
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

if (!TENANT) {
  console.error("[review:permissions] 缺少租户：请设置 JXF_TENANT_ID 或传 --tenant <uuid>");
  process.exit(1);
}
if (!Number.isFinite(DAYS) || DAYS <= 0 || !Number.isFinite(STALE_DAYS) || STALE_DAYS < 0) {
  console.error("[review:permissions] --days 必须为正整数，--stale-days 必须为非负整数");
  process.exit(1);
}

/** 调用已有的只读报告脚本，拿到纯 JSON（--silent 去掉 npm 头部） */
function runReport(name, extraArgs) {
  const result = spawnSync(NPM, ["run", "--silent", name, "--", "--json", ...extraArgs], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: process.env,
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    const reason = String(result.stderr || "").trim().split("\n").slice(-3).join(" / ");
    throw new Error(`${name} 执行失败${reason ? `：${reason}` : ""}`);
  }
  try {
    return JSON.parse(String(result.stdout ?? "").trim());
  } catch {
    throw new Error(`${name} 未返回可解析的 JSON`);
  }
}

function cell(value) {
  const text = value === null || value === undefined || value === "" ? "—" : String(value);
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function table(headers, rows) {
  if (rows.length === 0) {
    return "（无）\n";
  }
  const lines = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ];
  return `${lines.join("\n")}\n`;
}

function buildMarkdown(grants, hotspots, generatedAt) {
  const effective = grants.effective ?? {};
  const expired = grants.expired ?? [];
  const suspected = grants.suspected ?? {};
  const stale = suspected.stale ?? [];
  const byAction = hotspots.byAction ?? [];
  const byActor = hotspots.byActor ?? [];
  const byTarget = hotspots.byTarget ?? [];
  const sharesTop = hotspots.shareHotspots ?? [];
  const daily = hotspots.daily ?? [];

  const parts = [];

  parts.push(`# 权限评审快照`);
  parts.push("");
  parts.push(`- 生成时间：${generatedAt}`);
  parts.push(`- 租户：${TENANT}`);
  parts.push(`- 口径：授权体检 stale-days=${STALE_DAYS}；变更热点窗口 days=${DAYS}`);
  parts.push(`- 数据来源：\`npm run report:grants\`、\`npm run report:permission-hotspots\`（均为只读）`);
  parts.push("");
  parts.push("> 本文件只提供事实清单；「审阅结论 / 处理动作」需 L1 人工填写并签字。");
  parts.push("");

  parts.push(`## 一、授权规模`);
  parts.push("");
  parts.push(
    table(
      ["模板授权", "用户级授权（生效中）", "数据范围例外", "资源共享", "AI 员工授权"],
      [
        [
          effective.template_grants,
          effective.user_grants,
          effective.scope_grants,
          effective.shares,
          effective.ai_grants,
        ],
      ],
    ),
  );

  parts.push(`## 二、需要关注`);
  parts.push("");
  parts.push(
    `**本月可清理：${stale.length} 条**（过期超过 ${STALE_DAYS} 天，可用 \`npm run audit:grants -- --fix-expired --stale-days ${STALE_DAYS}\` 手动清理；过期未超阈值的 ${expired.length - stale.length} 条继续保留）`,
  );
  parts.push("");
  parts.push(`### 2.1 已过期（${expired.length}）`);
  parts.push("");
  parts.push(
    table(
      ["来源", "被授权人", "能力", "过期时间", "超期天数"],
      expired.map((row) => [row.source, row.grantee, row.capability, row.expired_at, row.days_overdue]),
    ),
  );

  parts.push(`### 2.2 过期超过 ${STALE_DAYS} 天（${stale.length}）`);
  parts.push("");
  parts.push(
    table(
      ["来源", "被授权人", "能力", "过期时间", "超期天数"],
      stale.map((row) => [row.source, row.grantee, row.capability, row.expired_at, row.days_overdue]),
    ),
  );

  const inactiveMembers = suspected.inactiveMembers ?? [];
  parts.push(`### 2.3 无在岗任用但仍有授权（${inactiveMembers.length}）`);
  parts.push("");
  parts.push(
    table(
      ["来源", "账号", "能力"],
      inactiveMembers.map((row) => [row.source, row.grantee, row.capability]),
    ),
  );

  const inactiveAgents = suspected.inactiveAgents ?? [];
  parts.push(`### 2.4 授权给未上线 AI 员工（${inactiveAgents.length}）`);
  parts.push("");
  parts.push(
    table(
      ["AI 员工", "状态", "授权条数"],
      inactiveAgents.map((row) => [row.name, row.status, row.grants]),
    ),
  );

  const archivedShares = suspected.archivedShares ?? [];
  parts.push(`### 2.5 共享指向已归档客户（${archivedShares.length}）`);
  parts.push("");
  parts.push(
    table(
      ["客户编号", "客户名称", "被共享人", "能力", "归档时间"],
      archivedShares.map((row) => [row.code, row.account_name, row.grantee, row.capability, row.archived_at]),
    ),
  );

  parts.push(`## 三、近 ${DAYS} 天权限变更热点`);
  parts.push("");
  parts.push(`### 3.1 按动作`);
  parts.push("");
  parts.push(
    table(
      ["动作", "次数", "操作者数"],
      byAction.map((row) => [row.action, row.events, row.actors]),
    ),
  );
  parts.push(`### 3.2 操作者`);
  parts.push("");
  parts.push(
    table(
      ["操作者", "次数", "动作种类"],
      byActor.map((row) => [row.actor, row.events, row.action_kinds]),
    ),
  );
  parts.push(`### 3.3 被调整成员`);
  parts.push("");
  parts.push(
    table(
      ["对象类型", "成员", "次数"],
      byTarget.map((row) => [row.target_kind, row.target_label, row.events]),
    ),
  );
  parts.push(`### 3.4 资源共享`);
  parts.push("");
  parts.push(
    table(
      ["被共享成员", "次数"],
      sharesTop.map((row) => [row.grantee, row.events]),
    ),
  );
  parts.push(`### 3.5 按天趋势`);
  parts.push("");
  parts.push(
    table(
      ["日期", "次数"],
      daily.map((row) => [row.day, row.events]),
    ),
  );
  parts.push(
    `> 口径提示：权限拒绝（permission_denied）只写结构化日志，不在 audit_events 中，本快照不含拒绝热点。`,
  );
  parts.push("");

  parts.push(`## 四、审阅记录`);
  parts.push("");
  parts.push(table(["审阅人", "审阅日期", "结论", "处理动作", "复核时间"], [["", "", "", "", ""]]));
  parts.push("");

  return parts.join("\n");
}

function timestamp(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/**
 * 只清理本脚本生成的快照：文件名严格匹配 permission-review-YYYYMMDD-HHmmss.md(.sha256)。
 * 保留最近 keep 份（按时间戳倒序），其余成对删除；返回被删除的文件名。
 */
function pruneSnapshots(outDir, keep) {
  if (!Number.isFinite(keep) || keep <= 0) {
    return [];
  }
  const names = readdirSync(outDir).filter((name) =>
    /^permission-review-\d{8}-\d{6}\.md(?:\.sha256)?$/.test(name),
  );
  const bases = [...new Set(names.map((name) => name.replace(/\.sha256$/, "")))].sort().reverse();
  const removed = [];
  for (const base of bases.slice(keep)) {
    for (const file of [base, `${base}.sha256`]) {
      try {
        unlinkSync(join(outDir, file));
        removed.push(file);
      } catch {
        // 文件不存在或已清理：忽略
      }
    }
  }
  return removed;
}

async function main() {
  const grants = runReport("report:grants", ["--tenant", TENANT, "--stale-days", String(STALE_DAYS)]);
  const hotspots = runReport("report:permission-hotspots", [
    "--tenant",
    TENANT,
    "--days",
    String(DAYS),
  ]);

  const generatedAt = new Date();
  const markdown = buildMarkdown(grants, hotspots, generatedAt.toISOString());
  const digest = createHash("sha256").update(markdown, "utf8").digest("hex");

  const outDir = resolve(process.cwd(), OUT_DIR);
  mkdirSync(outDir, { recursive: true });
  const baseName = `permission-review-${timestamp(generatedAt)}`;
  const mdPath = join(outDir, `${baseName}.md`);
  const shaPath = join(outDir, `${baseName}.md.sha256`);

  writeFileSync(mdPath, markdown, "utf8");
  writeFileSync(
    shaPath,
    `${digest}  ${baseName}.md\ngenerated_at=${generatedAt.toISOString()}\ntenant=${TENANT}\nstale_days=${STALE_DAYS}\ndays=${DAYS}\n`,
    "utf8",
  );

  console.log(`[review:permissions] 已生成评审快照：${mdPath}`);
  console.log(`[review:permissions] 内容哈希：${digest}`);
  console.log(
    `[review:permissions] 本月可清理：${(grants.suspected?.stale ?? []).length} 条（过期超过 ${STALE_DAYS} 天）；已过期合计 ${(grants.expired ?? []).length} 条`,
  );
  const removed = NO_PRUNE ? [] : pruneSnapshots(outDir, KEEP);
  if (!NO_PRUNE) {
    console.log(
      `[review:permissions] 快照保留最近 ${KEEP} 份${removed.length > 0 ? `，已清理 ${removed.length} 个旧文件：${removed.join(", ")}` : "，暂无需要清理的旧快照"}`,
    );
  }
  console.log(
    `[review:permissions] 关注项：过期 ${(grants.expired ?? []).length} / 无在岗任用 ${(grants.suspected?.inactiveMembers ?? []).length} / 未上线 AI ${(grants.suspected?.inactiveAgents ?? []).length} / 已归档共享 ${(grants.suspected?.archivedShares ?? []).length}`,
  );
  console.log(
    `[review:permissions] 近 ${DAYS} 天变更事件：${(hotspots.byAction ?? []).reduce((sum, row) => sum + Number(row.events ?? 0), 0)} 条`,
  );
  console.log(`[review:permissions] 请把快照交给 L1 审阅，并在「四、审阅记录」填写结论。`);
}

main().catch((error) => {
  console.error(`[review:permissions] 失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
