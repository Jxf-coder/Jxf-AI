/**
 * 等级权限上限一致性校验。
 *
 * 默认只比较「生成文件」与 catalog.ts 的 LEVEL_CEILING 是否一致；
 * 追加 --db 时再对比本地数据库的 permission_level_ceilings 表。
 *
 * 运行：npm run verify:permission-ceilings [-- --db]
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

import {
  buildCeilingSql,
  CEILING_SQL_RELATIVE,
  expectedCeilingRows,
} from "./lib/permission-ceilings.mjs";

let failed = false;

const file = resolve(process.cwd(), CEILING_SQL_RELATIVE);
const expected = buildCeilingSql();
const actual = readFileSync(file, "utf8");

if (actual !== expected) {
  const expectedLines = expected.split("\n");
  const actualLines = actual.split("\n");
  let index = 0;
  const max = Math.max(expectedLines.length, actualLines.length);
  while (index < max && expectedLines[index] === actualLines[index]) {
    index += 1;
  }
  console.error(`[ceilings] 生成文件已过期：${CEILING_SQL_RELATIVE}`);
  console.error(`  首个差异行 ${index + 1}`);
  console.error(`  期望：${expectedLines[index] ?? "<EOF>"}`);
  console.error(`  实际：${actualLines[index] ?? "<EOF>"}`);
  console.error("  请运行 npm run generate:permission-ceilings");
  failed = true;
} else {
  console.log(`[ceilings] 生成文件与 catalog 一致（${expectedCeilingRows().length} 行）`);
}

if (process.argv.includes("--db")) {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) {
    console.error("[ceilings] 缺少 .env，无法执行 --db 校验");
    failed = true;
  } else {
    const env = {};
    for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
      if (match) {
        env[match[1]] = match[2].trim();
      }
    }
    const { Pool } = await import("pg");
    const url = new URL(env.APP_DATABASE_URL);
    const pool = new Pool({
      host: url.hostname,
      port: Number(env.POSTGRES_PORT || url.port || 5432),
      database: env.POSTGRES_DB || decodeURIComponent(url.pathname.replace(/^\//, "")),
      user: env.POSTGRES_USER,
      password: env.POSTGRES_PASSWORD,
      max: 1,
    });
    try {
      const { rows } = await pool.query(
        "select level::text as level, permission_key from permission_level_ceilings order by level, permission_key",
      );
      const expectedRows = expectedCeilingRows()
        .map(([level, key]) => `${level}|${key}`)
        .sort();
      const actualRows = rows.map((row) => `${row.level}|${row.permission_key}`).sort();
      const missing = expectedRows.filter((key) => !actualRows.includes(key));
      const extra = actualRows.filter((key) => !expectedRows.includes(key));
      if (missing.length > 0 || extra.length > 0) {
        console.error(`[ceilings] 数据库与 catalog 不一致：缺少 ${missing.length} 行、多余 ${extra.length} 行`);
        for (const key of missing.slice(0, 10)) console.error(`  缺少：${key}`);
        for (const key of extra.slice(0, 10)) console.error(`  多余：${key}`);
        failed = true;
      } else {
        console.log(`[ceilings] 数据库一致（${actualRows.length} 行）`);
      }
    } finally {
      await pool.end();
    }
  }
}

if (failed) {
  process.exitCode = 1;
}
