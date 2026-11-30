/**
 * W5-1 CRM 提醒规则验收：规则目录 + 4 条新规则的生成 / 去重 / 自动关闭。
 *
 * 全部造数与断言在同一个事务内完成，结束统一回滚，不污染现有数据；
 * 断言只按本次随机 tenant 过滤，不受库内既有数据影响。
 *
 * 运行：npm run test:crm-reminders
 */
import { randomUUID } from "node:crypto";

import { Client } from "pg";

import { generateCrmReminders } from "../src/lib/crm/reminders.ts";
import { deliverPendingCrmReminders } from "../src/lib/crm/reminder-delivery.ts";
import { REMINDER_RULES, thresholdToMinutes } from "../src/lib/crm/reminder-rules.ts";

const HOST = process.env.SEED_DB_HOST ?? "127.0.0.1";
const PORT = process.env.SEED_DB_PORT ?? process.env.POSTGRES_PORT ?? "5432";
const DB = process.env.POSTGRES_DB;
const OWNER_URL = `postgresql://${process.env.JXF_OWNER_USER}:${process.env.JXF_OWNER_PASSWORD}@${HOST}:${PORT}/${DB}`;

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

function ruleCatalogChecks() {
  check("规则目录共 10 条", REMINDER_RULES.length === 10, `实际 ${REMINDER_RULES.length}`);
  const keys = new Set(REMINDER_RULES.map((rule) => rule.key));
  for (const key of [
    "crm.no_followup",
    "crm.silent",
    "quote.no_response",
    "crm.protection_expiring",
    "sample.no_feedback",
    "campaign.bounce_rate",
    "crm.key_pending_timeout",
  ]) {
    check(`目录包含 ${key}`, keys.has(key));
  }
  const campaign = REMINDER_RULES.find((rule) => rule.key === "campaign.bounce_rate");
  check("群发退信率不可部门覆盖", campaign?.overridable === false);
  const keyPending = REMINDER_RULES.find((rule) => rule.key === "crm.key_pending_timeout");
  check("重点池强提醒标记", keyPending?.strong === true);
  check(
    "days_before 按天换算",
    keyPending ? thresholdToMinutes(keyPending, 1) === 1440 : false,
  );
  check("percent 按原值保存", campaign ? thresholdToMinutes(campaign, 5) === 5 : false);
}

async function main() {
  ruleCatalogChecks();

  const client = new Client({ connectionString: OWNER_URL, application_name: "jxf-crm-reminder-test" });
  await client.connect();

  const tenant = randomUUID();
  const suffix = Date.now().toString(36);

  try {
    await client.query("begin");

    const user = await client.query(
      `insert into users (email, name) values ($1, $2) returning id`,
      [`reminder-test-${suffix}@crm.test`, "提醒测试"],
    );
    const userId = user.rows[0].id;

    const dept = await client.query(
      `insert into departments (tenant_id, parent_id, slug, name)
       values ($1, null, $2, $3) returning id`,
      [tenant, `reminder-test-${suffix}`, "提醒测试部门"],
    );
    const departmentId = dept.rows[0].id;

    async function createAccount({ code, grade, daysAgo, protectionDays = null }) {
      const { rows } = await client.query(
        `insert into crm_accounts
           (tenant_id, department_id, code, name, name_norm, grade, owner_user_id,
            created_at, protection_until)
         values ($1, $2, $3, $4, $5, $6, $7, now() - $8::int * interval '1 day',
                 case when $9::int is null then null else now() + $9::int * interval '1 day' end)
         returning id`,
        [
          tenant,
          departmentId,
          code,
          `测试客户 ${code}`,
          `测试客户 ${code}`.toLowerCase(),
          grade,
          userId,
          daysAgo,
          protectionDays,
        ],
      );
      return rows[0].id;
    }

    async function addInteraction(accountId, daysAgo) {
      await client.query(
        `insert into crm_interactions
           (tenant_id, department_id, account_id, owner_user_id, occurred_at, subject)
         values ($1, $2, $3, $4, now() - $5::int * interval '1 day', '测试跟进')`,
        [tenant, departmentId, accountId, userId, daysAgo],
      );
    }

    async function reminderStats(ruleKey) {
      const { rows } = await client.query(
        `select count(*)::int as total,
                count(*) filter (where status = 'open')::int as open,
                count(*) filter (where status = 'done')::int as done
           from reminders
          where tenant_id = $1 and rule_key = $2`,
        [tenant, ruleKey],
      );
      return rows[0];
    }

    // ---- 造数 ----
    // A 级、4 天前建档、无跟进 → 命中 crm.no_followup（A 级阈值 3 天）
    const accountFresh = await createAccount({ code: `A-${suffix}`, grade: "A", daysAgo: 4 });
    // C 级、4 天前建档 → 未到 14 天，不应命中
    await createAccount({ code: `C-${suffix}`, grade: "C", daysAgo: 4 });
    // 31 天前最后互动 → 命中 crm.silent
    const accountSilent = await createAccount({ code: `S-${suffix}`, grade: "B", daysAgo: 60 });
    await addInteraction(accountSilent, 31);
    // 保护期 5 天后到期 → 命中 crm.protection_expiring
    const accountProtection = await createAccount({
      code: `P-${suffix}`,
      grade: "B",
      daysAgo: 1,
      protectionDays: 5,
    });

    // 报价 A：发出 8 天、有效期 +10 天 → 只命中 7d
    const quoteSlow = await client.query(
      `insert into quotes
         (tenant_id, department_id, code, account_id, status, sent_at, valid_until, sales_user_id)
       values ($1, $2, $3, $4, 'sent', now() - interval '8 days', current_date + 10, $5)
       returning id`,
      [tenant, departmentId, `Q1-${suffix}`, accountFresh, userId],
    );
    // 报价 B：发出 1 天、有效期 +10 天 → 暂不命中；后续改为 +2 天验证到期前提醒
    const quoteExpiring = await client.query(
      `insert into quotes
         (tenant_id, department_id, code, account_id, status, sent_at, valid_until, sales_user_id)
       values ($1, $2, $3, $4, 'sent', now() - interval '1 day', current_date + 10, $5)
       returning id`,
      [tenant, departmentId, `Q2-${suffix}`, accountFresh, userId],
    );

    // ---- 首轮生成 ----
    await generateCrmReminders(client);
    check("首轮：建档后未跟进生成 1 条", (await reminderStats("crm.no_followup")).total === 1);
    check("首轮：客户长期沉默生成 1 条", (await reminderStats("crm.silent")).total === 1);
    check("首轮：报价无响应生成 1 条（7d）", (await reminderStats("quote.no_response")).total === 1);
    check(
      "首轮：保护期到期生成 1 条",
      (await reminderStats("crm.protection_expiring")).total === 1,
    );
    check("首轮：C 级客户未误报", (await reminderStats("crm.no_followup")).total === 1);

    // ---- 去重 ----
    await generateCrmReminders(client);
    check("二轮：建档后未跟进不重复", (await reminderStats("crm.no_followup")).total === 1);
    check("二轮：客户长期沉默不重复", (await reminderStats("crm.silent")).total === 1);
    check("二轮：报价无响应不重复", (await reminderStats("quote.no_response")).total === 1);
    check(
      "二轮：保护期到期不重复",
      (await reminderStats("crm.protection_expiring")).total === 1,
    );

    // ---- 自动关闭：出现跟进记录 ----
    await addInteraction(accountFresh, 0);
    // 同一事务内 now() 相同，互动时间显式推后 1 秒，模拟"提醒生成之后的新跟进"
    await client.query(
      `insert into crm_interactions
         (tenant_id, department_id, account_id, owner_user_id, occurred_at, subject)
       values ($1, $2, $3, $4, now() + interval '1 second', '测试新跟进')`,
      [tenant, departmentId, accountSilent, userId],
    );
    await generateCrmReminders(client);
    const noFollowupAfter = await reminderStats("crm.no_followup");
    check(
      "跟进后：建档后未跟进自动完成",
      noFollowupAfter.open === 0 && noFollowupAfter.done === 1,
      JSON.stringify(noFollowupAfter),
    );
    const silentAfter = await reminderStats("crm.silent");
    check(
      "新互动后：客户长期沉默自动完成",
      silentAfter.open === 0 && silentAfter.done === 1,
      JSON.stringify(silentAfter),
    );

    // ---- 自动关闭：报价状态变化 ----
    await client.query(`update quotes set status = 'accepted', accepted_at = now() where id = $1`, [
      quoteSlow.rows[0].id,
    ]);
    await client.query(`update quotes set valid_until = current_date + 2 where id = $1`, [
      quoteExpiring.rows[0].id,
    ]);
    await generateCrmReminders(client);
    let quoteStats = await reminderStats("quote.no_response");
    check(
      "报价已接受：7d 提醒完成，且新增到期前提醒",
      quoteStats.total === 2 && quoteStats.open === 1 && quoteStats.done === 1,
      JSON.stringify(quoteStats),
    );

    await client.query(`update quotes set valid_until = current_date - 1 where id = $1`, [
      quoteExpiring.rows[0].id,
    ]);
    await generateCrmReminders(client);
    quoteStats = await reminderStats("quote.no_response");
    check(
      "报价过期：到期前提醒自动完成",
      quoteStats.open === 0 && quoteStats.done === 2,
      JSON.stringify(quoteStats),
    );

    // ---- 自动关闭：保护期顺延后重新起算 ----
    await client.query(`update crm_accounts set protection_until = now() + interval '30 days' where id = $1`, [
      accountProtection,
    ]);
    await generateCrmReminders(client);
    let protectStats = await reminderStats("crm.protection_expiring");
    check(
      "保护期顺延：旧提醒完成且不新建",
      protectStats.total === 1 && protectStats.done === 1,
      JSON.stringify(protectStats),
    );

    await client.query(`update crm_accounts set protection_until = now() + interval '3 days' where id = $1`, [
      accountProtection,
    ]);
    await generateCrmReminders(client);
    protectStats = await reminderStats("crm.protection_expiring");
    check(
      "保护期再次临近：按新日期生成新提醒",
      protectStats.total === 2 && protectStats.open === 1,
      JSON.stringify(protectStats),
    );

    // ---- 样品寄出无反馈 ----
    const accountSample = await createAccount({ code: `SM-${suffix}`, grade: "B", daysAgo: 1 });
    await client.query(
      `insert into sample_shipments
         (tenant_id, department_id, code, target_type, status, account_id, sales_user_id, ship_date)
       values ($1, $2, $3, 'customer', 'shipped', $4, $5, current_date - 15)`,
      [tenant, departmentId, `SMP1-${suffix}`, accountSample, userId],
    );
    // 已回执（received）不生成
    await client.query(
      `insert into sample_shipments
         (tenant_id, department_id, code, target_type, status, account_id, sales_user_id, ship_date)
       values ($1, $2, $3, 'customer', 'received', $4, $5, current_date - 15)`,
      [tenant, departmentId, `SMP2-${suffix}`, accountSample, userId],
    );
    await generateCrmReminders(client);
    let sampleStats = await reminderStats("sample.no_feedback");
    check(
      "样品：寄出 15 天无回执生成 1 条",
      sampleStats.total === 1 && sampleStats.open === 1,
      JSON.stringify(sampleStats),
    );

    // 寄样后新增跟进 → 自动完成
    await client.query(
      `insert into crm_interactions
         (tenant_id, department_id, account_id, owner_user_id, occurred_at, subject)
       values ($1, $2, $3, $4, now() + interval '1 second', '寄样后跟进')`,
      [tenant, departmentId, accountSample, userId],
    );
    await generateCrmReminders(client);
    sampleStats = await reminderStats("sample.no_feedback");
    check(
      "样品：寄样后有跟进自动完成",
      sampleStats.open === 0 && sampleStats.done === 1,
      JSON.stringify(sampleStats),
    );

    // ---- 群发硬退信率 ----
    const mailAccount = await client.query(
      `insert into mail_accounts
         (tenant_id, department_id, owner_user_id, provider, email, username, imap_host, smtp_host)
       values ($1, $2, $3, 'custom', $4, $4, 'imap.test.local', 'smtp.test.local')
       returning id`,
      [tenant, departmentId, userId, `campaign-${suffix}@test.local`],
    );
    const failedMessageIds = [];
    for (const idx of [1, 2]) {
      const message = await client.query(
        `insert into mail_messages (tenant_id, account_id, message_id, subject, dsn_status)
         values ($1, $2, $3, '硬退信', 'failed')
         returning id`,
        [tenant, mailAccount.rows[0].id, `<failed-${idx}-${suffix}@test.local>`],
      );
      failedMessageIds.push(message.rows[0].id);
    }

    async function createCampaign(subject, okCount, bouncedMessageIds) {
      const campaign = await client.query(
        `insert into mail_campaigns
           (tenant_id, created_by, department_id, account_ids, subject, body_text, status, total_count, sent_count)
         values ($1, $2, $3, ARRAY[$4]::uuid[], $5, 'body', 'done', $6, $6)
         returning id`,
        [
          tenant,
          userId,
          departmentId,
          mailAccount.rows[0].id,
          subject,
          okCount + bouncedMessageIds.length,
        ],
      );
      const campaignId = campaign.rows[0].id;
      await client.query(
        `insert into mail_campaign_recipients (tenant_id, campaign_id, email, status)
         select $1, $2, 'ok' || g || '@test.local', 'sent' from generate_series(1, $3::int) g`,
        [tenant, campaignId, okCount],
      );
      let seq = 0;
      for (const messageId of bouncedMessageIds) {
        seq += 1;
        await client.query(
          `insert into mail_campaign_recipients (tenant_id, campaign_id, email, status, message_id)
           values ($1, $2, $3, 'sent', $4)`,
          [tenant, campaignId, `bounce-${seq}@test.local`, messageId],
        );
      }
      return campaignId;
    }

    // 2/30 = 6.7% 超过 5%
    const campaignBad = await createCampaign(`测试群发A-${suffix}`, 28, failedMessageIds);
    // 1/30 = 3.3% 未超过 5%
    await createCampaign(`测试群发B-${suffix}`, 29, [failedMessageIds[0]]);
    await generateCrmReminders(client);
    let campaignStats = await reminderStats("campaign.bounce_rate");
    check(
      "群发：超阈值任务生成 1 条提醒",
      campaignStats.total === 1 && campaignStats.open === 1,
      JSON.stringify(campaignStats),
    );

    await client.query(`update mail_campaigns set status = 'cancelled' where id = $1`, [campaignBad]);
    await generateCrmReminders(client);
    campaignStats = await reminderStats("campaign.bounce_rate");
    check(
      "群发：任务取消后提醒自动完成",
      campaignStats.open === 0 && campaignStats.done === 1,
      JSON.stringify(campaignStats),
    );

    // ---- 提醒投递：免打扰 / 成功 / 失败重试 ----
    const okDispatch = async () => [
      { channel: "feishu", ok: true, skipped: false, error: null, durationMs: 1 },
    ];
    const quiet = await deliverPendingCrmReminders(client, {
      now: new Date("2026-11-30T14:00:00.000Z"), // Asia/Shanghai 22:00
      dispatch: okDispatch,
    });
    check("投递：夜间不外发", quiet.quietHours === true && quiet.delivered === 0);

    const unsentBefore = await client.query(
      `select count(*)::int as c from reminders
        where tenant_id = $1 and status = 'open' and sent_at is null`,
      [tenant],
    );
    const delivered = await deliverPendingCrmReminders(client, {
      now: new Date("2026-11-30T02:00:00.000Z"), // Asia/Shanghai 10:00
      dispatch: okDispatch,
    });
    const unsentAfter = await client.query(
      `select count(*)::int as c from reminders
        where tenant_id = $1 and status = 'open' and sent_at is null`,
      [tenant],
    );
    check(
      "投递：成功回写 sent_at",
      unsentBefore.rows[0].c > 0 && delivered.delivered > 0 && unsentAfter.rows[0].c === 0,
      JSON.stringify({
        before: unsentBefore.rows[0].c,
        delivered: delivered.delivered,
        after: unsentAfter.rows[0].c,
      }),
    );
    const sentEvents = await client.query(
      `select count(*)::int as c
         from reminder_events e
         join reminders r on r.id = e.reminder_id
        where r.tenant_id = $1 and e.event = 'sent'`,
      [tenant],
    );
    check("投递：写入 sent 事件", sentEvents.rows[0].c > 0);

    // 渠道全失败时保留未发送，下一轮可重试（用保护期规则，避免影响后面的沉默规则统计）
    const pending = await client.query(
      `insert into reminders
         (tenant_id, rule_key, target_type, target_id, summary, severity, assignee_user_id, dedupe_key)
       values ($1, 'crm.protection_expiring', 'customer', gen_random_uuid(), '投递失败测试', 'normal', $2, $3)
       returning id`,
      [tenant, userId, `crm.protection_expiring:delivery-fail:${suffix}`],
    );
    const failDispatch = async () => [
      { channel: "feishu", ok: false, skipped: false, error: "webhook 500", durationMs: 1 },
    ];
    const failed = await deliverPendingCrmReminders(client, {
      now: new Date("2026-11-30T02:00:00.000Z"),
      dispatch: failDispatch,
    });
    const pendingRow = await client.query("select sent_at from reminders where id = $1", [
      pending.rows[0].id,
    ]);
    check(
      "投递：渠道失败保留待发",
      failed.failed > 0 && pendingRow.rows[0].sent_at === null,
      JSON.stringify({ failed: failed.failed, sent_at: pendingRow.rows[0].sent_at }),
    );
    await client.query("update reminders set status = 'done' where id = $1", [pending.rows[0].id]);

    // ---- target_type 枚举 ----
    const campaignInsert = await client.query(
      `insert into reminders (tenant_id, rule_key, target_type, target_id, summary, dedupe_key)
       values ($1, 'campaign.bounce_rate', 'campaign', gen_random_uuid(), '群发退信率测试', $2)
       returning id`,
      [tenant, `campaign.bounce_rate:campaign:${suffix}`],
    );
    check("target_type 支持 campaign", campaignInsert.rowCount === 1);

    let invalidRejected = false;
    try {
      await client.query("savepoint invalid_target");
      await client.query(
        `insert into reminders (tenant_id, rule_key, target_type, target_id, summary, dedupe_key)
         values ($1, 'crm.silent', 'unknown', gen_random_uuid(), '非法目标', $2)`,
        [tenant, `invalid:${suffix}`],
      );
      await client.query("release savepoint invalid_target");
    } catch (error) {
      invalidRejected = error?.code === "23514";
      await client.query("rollback to savepoint invalid_target").catch(() => {});
    }
    check("target_type 非法值被拒绝", invalidRejected);

    // ---- W5-5 强提醒：TTL 前 24h 生成 ----
    const accountKeyPending = await createAccount({
      code: `KP-${suffix}`,
      grade: "B",
      daysAgo: 0,
    });
    await client.query(
      `update crm_accounts
          set pool_status = 'key_pending',
              key_pending_at = now() - interval '6 days 12 hours'
        where id = $1`,
      [accountKeyPending],
    );
    await generateCrmReminders(client);
    const keyPendingRow = await client.query(
      `select id, status, severity, assignee_user_id
         from reminders
        where tenant_id = $1 and rule_key = 'crm.key_pending_timeout' and target_id = $2`,
      [tenant, accountKeyPending],
    );
    check(
      "强提醒：TTL 前 24h 生成 1 条",
      keyPendingRow.rowCount === 1 &&
        keyPendingRow.rows[0].status === "open" &&
        keyPendingRow.rows[0].severity === "critical" &&
        keyPendingRow.rows[0].assignee_user_id === userId,
      JSON.stringify(keyPendingRow.rows[0] ?? null),
    );
    const keyPendingId = keyPendingRow.rows[0]?.id;

    await generateCrmReminders(client);
    const keyPendingDup = await client.query(
      `select count(*)::int as c from reminders
        where tenant_id = $1 and rule_key = 'crm.key_pending_timeout'`,
      [tenant],
    );
    check("强提醒：同一候选不重复生成", keyPendingDup.rows[0].c === 1);

    // 强提醒首次外发绕过夜间免打扰
    const strongQuiet = await deliverPendingCrmReminders(client, {
      now: new Date("2026-11-30T14:00:00.000Z"), // Asia/Shanghai 22:00
      dispatch: okDispatch,
    });
    const strongSent = await client.query("select sent_at from reminders where id = $1", [
      keyPendingId,
    ]);
    check(
      "强提醒：夜间仍立即外发",
      strongQuiet.quietHours === true && strongSent.rows[0]?.sent_at !== null,
      JSON.stringify({ quiet: strongQuiet.quietHours, sent_at: strongSent.rows[0]?.sent_at }),
    );

    // 24 小时催办：把首条 sent 事件回拨 25 小时
    await client.query(
      `update reminder_events
          set created_at = now() - interval '25 hours'
        where reminder_id = $1 and event = 'sent'`,
      [keyPendingId],
    );
    const urgeRun = await deliverPendingCrmReminders(client, {
      now: new Date("2026-11-30T02:00:00.000Z"), // Asia/Shanghai 10:00
      dispatch: okDispatch,
    });
    const urgedEvents = await client.query(
      `select count(*)::int as c from reminder_events
        where reminder_id = $1 and event = 'urged'`,
      [keyPendingId],
    );
    check(
      "强提醒：24h 未处理再催办并写 urged 事件",
      urgeRun.urged >= 1 && urgedEvents.rows[0].c === 1,
      JSON.stringify({ urged: urgeRun.urged, events: urgedEvents.rows[0].c }),
    );

    // 未满 24 小时不重复催办
    const urgeAgain = await deliverPendingCrmReminders(client, {
      now: new Date("2026-11-30T02:00:00.000Z"),
      dispatch: okDispatch,
    });
    check("强提醒：未满 24h 不重复催办", urgeAgain.urged === 0, JSON.stringify(urgeAgain));

    // ---- W5-5 强提醒：每满 3 天升一级，封顶 L1 ----
    const managerUser = await client.query(
      `insert into users (email, name) values ($1, $2) returning id`,
      [`reminder-manager-${suffix}@crm.test`, "直属主管"],
    );
    const directorUser = await client.query(
      `insert into users (email, name) values ($1, $2) returning id`,
      [`reminder-director-${suffix}@crm.test`, "上级主管"],
    );
    const l1User = await client.query(
      `insert into users (email, name) values ($1, $2) returning id`,
      [`reminder-l1-${suffix}@crm.test`, "L1 负责人"],
    );
    const managerId = managerUser.rows[0].id;
    const directorId = directorUser.rows[0].id;
    const l1Id = l1User.rows[0].id;
    await client.query(`update users set manager_user_id = $2 where id = $1`, [userId, managerId]);
    await client.query(`update users set manager_user_id = $2 where id = $1`, [managerId, directorId]);
    await client.query(`update users set manager_user_id = $2 where id = $1`, [directorId, l1Id]);
    await client.query(
      `insert into memberships (tenant_id, user_id, department_id, title, access_level, status) values
         ($1, $2, $3, '销售', 'L3', 'active'),
         ($1, $4, $3, '主管', 'L2', 'active'),
         ($1, $5, $3, '总监', 'L2', 'active'),
         ($1, $6, $3, '创始人', 'L1', 'active')`,
      [tenant, userId, departmentId, managerId, directorId, l1Id],
    );

    await client.query(
      `update reminders set created_at = now() - interval '2 days', escalated_at = null where id = $1`,
      [keyPendingId],
    );
    await generateCrmReminders(client);
    let strongEscalation = await client.query(
      "select escalation_level, assignee_user_id from reminders where id = $1",
      [keyPendingId],
    );
    check(
      "强提醒：未满 3 天不升级",
      strongEscalation.rows[0].escalation_level === 0,
      JSON.stringify(strongEscalation.rows[0]),
    );

    await client.query(
      `update reminders set created_at = now() - interval '4 days', escalated_at = now() - interval '4 days'
        where id = $1`,
      [keyPendingId],
    );
    await generateCrmReminders(client);
    strongEscalation = await client.query(
      "select escalation_level, assignee_user_id from reminders where id = $1",
      [keyPendingId],
    );
    check(
      "强提醒：满 3 天升到直属主管",
      strongEscalation.rows[0].escalation_level === 1 &&
        strongEscalation.rows[0].assignee_user_id === managerId,
      JSON.stringify(strongEscalation.rows[0]),
    );

    await client.query(
      `update reminders set escalated_at = now() - interval '4 days' where id = $1`,
      [keyPendingId],
    );
    await generateCrmReminders(client);
    await client.query(
      `update reminders set escalated_at = now() - interval '4 days' where id = $1`,
      [keyPendingId],
    );
    await generateCrmReminders(client);
    strongEscalation = await client.query(
      "select escalation_level, assignee_user_id from reminders where id = $1",
      [keyPendingId],
    );
    check(
      "强提醒：封顶 3 级并停在 L1",
      strongEscalation.rows[0].escalation_level === 3 &&
        strongEscalation.rows[0].assignee_user_id === l1Id,
      JSON.stringify(strongEscalation.rows[0]),
    );

    await client.query(
      `update reminders set escalated_at = now() - interval '4 days' where id = $1`,
      [keyPendingId],
    );
    await generateCrmReminders(client);
    strongEscalation = await client.query(
      "select escalation_level from reminders where id = $1",
      [keyPendingId],
    );
    check("强提醒：到 L1 后不再升级", strongEscalation.rows[0].escalation_level === 3);

    // ---- W5-5 回落联动：候选超时回落时提醒自动完成 ----
    await client.query(
      `update crm_accounts set key_pending_at = now() - interval '30 days' where id = $1`,
      [accountKeyPending],
    );
    const expired = await client.query("select app.crm_pool_expire_key_pending() as c");
    const afterExpire = await client.query(
      `select a.pool_status, r.status,
              (select count(*)::int from reminder_events e
                where e.reminder_id = r.id and e.event = 'done') as done_events
         from crm_accounts a join reminders r on r.target_id = a.id
        where a.id = $1 and r.rule_key = 'crm.key_pending_timeout'`,
      [accountKeyPending],
    );
    check(
      "回落联动：候选回公共池且提醒自动完成",
      Number(expired.rows[0].c) >= 1 &&
        afterExpire.rows[0]?.pool_status === "public" &&
        afterExpire.rows[0]?.status === "done" &&
        afterExpire.rows[0]?.done_events === 1,
      JSON.stringify({ expired: expired.rows[0].c, row: afterExpire.rows[0] ?? null }),
    );

    // ---- 部门停用规则：已生成提醒自动收口 ----
    const silentAgain = await createAccount({ code: `S2-${suffix}`, grade: "B", daysAgo: 60 });
    await addInteraction(silentAgain, 45);
    await generateCrmReminders(client);
    const beforeDisable = await reminderStats("crm.silent");
    check(
      "停用前：沉默提醒处于未处理",
      beforeDisable.open === 1,
      JSON.stringify(beforeDisable),
    );

    await client.query(
      `insert into reminder_rules (tenant_id, department_id, rule_key, enabled, severity, threshold_minutes)
       values ($1, $2, 'crm.silent', false, 'normal', 43200)`,
      [tenant, departmentId],
    );
    await generateCrmReminders(client);
    const disabledStats = await reminderStats("crm.silent");
    check(
      "部门停用规则：提醒自动完成",
      disabledStats.open === 0 && disabledStats.done === 2,
      JSON.stringify(disabledStats),
    );
  } catch (error) {
    failed += 1;
    console.error("[FAIL] 测试执行异常", error);
  } finally {
    await client.query("rollback").catch(() => {});
    await client.end().catch(() => {});
  }

  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("[FAIL] 启动失败", error);
  process.exit(1);
});
