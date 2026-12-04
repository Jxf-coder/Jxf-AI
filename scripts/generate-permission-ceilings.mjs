/**
 * 生成等级权限上限 SQL（来源：src/lib/permissions/catalog.ts 的 LEVEL_CEILING）。
 *
 * 运行：npm run generate:permission-ceilings
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildCeilingSql, CEILING_SQL_RELATIVE } from "./lib/permission-ceilings.mjs";

const target = resolve(process.cwd(), CEILING_SQL_RELATIVE);
writeFileSync(target, buildCeilingSql(), "utf8");
console.log(`[ceilings] wrote ${CEILING_SQL_RELATIVE}`);
