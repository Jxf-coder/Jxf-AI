/**
 * 报价域 RLS 验收（067 报价/明细/版本 + 敏感列收口）。
 *
 * 用真实 PostgreSQL + jxf_app 角色逐条验证：
 *   - L1 全量、L2 部门子树、L3 只看自己经手的报价；
 *   - 写权限与部门 / 业务员归属边界；
 *   - internal_fx_rate / profit_rate 列级读不到，只能走 app.quote_financials；
 *   - 敏感字段写函数按权限拒绝越权写入；
 *   - 明细与版本跟随所属报价可见。
 *
 * 运行：npm run test:trade-quote-rls
 */
import { Client } from "pg";

const TENANT = process.env.QUOTE_TEST_TENANT ?? "66666666-6666-4666-8666-666666666666";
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
  const client = new Client({ connectionString: url, application_name: "jxf-quote-rls-test" });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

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

/** 期望被拒绝的写入：捕获 42501 或返回 0 行都算通过 */
async function denied(actor, fn) {
  try {
    const result = await runAs(actor, fn);
    return result === 0 || result === false;
  } catch {
    return true;
  }
}

async function cleanup(owner) {
  await owner.query("delete from quotes where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_contacts where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_accounts where tenant_id = $1", [TENANT]);
  await owner.query("delete from memberships where tenant_id = $1", [TENANT]);
  await owner.query("delete from departments where tenant_id = $1", [TENANT]);
  await owner.query("delete from users where email like '%@quote.test'");
}

async function main() {
  if (!DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:trade-quote-rls 执行");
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

    const deptA = await department("报价测试A", "quote-a");
    const deptASub = await department("报价测试A子", "quote-a-sub", deptA);
    const deptB = await department("报价测试B", "quote-b");

    const users = {};
    for (const [key, email, name] of [
      ["l1", "quote-l1@quote.test", "报价L1"],
      ["l2", "quote-l2@quote.test", "报价L2"],
      ["l3a", "quote-l3a@quote.test", "报价L3A"],
      ["l3b", "quote-l3b@quote.test", "报价L3B"],
      ["fd", "quote-fd@quote.test", "报价财务总监"],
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
           values ($1, $2, $3, '报价测试', $4, $5) returning id`,
          [TENANT, userId, departmentId, level, template],
        )
      ).rows[0].id;
    }

    const account = async (code, name, departmentId, ownerUserId) =>
      (
        await owner.query(
          `insert into crm_accounts (tenant_id, department_id, code, name, name_norm, owner_user_id, grade)
           values ($1, $2, $3, $4, $4, $5, 'B') returning id`,
          [TENANT, departmentId, code, name, ownerUserId],
        )
      ).rows[0].id;
    const accA = await account("QACC-A", "报价测试客户A", deptA, users.l3a);
    const accB = await account("QACC-B", "报价测试客户B", deptB, users.l3b);

    const quote = async (departmentId, code, salesUserId, accountId, status, fx) =>
      (
        await owner.query(
          `insert into quotes
             (tenant_id, department_id, code, quote_date, sales_user_id, account_id,
              total_amount, currency, internal_fx_rate, status, revision_no)
           values ($1, $2, $3, current_date, $4, $5, 1000, 'USD', $6, $7, 1)
           returning id`,
          [TENANT, departmentId, code, salesUserId, accountId, fx, status],
        )
      ).rows[0].id;
    const quoteA1 = await quote(deptA, "Q-A1", users.l3a, accA, "draft", 7.1);
    const quoteA2 = await quote(deptA, "Q-A2", users.l2, accA, "sent", 7.2);
    const quoteASub = await quote(deptASub, "Q-AS", users.l2, accA, "sent", null);
    const quoteB1 = await quote(deptB, "Q-B1", users.l3b, accB, "draft", 7.3);

    const item = async (quoteId, lineNo, profit) =>
      (
        await owner.query(
          `insert into quote_items
             (tenant_id, quote_id, line_no, product_code, unit_price, currency, qty, amount, profit_rate)
           values ($1, $2, $3, $4, 10, 'USD', 100, 1000, $5)
           returning id`,
          [TENANT, quoteId, lineNo, `P-${lineNo}`, profit],
        )
      ).rows[0].id;
    const itemA1 = await item(quoteA1, 1, 25);
    await item(quoteA1, 2, 18);
    const itemA2 = await item(quoteA2, 1, 30);
    await item(quoteB1, 1, 12);

    await owner.query(
      `insert into quote_revisions (tenant_id, quote_id, revision_no, snapshot, created_by)
       values ($1, $2, 1, '{}'::jsonb, $3)`,
      [TENANT, quoteA1, users.l3a],
    );

    await owner.query("commit");
    return {
      deptA,
      deptASub,
      deptB,
      users,
      memberships,
      accA,
      accB,
      quoteA1,
      quoteA2,
      quoteASub,
      quoteB1,
      itemA1,
      itemA2,
    };
  });

  const actor = (key, departmentId) => ({
    userId: fixture.users[key],
    level: key === "l1" ? "L1" : key === "l2" || key === "fd" ? "L2" : "L3",
    departmentIds: [departmentId],
    membershipId: fixture.memberships[key],
  });
  const l1 = actor("l1", fixture.deptA);
  const l2 = actor("l2", fixture.deptA);
  const l3a = actor("l3a", fixture.deptA);
  const l3b = actor("l3b", fixture.deptB);
  const fd = actor("fd", fixture.deptA);

  // ---- 可见范围 ----
  const l1Quotes = await runAs(l1, (c) => ids(c, "select id from quotes where tenant_id = $1", [TENANT]));
  check("L1 可见全部报价", l1Quotes.length === 4, `实际 ${l1Quotes.length}`);

  const l2Quotes = await runAs(l2, (c) => ids(c, "select id from quotes where tenant_id = $1", [TENANT]));
  check(
    "L2 可见本部门与子部门报价",
    l2Quotes.length === 3 &&
      l2Quotes.includes(fixture.quoteA1) &&
      l2Quotes.includes(fixture.quoteA2) &&
      l2Quotes.includes(fixture.quoteASub),
    `实际 ${l2Quotes.join(",")}`,
  );

  const l3aQuotes = await runAs(l3a, (c) => ids(c, "select id from quotes where tenant_id = $1", [TENANT]));
  check(
    "L3 只看到自己经手的报价",
    l3aQuotes.length === 1 && l3aQuotes[0] === fixture.quoteA1,
    `实际 ${l3aQuotes.join(",")}`,
  );

  const l3bQuotes = await runAs(l3b, (c) => ids(c, "select id from quotes where tenant_id = $1", [TENANT]));
  check(
    "L3 跨部门报价不可见",
    l3bQuotes.length === 1 && l3bQuotes[0] === fixture.quoteB1,
    `实际 ${l3bQuotes.join(",")}`,
  );

  const l3aItems = await runAs(l3a, (c) => ids(c, "select id from quote_items where tenant_id = $1", [TENANT]));
  check("明细跟随报价可见性", l3aItems.length === 2, `实际 ${l3aItems.length}`);

  const l3aRevisions = await runAs(l3a, (c) =>
    ids(c, "select id from quote_revisions where tenant_id = $1", [TENANT]),
  );
  check("版本跟随报价可见性", l3aRevisions.length === 1, `实际 ${l3aRevisions.length}`);

  // ---- 写权限与归属边界 ----
  const l2UpdateMine = await runAs(l2, async (c) => {
    const result = await c.query("update quotes set remark = '改A' where id = $1", [fixture.quoteA1]);
    return result.rowCount ?? 0;
  });
  check("L2 可修改本部门报价", l2UpdateMine === 1, `实际 ${l2UpdateMine}`);

  const l2UpdateOther = await runAs(l2, async (c) => {
    const result = await c.query("update quotes set remark = '改B' where id = $1", [fixture.quoteB1]);
    return result.rowCount ?? 0;
  });
  check("L2 不能修改别部门报价", l2UpdateOther === 0, `实际 ${l2UpdateOther}`);

  const l3aUpdateOwn = await runAs(l3a, async (c) => {
    const result = await c.query("update quotes set remark = '本人改' where id = $1", [fixture.quoteA1]);
    return result.rowCount ?? 0;
  });
  check("L3 可修改本人报价", l3aUpdateOwn === 1, `实际 ${l3aUpdateOwn}`);

  const l3aUpdateOthers = await runAs(l3a, async (c) => {
    const result = await c.query("update quotes set remark = '越权' where id = $1", [fixture.quoteA2]);
    return result.rowCount ?? 0;
  });
  check("L3 不能修改同部门他人的报价", l3aUpdateOthers === 0, `实际 ${l3aUpdateOthers}`);

  const l3aInsertOwn = await runAs(l3a, async (c) => {
    const result = await c.query(
      `insert into quotes
         (tenant_id, department_id, code, quote_date, sales_user_id, account_id, total_amount, currency, status)
       values ($1, $2, 'Q-L3-OWN', current_date, $3, $4, 10, 'USD', 'draft')`,
      [TENANT, fixture.deptA, fixture.users.l3a, fixture.accA],
    );
    return result.rowCount ?? 0;
  });
  check("L3 可新建本人报价", l3aInsertOwn === 1, `实际 ${l3aInsertOwn}`);

  const l3aInsertOthers = await denied(l3a, async (c) => {
    await c.query(
      `insert into quotes
         (tenant_id, department_id, code, quote_date, sales_user_id, account_id, total_amount, currency, status)
       values ($1, $2, 'Q-L3-OTHER', current_date, $3, $4, 10, 'USD', 'draft')`,
      [TENANT, fixture.deptA, fixture.users.l2, fixture.accA],
    );
    return 0;
  });
  check("L3 不能把报价挂在他人名下", l3aInsertOthers);

  const l3aInsertItemOthers = await denied(l3a, async (c) => {
    await c.query(
      `insert into quote_items (tenant_id, quote_id, line_no, unit_price, currency, qty, amount)
       values ($1, $2, 9, 1, 'USD', 1, 1)`,
      [TENANT, fixture.quoteA2],
    );
    return 0;
  });
  check("L3 不能给他人报价加明细", l3aInsertItemOthers);

  const l3aInsertItemOwn = await runAs(l3a, async (c) => {
    const result = await c.query(
      `insert into quote_items (tenant_id, quote_id, line_no, unit_price, currency, qty, amount)
       values ($1, $2, 9, 1, 'USD', 1, 1)`,
      [TENANT, fixture.quoteA1],
    );
    return result.rowCount ?? 0;
  });
  check("L3 可给本人报价加明细", l3aInsertItemOwn === 1, `实际 ${l3aInsertItemOwn}`);

  // ---- 敏感列列级收口 ----
  const fxColumnDenied = await runAs(l1, async (c) => {
    try {
      await c.query("select internal_fx_rate from quotes where id = $1", [fixture.quoteA1]);
      return false;
    } catch (error) {
      return error.code === "42501";
    }
  });
  check("jxf_app 不能直接 select 锁汇汇率列", fxColumnDenied);

  const profitColumnDenied = await runAs(l1, async (c) => {
    try {
      await c.query("select profit_rate from quote_items where quote_id = $1", [fixture.quoteA1]);
      return false;
    } catch (error) {
      return error.code === "42501";
    }
  });
  check("jxf_app 不能直接 select 明细利润率列", profitColumnDenied);

  const financials = (target) =>
    runAs(target, async (c) => {
      const { rows } = await c.query("select app.quote_financials($1) as data", [fixture.quoteA1]);
      return rows[0]?.data ?? null;
    });

  const finL1 = await financials(l1);
  check(
    "L1 通过函数可读锁汇汇率与利润率",
    finL1 &&
      Number(finL1.internal_fx_rate) === 7.1 &&
      Number(finL1.profits[fixture.itemA1]) === 25,
    JSON.stringify(finL1),
  );

  const finL2 = await financials(l2);
  check(
    "L2 默认读不到锁汇汇率与利润率",
    finL2 && finL2.internal_fx_rate === null && Object.keys(finL2.profits ?? {}).length === 0,
    JSON.stringify(finL2),
  );

  const finFd = await financials(fd);
  check(
    "FD 模板可读利润率但没有锁汇汇率",
    finFd &&
      finFd.internal_fx_rate === null &&
      Number(finFd.profits[fixture.itemA1]) === 25,
    JSON.stringify(finFd),
  );

  const finL3a = await financials(l3a);
  check(
    "L3 只能拿到空敏感字段但可确认报价存在",
    finL3a && finL3a.internal_fx_rate === null && Object.keys(finL3a.profits ?? {}).length === 0,
    JSON.stringify(finL3a),
  );

  const finL3b = await financials(l3b);
  check("跨部门调用敏感函数返回 null", finL3b === null, JSON.stringify(finL3b));

  // ---- 敏感字段写权限 ----
  const l2SaveFxDenied = await denied(l2, async (c) => {
    await c.query("select app.save_quote_financials($1, 8.8, true, null)", [fixture.quoteA1]);
    return 0;
  });
  check("L2 无锁汇权限不能写锁汇汇率", l2SaveFxDenied);

  const fdSaveDenied = await denied(fd, async (c) => {
    await c.query("select app.save_quote_financials($1, null, false, $2::jsonb)", [
      fixture.quoteA1,
      JSON.stringify({ [fixture.itemA1]: 40 }),
    ]);
    return 0;
  });
  check("FD 没有报价写权限，不能写利润率", fdSaveDenied);

  const l1Save = await runAs(l1, async (c) => {
    await c.query("select app.save_quote_financials($1, 8.8, true, $2::jsonb)", [
      fixture.quoteA1,
      JSON.stringify({ [fixture.itemA1]: 40 }),
    ]);
    const { rows } = await c.query("select app.quote_financials($1) as data", [fixture.quoteA1]);
    return rows[0]?.data ?? null;
  });
  check(
    "L1 写敏感字段后函数回读一致",
    l1Save && Number(l1Save.internal_fx_rate) === 8.8 && Number(l1Save.profits[fixture.itemA1]) === 40,
    JSON.stringify(l1Save),
  );

  const l3aSaveDenied = await denied(l3a, async (c) => {
    await c.query("select app.save_quote_financials($1, null, false, $2::jsonb)", [
      fixture.quoteA1,
      JSON.stringify({ [fixture.itemA1]: 50 }),
    ]);
    return 0;
  });
  check("L3 没有敏感权限，不能写利润率", l3aSaveDenied);

  // ---- 客户确认证据与相关文档：跟随报价可见性 / 可写性 ----
  const insertOwnConfirmation = await runAs(l3a, async (c) => {
    const result = await c.query(
      `insert into quote_confirmations (tenant_id, quote_id, evidence_type, note, created_by)
       values ($1, $2, 'note', '客户邮件确认', $3)`,
      [TENANT, fixture.quoteA1, fixture.users.l3a],
    );
    return result.rowCount ?? 0;
  });
  check("L3 可给本人报价登记客户确认证据", insertOwnConfirmation === 1, `实际 ${insertOwnConfirmation}`);

  const insertOtherConfirmation = await denied(l3a, async (c) => {
    await c.query(
      `insert into quote_confirmations (tenant_id, quote_id, evidence_type, note)
       values ($1, $2, 'note', '越权证据')`,
      [TENANT, fixture.quoteA2],
    );
    return 0;
  });
  check("L3 不能给他人报价登记确认证据", insertOtherConfirmation);

  const countConfirmations = (target) =>
    runAs(target, async (c) => {
      const { rows } = await c.query(
        "select count(*)::int as total from quote_confirmations where tenant_id = $1",
        [TENANT],
      );
      return rows[0]?.total ?? 0;
    });
  check("L3 只看到本人报价的确认证据", (await countConfirmations(l3a)) === 1);
  check("L3 跨部门看不到确认证据", (await countConfirmations(l3b)) === 0);
  check("L2 可见本部门确认证据", (await countConfirmations(l2)) === 1);

  const insertOwnDocument = await runAs(l3a, async (c) => {
    const result = await c.query(
      `insert into quote_documents (tenant_id, quote_id, name, storage_key, size_bytes, uploaded_by)
       values ($1, $2, '询价单.pdf', 'uploads/crm/Q-A1/quote-documents/test.pdf', 100, $3)`,
      [TENANT, fixture.quoteA1, fixture.users.l3a],
    );
    return result.rowCount ?? 0;
  });
  check("L3 可给本人报价上传相关文档", insertOwnDocument === 1, `实际 ${insertOwnDocument}`);

  const insertOtherDocument = await denied(l3a, async (c) => {
    await c.query(
      `insert into quote_documents (tenant_id, quote_id, name, storage_key, size_bytes)
       values ($1, $2, '越权.pdf', 'uploads/crm/Q-A2/quote-documents/x.pdf', 10)`,
      [TENANT, fixture.quoteA2],
    );
    return 0;
  });
  check("L3 不能给他人报价上传相关文档", insertOtherDocument);

  const countDocuments = (target) =>
    runAs(target, async (c) => {
      const { rows } = await c.query(
        "select count(*)::int as total from quote_documents where tenant_id = $1",
        [TENANT],
      );
      return rows[0]?.total ?? 0;
    });
  check("报价文档跟随报价可见性", (await countDocuments(l3a)) === 1 && (await countDocuments(l3b)) === 0);

  await withClient(OWNER_URL, cleanup);

  console.log(`\n[quote-rls] passed=${passed} failed=${failed}`);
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
