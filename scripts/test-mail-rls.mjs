/**
 * 邮件域 RLS 验收（064 群发任务 + 065 账号可见范围）。
 *
 * 用真实 PostgreSQL + jxf_app 角色逐条验证：
 *   - private / department / shared 三种可见范围；
 *   - L1、部门 L2、L3 负责人、跨部门共享（read / manage）；
 *   - 群发任务与明细/附件跟随任务可见性；
 *   - 只读共享不能改账号，manage 共享可以改。
 *
 * 运行：npm run test:mail-rls
 */
import { Client } from "pg";

const TENANT = process.env.MAIL_TEST_TENANT ?? "44444444-4444-4444-8444-444444444444";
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
  const client = new Client({ connectionString: url, application_name: "jxf-mail-rls-test" });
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

async function cleanup(owner) {
  await owner.query("delete from mail_campaign_attachments where tenant_id = $1", [TENANT]);
  await owner.query("delete from mail_campaign_recipients where tenant_id = $1", [TENANT]);
  await owner.query("delete from mail_campaigns where tenant_id = $1", [TENANT]);
  await owner.query("delete from mail_attachments where tenant_id = $1", [TENANT]);
  await owner.query("delete from mail_messages where tenant_id = $1", [TENANT]);
  await owner.query("delete from mail_account_secrets where tenant_id = $1", [TENANT]);
  await owner.query("delete from mail_accounts where tenant_id = $1", [TENANT]);
  await owner.query("delete from resource_shares where tenant_id = $1", [TENANT]);
  await owner.query("delete from memberships where tenant_id = $1", [TENANT]);
  await owner.query(
    "delete from departments where tenant_id = $1 and parent_id is not null",
    [TENANT],
  );
  await owner.query("delete from departments where tenant_id = $1", [TENANT]);
  await owner.query("delete from users where email like '%@mail.test'");
}

async function main() {
  if (!DB || !process.env.JXF_OWNER_USER || !process.env.JXF_APP_USER) {
    throw new Error("缺少数据库环境变量，请用 npm run test:mail-rls 执行");
  }

  const fixture = await withClient(OWNER_URL, async (owner) => {
    await owner.query("begin");
    await cleanup(owner);

    const deptA = (
      await owner.query(
        "insert into departments (tenant_id, name, slug) values ($1, '邮件测试A', 'mail-a') returning id",
        [TENANT],
      )
    ).rows[0].id;
    const deptB = (
      await owner.query(
        "insert into departments (tenant_id, name, slug) values ($1, '邮件测试B', 'mail-b') returning id",
        [TENANT],
      )
    ).rows[0].id;

    const users = {};
    for (const [key, email, name] of [
      ["l1", "mail-l1@mail.test", "邮件L1"],
      ["l2", "mail-l2@mail.test", "邮件L2"],
      ["l3a", "mail-l3a@mail.test", "邮件L3A"],
      ["l3b", "mail-l3b@mail.test", "邮件L3B"],
    ]) {
      users[key] = (
        await owner.query("insert into users (email, name) values ($1, $2) returning id", [email, name])
      ).rows[0].id;
    }

    const memberships = {};
    for (const [key, userId, departmentId, level] of [
      ["l1", users.l1, deptA, "L1"],
      ["l2", users.l2, deptA, "L2"],
      ["l3a", users.l3a, deptA, "L3"],
      ["l3b", users.l3b, deptB, "L3"],
    ]) {
      memberships[key] = (
        await owner.query(
          `insert into memberships (tenant_id, user_id, department_id, title, access_level)
           values ($1, $2, $3, '邮件测试', $4) returning id`,
          [TENANT, userId, departmentId, level],
        )
      ).rows[0].id;
    }

    const account = async (ownerUserId, visibility, email) =>
      (
        await owner.query(
          `insert into mail_accounts
             (tenant_id, department_id, owner_user_id, provider, email, username,
              imap_host, smtp_host, visibility)
           values ($1, $2, $3, 'custom', $4, $4, 'imap.mail.test', 'smtp.mail.test', $5)
           returning id`,
          [TENANT, deptA, ownerUserId, email, visibility],
        )
      ).rows[0].id;

    const accPrivate = await account(users.l3a, "private", "private@mail.test");
    const accDept = await account(users.l3a, "department", "dept@mail.test");
    const accShared = await account(users.l3a, "shared", "shared@mail.test");

    // l3b 跨部门：对 private 账号有 manage 共享，对 department 账号只有 read 共享
    await owner.query(
      `insert into resource_shares
         (tenant_id, resource_type, resource_id, grantee_user_id, capability)
       values ($1, 'mail_account', $2, $3, 'manage'), ($1, 'mail_account', $4, $3, 'read')`,
      [TENANT, accPrivate, users.l3b, accDept],
    );

    const campaign = async (createdBy, departmentId, accountId, subject) => {
      const id = (
        await owner.query(
          `insert into mail_campaigns
             (tenant_id, created_by, department_id, account_ids, subject, body_text, total_count)
           values ($1, $2, $3, $4::uuid[], $5, '测试正文', 1) returning id`,
          [TENANT, createdBy, departmentId, [accountId], subject],
        )
      ).rows[0].id;
      await owner.query(
        `insert into mail_campaign_recipients (tenant_id, campaign_id, email)
         values ($1, $2, 'buyer@example.com')`,
        [TENANT, id],
      );
      await owner.query(
        `insert into mail_campaign_attachments
           (tenant_id, campaign_id, filename, storage_key, mime, size_bytes, sha256)
         values ($1, $2, 'a.txt', 'uploads/mail/campaign/a.txt', 'text/plain', 1, 'x')`,
        [TENANT, id],
      );
      return id;
    };

    const campA = await campaign(users.l3a, deptA, accDept, "A 部门群发");
    const campB = await campaign(users.l3b, deptB, accPrivate, "B 部门群发");

    await owner.query("commit");

    return { deptA, deptB, users, memberships, accPrivate, accDept, accShared, campA, campB };
  });

  const actor = (key, departmentId, level) => ({
    userId: fixture.users[key],
    level,
    departmentIds: [departmentId],
    membershipId: fixture.memberships[key],
  });
  const l1 = actor("l1", fixture.deptA, "L1");
  const l2a = actor("l2", fixture.deptA, "L2");
  const l3a = actor("l3a", fixture.deptA, "L3");
  const l3b = actor("l3b", fixture.deptB, "L3");

  // ---- 065 账号可见范围 ----
  const l1Accounts = await runAs(l1, (c) => ids(c, "select id from mail_accounts where tenant_id = $1", [TENANT]));
  check("L1 可见全部邮箱账号", l1Accounts.length === 3, `实际 ${l1Accounts.length}`);

  const l3aAccounts = await runAs(l3a, (c) => ids(c, "select id from mail_accounts where tenant_id = $1", [TENANT]));
  check("L3 负责人可见自己的三个邮箱", l3aAccounts.length === 3, `实际 ${l3aAccounts.length}`);

  const l2aAccounts = await runAs(l2a, (c) => ids(c, "select id from mail_accounts where tenant_id = $1", [TENANT]));
  check(
    "L2 只看到 visibility=department 的账号",
    l2aAccounts.length === 1 && l2aAccounts[0] === fixture.accDept,
    `实际 ${l2aAccounts.join(",")}`,
  );

  const l3bAccounts = await runAs(l3b, (c) => ids(c, "select id from mail_accounts where tenant_id = $1", [TENANT]));
  check(
    "跨部门共享人只看到被 share 的账号",
    l3bAccounts.length === 2 &&
      l3bAccounts.includes(fixture.accPrivate) &&
      l3bAccounts.includes(fixture.accDept),
    `实际 ${l3bAccounts.join(",")}`,
  );

  const l2aCanManageDept = await runAs(l2a, async (c) => {
    const { rows } = await c.query("select app.can_manage_mail_account($1) as ok", [fixture.accDept]);
    return Boolean(rows[0]?.ok);
  });
  const l2aCanManagePrivate = await runAs(l2a, async (c) => {
    const { rows } = await c.query("select app.can_manage_mail_account($1) as ok", [fixture.accPrivate]);
    return Boolean(rows[0]?.ok);
  });
  const l2aCanManageShared = await runAs(l2a, async (c) => {
    const { rows } = await c.query("select app.can_manage_mail_account($1) as ok", [fixture.accShared]);
    return Boolean(rows[0]?.ok);
  });
  check("L2 可管理本部门 department 账号", l2aCanManageDept);
  check("L2 不能管理 private 账号", !l2aCanManagePrivate);
  check("L2 不能管理 shared 账号（未在共享名单）", !l2aCanManageShared);

  const l3bManagePrivate = await runAs(l3b, async (c) => {
    const { rows } = await c.query("select app.can_manage_mail_account($1) as ok", [fixture.accPrivate]);
    return Boolean(rows[0]?.ok);
  });
  const l3bManageDept = await runAs(l3b, async (c) => {
    const { rows } = await c.query("select app.can_manage_mail_account($1) as ok", [fixture.accDept]);
    return Boolean(rows[0]?.ok);
  });
  check("manage 共享可管理跨部门账号", l3bManagePrivate);
  check("read 共享不能管理账号", !l3bManageDept);

  const readSharedUpdate = await runAs(l3b, async (c) => {
    const result = await c.query("update mail_accounts set display_name = 'x' where id = $1", [fixture.accDept]);
    return result.rowCount ?? 0;
  });
  const manageSharedUpdate = await runAs(l3b, async (c) => {
    const result = await c.query("update mail_accounts set display_name = 'x' where id = $1", [fixture.accPrivate]);
    return result.rowCount ?? 0;
  });
  check("read 共享更新账号返回 0 行", readSharedUpdate === 0, `实际 ${readSharedUpdate}`);
  check("manage 共享可以更新账号", manageSharedUpdate === 1, `实际 ${manageSharedUpdate}`);

  // ---- 064 群发任务与明细/附件 ----
  const l1Campaigns = await runAs(l1, (c) => ids(c, "select id from mail_campaigns where tenant_id = $1", [TENANT]));
  check("L1 可见全部群发任务", l1Campaigns.length === 2, `实际 ${l1Campaigns.length}`);

  const l2aCampaigns = await runAs(l2a, (c) => ids(c, "select id from mail_campaigns where tenant_id = $1", [TENANT]));
  check(
    "L2 只看到本部门群发任务",
    l2aCampaigns.length === 1 && l2aCampaigns[0] === fixture.campA,
    `实际 ${l2aCampaigns.join(",")}`,
  );

  const l3bCampaigns = await runAs(l3b, (c) => ids(c, "select id from mail_campaigns where tenant_id = $1", [TENANT]));
  check(
    "L3 只看到自己创建的群发任务",
    l3bCampaigns.length === 1 && l3bCampaigns[0] === fixture.campB,
    `实际 ${l3bCampaigns.join(",")}`,
  );

  const l2aRecipients = await runAs(l2a, (c) =>
    ids(c, "select id from mail_campaign_recipients where campaign_id = $1", [fixture.campA]),
  );
  const l2bRecipients = await runAs(l2a, (c) =>
    ids(c, "select id from mail_campaign_recipients where campaign_id = $1", [fixture.campB]),
  );
  check("L2 可见本部门任务的收件人明细", l2aRecipients.length === 1);
  check("L2 看不到别部门任务的收件人明细", l2bRecipients.length === 0);

  const l2aAttachments = await runAs(l2a, (c) =>
    ids(c, "select id from mail_campaign_attachments where campaign_id = $1", [fixture.campA]),
  );
  const l3bAttachments = await runAs(l3b, (c) =>
    ids(c, "select id from mail_campaign_attachments where campaign_id = $1", [fixture.campA]),
  );
  check("L2 可见本部门任务的批次附件", l2aAttachments.length === 1);
  check("L3 看不到他人任务的批次附件", l3bAttachments.length === 0);

  await withClient(OWNER_URL, cleanup);

  console.log(`\n[mail-rls] passed=${passed} failed=${failed}`);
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
