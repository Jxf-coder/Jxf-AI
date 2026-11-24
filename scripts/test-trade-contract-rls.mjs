/**
 * 合同域 RLS 验收（069 合同/明细/版本 + 敏感列收口）。
 *
 * 运行：npm run test:trade-contract-rls
 */
import { Client } from "pg";

const TENANT = process.env.CONTRACT_TEST_TENANT ?? "77777777-7777-4777-8777-777777777777";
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
  const client = new Client({ connectionString: url, application_name: "jxf-contract-rls-test" });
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

async function denied(actor, fn) {
  try {
    const result = await runAs(actor, fn);
    return result === 0 || result === false;
  } catch {
    return true;
  }
}

async function cleanup(owner) {
  await owner.query("delete from contracts where tenant_id = $1", [TENANT]);
  await owner.query("delete from quotes where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_contacts where tenant_id = $1", [TENANT]);
  await owner.query("delete from crm_accounts where tenant_id = $1", [TENANT]);
  await owner.query("delete from memberships where tenant_id = $1", [TENANT]);
  await owner.query("delete from departments where tenant_id = $1", [TENANT]);
  await owner.query("delete from users where email like '%@contract.test'");
}

async function main() {
  if (!DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:trade-contract-rls 执行");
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

    const deptA = await department("合同测试A", "contract-a");
    const deptASub = await department("合同测试A子", "contract-a-sub", deptA);
    const deptB = await department("合同测试B", "contract-b");

    const users = {};
    for (const [key, email, name] of [
      ["l1", "contract-l1@contract.test", "合同L1"],
      ["l2", "contract-l2@contract.test", "合同L2"],
      ["l3a", "contract-l3a@contract.test", "合同L3A"],
      ["l3b", "contract-l3b@contract.test", "合同L3B"],
      ["fd", "contract-fd@contract.test", "合同财务总监"],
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
           values ($1, $2, $3, '合同测试', $4, $5) returning id`,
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
    const accA = await account("CACC-A", "合同测试客户A", deptA, users.l3a);
    const accB = await account("CACC-B", "合同测试客户B", deptB, users.l3b);

    const contract = async (departmentId, code, salesUserId, accountId, status, fx) =>
      (
        await owner.query(
          `insert into contracts
             (tenant_id, department_id, code, contract_date, sales_user_id, account_id,
              total_amount, currency, internal_fx_rate, status, revision_no)
           values ($1, $2, $3, current_date, $4, $5, 1000, 'USD', $6, $7, 1)
           returning id`,
          [TENANT, departmentId, code, salesUserId, accountId, fx, status],
        )
      ).rows[0].id;
    const contractA1 = await contract(deptA, "CT-A1", users.l3a, accA, "draft", 7.1);
    const contractA2 = await contract(deptA, "CT-A2", users.l2, accA, "pending_approval", 7.2);
    const contractASub = await contract(deptASub, "CT-AS", users.l2, accA, "approved", null);
    const contractB1 = await contract(deptB, "CT-B1", users.l3b, accB, "draft", 7.3);

    const item = async (contractId, lineNo, profit) =>
      (
        await owner.query(
          `insert into contract_items
             (tenant_id, contract_id, line_no, product_code, unit_price, currency, qty, amount,
              shipped_qty, remaining_qty, profit_rate)
           values ($1, $2, $3, $4, 10, 'USD', 100, 1000, 0, 100, $5)
           returning id`,
          [TENANT, contractId, lineNo, `P-${lineNo}`, profit],
        )
      ).rows[0].id;
    const itemA1 = await item(contractA1, 1, 25);
    await item(contractA1, 2, 18);
    await item(contractA2, 1, 30);
    await item(contractB1, 1, 12);

    await owner.query(
      `insert into contract_revisions (tenant_id, contract_id, revision_no, snapshot, created_by)
       values ($1, $2, 1, '{}'::jsonb, $3)`,
      [TENANT, contractA1, users.l3a],
    );

    const shipmentA = (
      await owner.query(
        `insert into contract_shipments
           (tenant_id, contract_id, invoice_no, ship_date, transport_mode, created_by)
         values ($1, $2, 'INV-A1', current_date, '海运', $3) returning id`,
        [TENANT, contractA1, users.l3a],
      )
    ).rows[0].id;
    await owner.query(
      `insert into contract_shipment_items (tenant_id, shipment_id, contract_item_id, qty, amount)
       values ($1, $2, $3, 20, 200)`,
      [TENANT, shipmentA, itemA1],
    );
    const docA = (
      await owner.query(
        `insert into contract_documents (tenant_id, contract_id, name, storage_key, mime, size_bytes, uploaded_by)
         values ($1, $2, 'A合同.pdf', 'crm/contract-a.pdf', 'application/pdf', 1024, $3) returning id`,
        [TENANT, contractA1, users.l3a],
      )
    ).rows[0].id;
    const docB = (
      await owner.query(
        `insert into contract_documents (tenant_id, contract_id, name, storage_key, mime, size_bytes, uploaded_by)
         values ($1, $2, 'B合同.pdf', 'crm/contract-b.pdf', 'application/pdf', 1024, $3) returning id`,
        [TENANT, contractB1, users.l3b],
      )
    ).rows[0].id;

    const milestoneA = (
      await owner.query(
        `insert into contract_milestones (tenant_id, contract_id, seq, name, planned_date, status)
         values ($1, $2, 1, '生产完成', current_date, 'pending') returning id`,
        [TENANT, contractA1],
      )
    ).rows[0].id;
    const planA = (
      await owner.query(
        `insert into contract_payment_plans (tenant_id, contract_id, seq, name, ratio, amount, currency)
         values ($1, $2, 1, '预付款', 30, 300, 'USD') returning id`,
        [TENANT, contractA1],
      )
    ).rows[0].id;
    const receivableA = (
      await owner.query(
        `insert into receivables (tenant_id, contract_id, shipment_id, invoice_no, invoice_date, currency, amount)
         values ($1, $2, $3, 'INV-A1', current_date, 'USD', 200) returning id`,
        [TENANT, contractA1, shipmentA],
      )
    ).rows[0].id;
    const paymentA = (
      await owner.query(
        `insert into receivable_payments (tenant_id, receivable_id, paid_at, amount)
         values ($1, $2, current_date, 50) returning id`,
        [TENANT, receivableA],
      )
    ).rows[0].id;

    await owner.query("commit");
    return {
      deptA,
      deptASub,
      deptB,
      users,
      memberships,
      accA,
      accB,
      contractA1,
      contractA2,
      contractASub,
      contractB1,
      itemA1,
      shipmentA,
      docA,
      docB,
      milestoneA,
      planA,
      receivableA,
      paymentA,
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

  const l1Rows = await runAs(l1, (c) => ids(c, "select id from contracts where tenant_id = $1", [TENANT]));
  check("L1 可见全部合同", l1Rows.length === 4, `实际 ${l1Rows.length}`);

  const l2Rows = await runAs(l2, (c) => ids(c, "select id from contracts where tenant_id = $1", [TENANT]));
  check(
    "L2 可见本部门与子部门合同",
    l2Rows.length === 3 &&
      l2Rows.includes(fixture.contractA1) &&
      l2Rows.includes(fixture.contractA2) &&
      l2Rows.includes(fixture.contractASub),
    `实际 ${l2Rows.join(",")}`,
  );

  const l3aRows = await runAs(l3a, (c) => ids(c, "select id from contracts where tenant_id = $1", [TENANT]));
  check("L3 只看到自己经手的合同", l3aRows.length === 1 && l3aRows[0] === fixture.contractA1);

  const l3bRows = await runAs(l3b, (c) => ids(c, "select id from contracts where tenant_id = $1", [TENANT]));
  check("L3 跨部门合同不可见", l3bRows.length === 1 && l3bRows[0] === fixture.contractB1);

  const l3aItems = await runAs(l3a, (c) => ids(c, "select id from contract_items where tenant_id = $1", [TENANT]));
  check("合同明细跟随合同可见性", l3aItems.length === 2);

  const l3aRevisions = await runAs(l3a, (c) =>
    ids(c, "select id from contract_revisions where tenant_id = $1", [TENANT]),
  );
  check("合同版本跟随合同可见性", l3aRevisions.length === 1);

  const l3aShipments = await runAs(l3a, (c) =>
    ids(c, "select id from contract_shipments where tenant_id = $1", [TENANT]),
  );
  check("出货记录跟随合同可见性", l3aShipments.length === 1 && l3aShipments[0] === fixture.shipmentA);

  const l3bShipments = await runAs(l3b, (c) =>
    ids(c, "select id from contract_shipments where tenant_id = $1", [TENANT]),
  );
  check("L3 跨部门看不到他人出货记录", l3bShipments.length === 0);

  const l3aShipmentItems = await runAs(l3a, (c) =>
    ids(c, "select id from contract_shipment_items where tenant_id = $1", [TENANT]),
  );
  check("出货明细跟随出货记录可见性", l3aShipmentItems.length === 1);

  const l3aDocs = await runAs(l3a, (c) =>
    ids(c, "select id from contract_documents where tenant_id = $1", [TENANT]),
  );
  check("合同相关文件跟随合同可见性", l3aDocs.length === 1 && l3aDocs[0] === fixture.docA);

  const l3bDocs = await runAs(l3b, (c) =>
    ids(c, "select id from contract_documents where tenant_id = $1", [TENANT]),
  );
  check("L3 只看得到本人合同的相关文件", l3bDocs.length === 1 && l3bDocs[0] === fixture.docB);

  const l2Docs = await runAs(l2, (c) =>
    ids(c, "select id from contract_documents where tenant_id = $1", [TENANT]),
  );
  check("L2 可见本部门合同的相关文件", l2Docs.length === 1 && l2Docs[0] === fixture.docA);

  const l3bShipmentDenied = await denied(l3b, async (c) => {
    await c.query(
      `insert into contract_shipments (tenant_id, contract_id, invoice_no)
       values ($1, $2, 'X')`,
      [TENANT, fixture.contractA1],
    );
    return 0;
  });
  check("L3 不能给他人合同登记出货", l3bShipmentDenied);

  const l3bDocDenied = await denied(l3b, async (c) => {
    await c.query(
      `insert into contract_documents (tenant_id, contract_id, name, storage_key, size_bytes)
       values ($1, $2, '越权.pdf', 'crm/x.pdf', 1)`,
      [TENANT, fixture.contractA1],
    );
    return 0;
  });
  check("L3 不能给他人合同上传文件", l3bDocDenied);

  const l3aDocInsert = await runAs(l3a, async (c) => {
    const result = await c.query(
      `insert into contract_documents (tenant_id, contract_id, name, storage_key, size_bytes)
       values ($1, $2, '自测.pdf', 'crm/self.pdf', 1)`,
      [TENANT, fixture.contractA1],
    );
    return result.rowCount ?? 0;
  });
  check("L3 可给本人合同上传文件", l3aDocInsert === 1);

  const l3aCustDocDelete = await runAs(l3a, async (c) => {
    const result = await c.query("delete from contract_documents where id = $1", [fixture.docA]);
    return result.rowCount ?? 0;
  });
  check("L3 可删除本人合同的相关文件", l3aCustDocDelete === 1);

  const l3aMilestones = await runAs(l3a, (c) =>
    ids(c, "select id from contract_milestones where tenant_id = $1", [TENANT]),
  );
  check("合同计划跟随合同可见性", l3aMilestones.length === 1 && l3aMilestones[0] === fixture.milestoneA);

  const l3aPlans = await runAs(l3a, (c) =>
    ids(c, "select id from contract_payment_plans where tenant_id = $1", [TENANT]),
  );
  check("收款计划跟随合同可见性", l3aPlans.length === 1 && l3aPlans[0] === fixture.planA);

  const l3aReceivables = await runAs(l3a, (c) =>
    ids(c, "select id from receivables where tenant_id = $1", [TENANT]),
  );
  check("应收记录跟随合同可见性", l3aReceivables.length === 1 && l3aReceivables[0] === fixture.receivableA);

  const l3aPayments = await runAs(l3a, (c) =>
    ids(c, "select id from receivable_payments where tenant_id = $1", [TENANT]),
  );
  check("回款记录跟随应收可见性", l3aPayments.length === 1 && l3aPayments[0] === fixture.paymentA);

  const l3bPlans = await runAs(l3b, (c) =>
    ids(c, "select id from contract_payment_plans where tenant_id = $1", [TENANT]),
  );
  check("L3 跨部门看不到他人收款计划", l3bPlans.length === 0);

  const l3bReceivables = await runAs(l3b, (c) =>
    ids(c, "select id from receivables where tenant_id = $1", [TENANT]),
  );
  check("L3 跨部门看不到他人应收", l3bReceivables.length === 0);

  const l3bMilestoneDenied = await denied(l3b, async (c) => {
    await c.query(
      `insert into contract_milestones (tenant_id, contract_id, seq, name)
       values ($1, $2, 9, '越权计划')`,
      [TENANT, fixture.contractA1],
    );
    return 0;
  });
  check("L3 不能给他人合同添加计划", l3bMilestoneDenied);

  const l2ReceivableUpdate = await runAs(l2, async (c) => {
    const result = await c.query("update receivables set remark = 'L2核销' where id = $1", [
      fixture.receivableA,
    ]);
    return result.rowCount ?? 0;
  });
  check("L2 可更新本部门应收", l2ReceivableUpdate === 1);

  const l3aReceivableUpdate = await denied(l3a, async (c) => {
    await c.query("update receivables set remark = '越权核销' where id = $1", [fixture.receivableA]);
    return 0;
  });
  check("L3 没有应收写权限", l3aReceivableUpdate);

  const l2UpdateMine = await runAs(l2, async (c) => {
    const result = await c.query("update contracts set remark = '改A' where id = $1", [fixture.contractA1]);
    return result.rowCount ?? 0;
  });
  check("L2 可修改本部门合同", l2UpdateMine === 1);

  const l2UpdateOther = await runAs(l2, async (c) => {
    const result = await c.query("update contracts set remark = '改B' where id = $1", [fixture.contractB1]);
    return result.rowCount ?? 0;
  });
  check("L2 不能修改别部门合同", l2UpdateOther === 0);

  const l3aUpdateOwn = await runAs(l3a, async (c) => {
    const result = await c.query("update contracts set remark = '本人改' where id = $1", [fixture.contractA1]);
    return result.rowCount ?? 0;
  });
  check("L3 可修改本人合同", l3aUpdateOwn === 1);

  const l3aUpdateOthers = await runAs(l3a, async (c) => {
    const result = await c.query("update contracts set remark = '越权' where id = $1", [fixture.contractA2]);
    return result.rowCount ?? 0;
  });
  check("L3 不能修改同部门他人的合同", l3aUpdateOthers === 0);

  const l3aInsertItemOthers = await denied(l3a, async (c) => {
    await c.query(
      `insert into contract_items (tenant_id, contract_id, line_no, unit_price, currency, qty, amount, remaining_qty)
       values ($1, $2, 9, 1, 'USD', 1, 1, 1)`,
      [TENANT, fixture.contractA2],
    );
    return 0;
  });
  check("L3 不能给他人合同加明细", l3aInsertItemOthers);

  const l3aInsertItemOwn = await runAs(l3a, async (c) => {
    const result = await c.query(
      `insert into contract_items (tenant_id, contract_id, line_no, unit_price, currency, qty, amount, remaining_qty)
       values ($1, $2, 9, 1, 'USD', 1, 1, 1)`,
      [TENANT, fixture.contractA1],
    );
    return result.rowCount ?? 0;
  });
  check("L3 可给本人合同加明细", l3aInsertItemOwn === 1);

  const fxColumnDenied = await runAs(l1, async (c) => {
    try {
      await c.query("select internal_fx_rate from contracts where id = $1", [fixture.contractA1]);
      return false;
    } catch (error) {
      return error.code === "42501";
    }
  });
  check("jxf_app 不能直接 select 合同锁汇汇率列", fxColumnDenied);

  const profitColumnDenied = await runAs(l1, async (c) => {
    try {
      await c.query("select profit_rate from contract_items where contract_id = $1", [fixture.contractA1]);
      return false;
    } catch (error) {
      return error.code === "42501";
    }
  });
  check("jxf_app 不能直接 select 合同明细利润率列", profitColumnDenied);

  const financials = (target) =>
    runAs(target, async (c) => {
      const { rows } = await c.query("select app.contract_financials($1) as data", [fixture.contractA1]);
      return rows[0]?.data ?? null;
    });

  const finL1 = await financials(l1);
  check(
    "L1 通过函数可读合同锁汇汇率与利润率",
    finL1 && Number(finL1.internal_fx_rate) === 7.1 && Number(finL1.profits[fixture.itemA1]) === 25,
    JSON.stringify(finL1),
  );

  const finL2 = await financials(l2);
  check(
    "L2 默认读不到合同锁汇汇率与利润率",
    finL2 && finL2.internal_fx_rate === null && Object.keys(finL2.profits ?? {}).length === 0,
    JSON.stringify(finL2),
  );

  const finFd = await financials(fd);
  check(
    "FD 模板可读合同利润率但没有锁汇汇率",
    finFd && finFd.internal_fx_rate === null && Number(finFd.profits[fixture.itemA1]) === 25,
    JSON.stringify(finFd),
  );

  const finL3b = await financials(l3b);
  check("跨部门调用合同敏感函数返回 null", finL3b === null);

  const l2SaveFxDenied = await denied(l2, async (c) => {
    await c.query("select app.save_contract_financials($1, 8.8, true, null)", [fixture.contractA1]);
    return 0;
  });
  check("L2 无锁汇权限不能写合同锁汇汇率", l2SaveFxDenied);

  const fdSaveDenied = await denied(fd, async (c) => {
    await c.query("select app.save_contract_financials($1, null, false, $2::jsonb)", [
      fixture.contractA1,
      JSON.stringify({ [fixture.itemA1]: 40 }),
    ]);
    return 0;
  });
  check("FD 没有合同写权限，不能写利润率", fdSaveDenied);

  const l1Save = await runAs(l1, async (c) => {
    await c.query("select app.save_contract_financials($1, 8.8, true, $2::jsonb)", [
      fixture.contractA1,
      JSON.stringify({ [fixture.itemA1]: 40 }),
    ]);
    const { rows } = await c.query("select app.contract_financials($1) as data", [fixture.contractA1]);
    return rows[0]?.data ?? null;
  });
  check(
    "L1 写合同敏感字段后函数回读一致",
    l1Save && Number(l1Save.internal_fx_rate) === 8.8 && Number(l1Save.profits[fixture.itemA1]) === 40,
    JSON.stringify(l1Save),
  );

  // ---- 报价转合同：敏感字段由库内函数搬运 ----
  const linked = await withClient(OWNER_URL, async (owner) => {
    const quote = await owner.query(
      `insert into quotes
         (tenant_id, department_id, code, quote_date, sales_user_id, account_id,
          total_amount, currency, internal_fx_rate, status, revision_no)
       values ($1, $2, 'Q-FROM-CONTRACT', current_date, $3, $4, 500, 'USD', 6.9, 'accepted', 1)
       returning id`,
      [TENANT, fixture.deptA, fixture.users.l3a, fixture.accA],
    );
    const quoteId = quote.rows[0].id;
    const quoteItem = await owner.query(
      `insert into quote_items
         (tenant_id, quote_id, line_no, product_code, unit_price, currency, qty, amount, profit_rate)
       values ($1, $2, 1, 'P-LINK', 10, 'USD', 50, 500, 33)
       returning id`,
      [TENANT, quoteId],
    );
    const contract = await owner.query(
      `insert into contracts
         (tenant_id, department_id, code, from_quote_id, quote_code, contract_date,
          sales_user_id, account_id, total_amount, currency, status, revision_no)
       values ($1, $2, 'CT-FROM-Q', $3, 'Q-FROM-CONTRACT', current_date, $4, $5, 500, 'USD', 'draft', 1)
       returning id`,
      [TENANT, fixture.deptA, quoteId, fixture.users.l3a, fixture.accA],
    );
    const contractId = contract.rows[0].id;
    await owner.query(
      `insert into contract_items
         (tenant_id, contract_id, source_quote_item_id, line_no, product_code,
          unit_price, currency, qty, amount, shipped_qty, remaining_qty)
       values ($1, $2, $3, 1, 'P-LINK', 10, 'USD', 50, 500, 0, 50)`,
      [TENANT, contractId, quoteItem.rows[0].id],
    );
    return { quoteId, contractId };
  });

  await runAs(l3a, async (c) => {
    await c.query("select app.copy_quote_financials_to_contract($1, $2)", [linked.quoteId, linked.contractId]);
    return 1;
  });
  const copied = await runAs(l1, async (c) => {
    const { rows } = await c.query("select app.contract_financials($1) as data", [linked.contractId]);
    return rows[0]?.data ?? null;
  });
  check(
    "报价转合同后敏感字段由库内函数完整搬运",
    copied && Number(copied.internal_fx_rate) === 6.9 && Object.values(copied.profits ?? {}).includes(33),
    JSON.stringify(copied),
  );

  await withClient(OWNER_URL, cleanup);

  console.log(`\n[contract-rls] passed=${passed} failed=${failed}`);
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
