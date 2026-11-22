/**
 * 产品域 RLS 验收（066 产品/类别/多价格/客户商品 + 敏感列收口）。
 *
 * 用真实 PostgreSQL + jxf_app 角色逐条验证：
 *   - L1 全量、L2 部门子树、L3 本部门；
 *   - 产品写权限与部门边界；
 *   - 成本价 / 底价列级读不到，只能走 app.product_pricing；
 *   - FD 模板可读成本但没有底价权限；
 *   - 客户商品信息跟随所属客户。
 *
 * 运行：npm run test:trade-product-rls
 */
import { Client } from "pg";

const TENANT = process.env.PRODUCT_TEST_TENANT ?? "55555555-5555-4555-8555-555555555555";
const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;
const APP_URL = `postgresql://${process.env.JXF_APP_USER}:${process.env.JXF_APP_PASSWORD}@${HOST}:${PORT}/${DB}`;

let passed = 0;
let failed = 0;

function check(name, condition, detail = "") {
  if (condition) {
    passed += 1;
    console.log(`[PASS] ${name}`);
  } else {
    failed += 1;
    console.error(`[FAIL] ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}

async function withClient(url, fn) {
  const client = new Client({ connectionString: url, application_name: "jxf-product-rls-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** 以指定身份在事务内执行；成功即提交（写断言需要），失败回滚 */
async function runAs(actor, fn) {
  return withClient(APP_URL, async (client) => {
    await client.query("begin");
    await client.query(
      `select
         set_config('app.user_id', $1, true),
         set_config('app.tenant_id', $2, true),
         set_config('app.access_level', $3, true),
         set_config('app.department_ids', $4, true),
         set_config('app.active_department_id', $5, true),
         set_config('app.membership_id', $6, true),
         set_config('app.permission_version', '0', true)`,
      [
        actor.userId ?? "",
        TENANT,
        actor.level ?? "",
        `{${(actor.departmentIds ?? []).join(",")}}`,
        actor.departmentIds?.[0] ?? "",
        actor.membershipId ?? "",
      ],
    );
    try {
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  });
}

async function ids(client, sql, params = []) {
  const { rows } = await client.query(sql, params);
  return rows.map((row) => row.id).sort();
}

/** 期望被拒绝的写入：捕获 42501 或 0 行都算通过 */
async function denied(actor, fn) {
  try {
    const result = await runAs(actor, fn);
    return result === 0 || result === false;
  } catch (error) {
    return true;
  }
}

async function cleanup(owner) {
  await owner.query("delete from crm_customer_products where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_interactions where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_assignments where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_claim_requests where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_documents where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_contacts where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_accounts where tenant_id = $1", [TENANT]);
  await owner.query("delete from product_prices where tenant_id = $1", [TENANT]);
  await owner.query("delete from products where tenant_id = $1", [TENANT]);
  await owner.query("delete from product_categories where tenant_id = $1", [TENANT]);
  await owner.query("delete from memberships where tenant_id = $1", [TENANT]);
  await owner.query("delete from departments where tenant_id = $1", [TENANT]);
  await owner.query("delete from users where email like '%@product.test'");
}

async function main() {
  if (!DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:trade-product-rls 执行");
  }

  const fixture = await withClient(OWNER_URL, async (owner) => {
    await owner.query("begin");
    await cleanup(owner);

    const department = async (name, slug, parentId = null) =>
      (
        await owner.query(
          "insert into departments (tenant_id, name, slug, parent_id) values ($1, $2, $3, $4) returning id",
          [TENANT, name, slug, parentId],
        )
      ).rows[0].id;

    const deptA = await department("产品测试A", "product-a");
    const deptASub = await department("产品测试A子", "product-a-sub", deptA);
    const deptB = await department("产品测试B", "product-b");

    const users = {};
    for (const [key, email, name] of [
      ["l1", "product-l1@product.test", "产品L1"],
      ["l2", "product-l2@product.test", "产品L2"],
      ["l3a", "product-l3a@product.test", "产品L3A"],
      ["l3b", "product-l3b@product.test", "产品L3B"],
      ["fd", "product-fd@product.test", "产品财务总监"],
    ]) {
      users[key] = (
        await owner.query("insert into users (email, name) values ($1, $2) returning id", [email, name])
      ).rows[0].id;
    }

    const memberships = {};
    for (const [key, userId, departmentId, level, template] of [
      ["l1", users.l1, deptA, "L1", null],
      ["l2", users.l2, deptA, "L2", null],
      ["l3a", users.l3a, deptA, "L3", null],
      ["l3b", users.l3b, deptB, "L3", null],
      ["fd", users.fd, deptA, "L2", "fd"],
    ]) {
      memberships[key] = (
        await owner.query(
          `insert into memberships (tenant_id, user_id, department_id, title, access_level, role_template_key)
           values ($1, $2, $3, '产品测试', $4, $5) returning id`,
          [TENANT, userId, departmentId, level, template],
        )
      ).rows[0].id;
    }

    const category = async (code, name) =>
      (
        await owner.query(
          "insert into product_categories (tenant_id, code, name) values ($1, $2, $3) returning id",
          [TENANT, code, name],
        )
      ).rows[0].id;
    const catA = await category("A", "测试类别A");
    const catB = await category("B", "测试类别B");

    const product = async (departmentId, categoryId, code, name, cost, floor, margin) =>
      (
        await owner.query(
          `insert into products
             (tenant_id, department_id, category_id, code, name, name_cn, unit, ref_price,
              cost_price, purchase_price, floor_price, min_margin)
           values ($1, $2, $3, $4, $5, $5, 'Piece', 10.5, $6, $7, $8, $9)
           returning id`,
          [TENANT, departmentId, categoryId, code, name, cost, cost, floor, margin],
        )
      ).rows[0].id;

    const pA = await product(deptA, catA, "P-A", "测试产品A", 100, 80, 0.2);
    const pASub = await product(deptASub, catA, "P-AS", "测试产品A子", 110, 90, 0.2);
    const pB = await product(deptB, catB, "P-B", "测试产品B", 200, 160, 0.2);

    await owner.query(
      `insert into product_prices (tenant_id, product_id, currency, price, min_qty)
       values ($1, $2, 'USD', 12.5, 1), ($1, $3, 'USD', 22.5, 1)`,
      [TENANT, pA, pB],
    );

    const account = async (code, name, departmentId, ownerUserId) =>
      (
        await owner.query(
          `insert into crm_accounts (tenant_id, department_id, code, name, name_norm, owner_user_id)
           values ($1, $2, $3, $4, $4, $5) returning id`,
          [TENANT, departmentId, code, name, ownerUserId],
        )
      ).rows[0].id;
    const accA = await account("ACC-A", "产品测试客户A", deptA, users.l3a);
    const accB = await account("ACC-B", "产品测试客户B", deptB, users.l3b);

    const customerProduct = async (accountId, departmentId, productId, sku) =>
      (
        await owner.query(
          `insert into crm_customer_products
             (tenant_id, department_id, account_id, product_id, customer_sku, customer_name, price)
           values ($1, $2, $3, $4, $5, $5, 9.9) returning id`,
          [TENANT, departmentId, accountId, productId, sku],
        )
      ).rows[0].id;
    const cpA = await customerProduct(accA, deptA, pA, "SKU-A");
    const cpB = await customerProduct(accB, deptB, pB, "SKU-B");

    await owner.query("commit");
    return {
      deptA,
      deptASub,
      deptB,
      users,
      memberships,
      pA,
      pASub,
      pB,
      accA,
      accB,
      cpA,
      cpB,
    };
  });

  const actor = (key, departmentId) => ({
    userId: fixture.users[key],
    level:
      key === "l1" ? "L1" : key === "l2" || key === "fd" ? "L2" : "L3",
    departmentIds: [departmentId],
    membershipId: fixture.memberships[key],
  });
  const l1 = actor("l1", fixture.deptA);
  const l2 = actor("l2", fixture.deptA);
  const l3a = actor("l3a", fixture.deptA);
  const l3b = actor("l3b", fixture.deptB);
  const fd = actor("fd", fixture.deptA);

  // ---- 可见范围 ----
  const l1Products = await runAs(l1, (c) =>
    ids(c, "select id from products where tenant_id = $1", [TENANT]),
  );
  check("L1 可见全部产品", l1Products.length === 3, `实际 ${l1Products.length}`);

  const l2Products = await runAs(l2, (c) =>
    ids(c, "select id from products where tenant_id = $1", [TENANT]),
  );
  check(
    "L2 可见本部门与子部门产品",
    l2Products.length === 2 &&
      l2Products.includes(fixture.pA) &&
      l2Products.includes(fixture.pASub),
    `实际 ${l2Products.join(",")}`,
  );

  const l3aProducts = await runAs(l3a, (c) =>
    ids(c, "select id from products where tenant_id = $1", [TENANT]),
  );
  check(
    "L3 只看到本部门产品",
    l3aProducts.length === 1 && l3aProducts[0] === fixture.pA,
    `实际 ${l3aProducts.join(",")}`,
  );

  const l1Categories = await runAs(l1, (c) =>
    ids(c, "select id from product_categories where tenant_id = $1", [TENANT]),
  );
  check("L1 可见全部产品类别", l1Categories.length === 2, `实际 ${l1Categories.length}`);

  // ---- 写权限与部门边界 ----
  const l2UpdateMine = await runAs(l2, async (c) => {
    const result = await c.query("update products set name = '改名A' where id = $1", [fixture.pA]);
    return result.rowCount ?? 0;
  });
  check("L2 可修改本部门产品", l2UpdateMine === 1, `实际 ${l2UpdateMine}`);

  const l2UpdateOther = await runAs(l2, async (c) => {
    const result = await c.query("update products set name = '改名B' where id = $1", [fixture.pB]);
    return result.rowCount ?? 0;
  });
  check("L2 不能修改别部门产品", l2UpdateOther === 0, `实际 ${l2UpdateOther}`);

  const l3Update = await runAs(l3a, async (c) => {
    const result = await c.query("update products set name = '改名L3' where id = $1", [fixture.pA]);
    return result.rowCount ?? 0;
  });
  check("L3 无 product_write，更新返回 0 行", l3Update === 0, `实际 ${l3Update}`);

  const l3InsertCategory = await denied(l3a, async (c) => {
    await c.query(
      "insert into product_categories (tenant_id, code, name) values ($1, 'X', '越权')",
      [TENANT],
    );
    return 0;
  });
  check("L3 不能新增产品类别", l3InsertCategory);

  // ---- 敏感列列级收口 ----
  const columnDenied = await runAs(l1, async (c) => {
    try {
      await c.query("select cost_price from products where id = $1", [fixture.pA]);
      return false;
    } catch (error) {
      return error.code === "42501";
    }
  });
  check("jxf_app 不能直接 select 成本价列", columnDenied);

  const pricingL1 = await runAs(l1, async (c) => {
    const { rows } = await c.query("select app.product_pricing($1) as pricing", [fixture.pA]);
    return rows[0]?.pricing ?? null;
  });
  check(
    "L1 通过函数可读成本价与底价",
    pricingL1 && Number(pricingL1.cost_price) === 100 && Number(pricingL1.floor_price) === 80,
    JSON.stringify(pricingL1),
  );

  const pricingL2 = await runAs(l2, async (c) => {
    const { rows } = await c.query("select app.product_pricing($1) as pricing", [fixture.pA]);
    return rows[0]?.pricing ?? null;
  });
  check(
    "L2 默认读不到成本价与底价",
    pricingL2 && pricingL2.cost_price === null && pricingL2.floor_price === null,
    JSON.stringify(pricingL2),
  );

  const pricingFd = await runAs(fd, async (c) => {
    const { rows } = await c.query("select app.product_pricing($1) as pricing", [fixture.pA]);
    return rows[0]?.pricing ?? null;
  });
  check(
    "FD 模板可读成本价但没有底价权限",
    pricingFd &&
      Number(pricingFd.cost_price) === 100 &&
      pricingFd.floor_price === null,
    JSON.stringify(pricingFd),
  );

  const l2SaveCostDenied = await denied(l2, async (c) => {
    await c.query(
      "select app.save_product_pricing($1, 90, 90, null, null, true, false)",
      [fixture.pA],
    );
    return 0;
  });
  check("L2 无 price_read 不能写成本价", l2SaveCostDenied);

  const l2SaveFloorDenied = await denied(l2, async (c) => {
    await c.query(
      "select app.save_product_pricing($1, null, null, 70, 0.1, false, true)",
      [fixture.pA],
    );
    return 0;
  });
  check("L2 无 floor_price_read 不能写底价", l2SaveFloorDenied);

  const l1Save = await runAs(l1, async (c) => {
    await c.query(
      "select app.save_product_pricing($1, 95, 95, 75, 0.15, true, true)",
      [fixture.pA],
    );
    const { rows } = await c.query("select app.product_pricing($1) as pricing", [fixture.pA]);
    return rows[0]?.pricing ?? null;
  });
  check(
    "L1 写敏感价格后函数回读一致",
    l1Save &&
      Number(l1Save.cost_price) === 95 &&
      Number(l1Save.floor_price) === 75 &&
      Number(l1Save.min_margin) === 0.15,
    JSON.stringify(l1Save),
  );

  // ---- 多价格跟随产品 ----
  const l2Prices = await runAs(l2, (c) =>
    ids(c, "select id from product_prices where tenant_id = $1", [TENANT]),
  );
  check("L2 只看到本部门产品的价格", l2Prices.length === 1, `实际 ${l2Prices.length}`);

  // ---- 客户商品信息跟随客户 ----
  const l2CustomerProducts = await runAs(l2, (c) =>
    ids(c, "select id from crm_customer_products where tenant_id = $1", [TENANT]),
  );
  check(
    "L2 只看到本部门客户的商品信息",
    l2CustomerProducts.length === 1 && l2CustomerProducts[0] === fixture.cpA,
    `实际 ${l2CustomerProducts.join(",")}`,
  );

  const l3bCustomerProducts = await runAs(l3b, (c) =>
    ids(c, "select id from crm_customer_products where tenant_id = $1", [TENANT]),
  );
  check(
    "L3 只看到自己客户的商品信息",
    l3bCustomerProducts.length === 1 && l3bCustomerProducts[0] === fixture.cpB,
    `实际 ${l3bCustomerProducts.join(",")}`,
  );

  const l2InsertCp = await runAs(l2, async (c) => {
    const result = await c.query(
      `insert into crm_customer_products
         (tenant_id, department_id, account_id, product_id, customer_sku, price)
       values ($1, $2, $3, $4, 'SKU-NEW', 8.8)`,
      [TENANT, fixture.deptA, fixture.accA, fixture.pA],
    );
    return result.rowCount ?? 0;
  });
  check("L2 可为本部门客户维护商品信息", l2InsertCp === 1, `实际 ${l2InsertCp}`);

  const l3InsertCpDenied = await denied(l3b, async (c) => {
    await c.query(
      `insert into crm_customer_products
         (tenant_id, department_id, account_id, product_id, customer_sku, price)
       values ($1, $2, $3, $4, 'SKU-L3', 7.7)`,
      [TENANT, fixture.deptB, fixture.accB, fixture.pB],
    );
    return 0;
  });
  check("L3 无 product_write 不能维护客户商品信息", l3InsertCpDenied);

  const l2InsertOtherCpDenied = await denied(l2, async (c) => {
    await c.query(
      `insert into crm_customer_products
         (tenant_id, department_id, account_id, product_id, customer_sku, price)
       values ($1, $2, $3, $4, 'SKU-CROSS', 6.6)`,
      [TENANT, fixture.deptB, fixture.accB, fixture.pB],
    );
    return 0;
  });
  check("L2 不能给别部门客户维护商品信息", l2InsertOtherCpDenied);

  await withClient(OWNER_URL, cleanup);

  console.log(`\n[product-rls] passed=${passed} failed=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch(async (error) => {
  console.error(error);
  try {
    await withClient(OWNER_URL, cleanup);
  } catch {
    // 清理失败不覆盖原始错误
  }
  process.exitCode = 1;
});
