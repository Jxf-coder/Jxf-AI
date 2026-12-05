import { headers } from "next/headers";

import { emptyState, pageWrap } from "@/components/knowledge/tokens";
import { requireSession } from "@/lib/auth/session";
import { crmCurrencyValue } from "@/lib/crm/dictionary";
import {
  normalizeSeverity,
  REMINDER_RULES,
  thresholdFromMinutes,
  type ReminderRuleConfig,
} from "@/lib/crm/reminder-rules";
import { resolveUserContext, withUserContext } from "@/lib/db/user-context";
import { resolveContextPermissions } from "@/lib/permissions/server";

import {
  CrmSettingsClient,
  type CodeRuleRow,
  type DedupDomainRow,
  type DictionaryItem,
  type HolderCapRow,
  type PolicyRow,
  type SettingsMember,
} from "./CrmSettingsClient";

export const dynamic = "force-dynamic";

const CODE_TYPES: { key: string; label: string; fallback: string }[] = [
  { key: "customer", label: "客户编号", fallback: "C" },
  { key: "quote", label: "报价编号", fallback: "Q" },
  { key: "contract", label: "合同编号", fallback: "CT" },
  { key: "sample", label: "寄样编号", fallback: "S" },
];

interface CodeRuleQueryRow {
  code_type: string;
  prefix: string;
}

interface DedupDomainQueryRow {
  id: string;
  domain: string;
  enabled: boolean;
}

interface PaymentAccountQueryRow {
  id: string;
  method: string;
  currency: string | null;
  beneficiary: string | null;
  bank_name: string | null;
  bank_address: string | null;
  account_number: string | null;
  swift_code: string | null;
  paypal_email: string | null;
  wu_receiver_name: string | null;
  wu_receiver_country: string | null;
  wu_receiver_phone: string | null;
  is_default: boolean;
}

interface TermTemplateQueryRow {
  id: string;
  name: string;
  sections: Record<string, string> | null;
  is_default: boolean;
  legal_approved: boolean;
}

interface DictionaryQueryRow {
  id: string;
  dict_type: string;
  code: string;
  label: string;
  label_en: string | null;
  sort: number;
  enabled: boolean;
}

interface DictionaryUsageQueryRow {
  dict_type: string;
  code: string;
  total: number;
}

interface DepartmentQueryRow {
  id: string;
  name: string;
  can_write: boolean;
}

interface PolicyQueryRow {
  department_id: string;
  holder_cap: number;
  manager_holder_cap: number;
  key_grade_threshold: number;
  key_pending_ttl_days: number;
  claim_mode: string;
}

interface HolderCapQueryRow {
  user_id: string;
  user_name: string | null;
  holder_cap: number | null;
  reason: string | null;
  valid_until: Date | null;
}

interface MemberQueryRow {
  id: string;
  name: string | null;
  department_name: string;
}

interface ReminderRuleQueryRow {
  rule_key: string;
  enabled: boolean;
  severity: string;
  threshold_minutes: number;
}

export default async function CrmSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const session = await requireSession();
  const tab = (await searchParams).tab;
  const requestId = (await headers()).get("x-request-id") ?? undefined;
  const context = await resolveUserContext(session.userId, requestId);

  if (!context.accessLevel) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有有效任用，无法查看设置。</div>
      </section>
    );
  }

  const data = await withUserContext(context, async (client) => {
    const permissions = await resolveContextPermissions(client, context);
    const canDict = permissions.grants.has("crm:dict_manage");
    const canPool = permissions.grants.has("crm:pool_policy");
    const canCap = permissions.grants.has("crm:holder_cap");
    const canReminderManage = permissions.grants.has("crm:reminder_manage");
    if (!canDict && !canPool && !canCap && !canReminderManage) {
      return null;
    }

    // 同一个事务连接上不能并发执行查询（pg@9 会直接报错），这里按顺序串行读取
    const dictionaries =
      canDict || canPool || canCap
        ? await client.query<DictionaryQueryRow>(
            `select id, dict_type, code, label, label_en, sort, enabled
               from trade_dictionaries
              where tenant_id = $1
              order by dict_type, sort, code`,
            [context.tenantId],
          )
        : { rows: [] as DictionaryQueryRow[] };
    const dictionaryUsage = canDict
      ? await client.query<DictionaryUsageQueryRow>(
          `select 'customer_grade' as dict_type, grade as code, count(*)::int as total
             from crm_accounts
            where tenant_id = $1 and coalesce(grade, '') <> ''
            group by grade
           union all
           select 'customer_type', customer_type, count(*)::int
             from crm_accounts
            where tenant_id = $1 and coalesce(customer_type, '') <> ''
            group by customer_type
           union all
           select 'customer_source', source, count(*)::int
             from crm_accounts
            where tenant_id = $1 and coalesce(source, '') <> ''
            group by source
           union all
           select 'customer_region', region, count(*)::int
             from crm_accounts
            where tenant_id = $1 and coalesce(region, '') <> ''
            group by region
           union all
           select 'pool_release_reason', released_reason, count(*)::int
             from crm_accounts
            where tenant_id = $1 and coalesce(released_reason, '') <> ''
            group by released_reason`,
          [context.tenantId],
        )
      : { rows: [] as DictionaryUsageQueryRow[] };
    const departments = canPool
      ? await client.query<DepartmentQueryRow>(
          `select id, name, app.can_write(id) as can_write
             from departments
            where tenant_id = $1
            order by name`,
          [context.tenantId],
        )
      : { rows: [] as DepartmentQueryRow[] };
    const policies = canPool
      ? await client.query<PolicyQueryRow>(
          `select department_id, holder_cap, manager_holder_cap,
                  key_grade_threshold, key_pending_ttl_days, claim_mode
             from crm_pool_policies
            where tenant_id = $1`,
          [context.tenantId],
        )
      : { rows: [] as PolicyQueryRow[] };
    const caps = canCap
      ? await client.query<HolderCapQueryRow>(
          `select c.user_id, u.name as user_name, c.holder_cap, c.reason, c.valid_until
             from crm_holder_caps c
             left join users u on u.id = c.user_id
            where c.tenant_id = $1
            order by u.name nulls last`,
          [context.tenantId],
        )
      : { rows: [] as HolderCapQueryRow[] };
    const members = canCap
      ? await client.query<MemberQueryRow>(
          `select u.id, u.name, d.name as department_name
             from memberships m
             join users u on u.id = m.user_id
             join departments d on d.id = m.department_id
            where m.tenant_id = $1
              and m.status = 'active'
              and u.status = 'active'
            order by d.name, u.name nulls last`,
          [context.tenantId],
        )
      : { rows: [] as MemberQueryRow[] };
    const codeRules = canDict
      ? await client.query<CodeRuleQueryRow>(
          `select code_type, prefix
             from trade_code_rules
            where tenant_id = $1`,
          [context.tenantId],
        )
      : { rows: [] as CodeRuleQueryRow[] };
    const dedupDomains = canDict
      ? await client.query<DedupDomainQueryRow>(
          `select id, domain, enabled
             from trade_dedup_domains
            where tenant_id = $1
            order by domain`,
          [context.tenantId],
        )
      : { rows: [] as DedupDomainQueryRow[] };

    // 收款账户与条款模板是租户级配置，只有 L1 维护；读取也仅限可管理字典的账号
    const canTradeSettings = canDict && context.accessLevel === "L1";
    const paymentAccounts = canTradeSettings
      ? await client.query<PaymentAccountQueryRow>(
          `select id, method, currency, beneficiary, bank_name, bank_address,
                  account_number, swift_code, paypal_email, wu_receiver_name,
                  wu_receiver_country, wu_receiver_phone, is_default
             from company_payment_accounts
            where tenant_id = $1
            order by method, is_default desc, sort, created_at`,
          [context.tenantId],
        )
      : { rows: [] as PaymentAccountQueryRow[] };
    const termTemplates = canTradeSettings
      ? await client.query<TermTemplateQueryRow>(
          `select id, name, sections, is_default, legal_approved
             from contract_term_templates
            where tenant_id = $1 and status = 'active'
            order by is_default desc, sort, created_at`,
          [context.tenantId],
        )
      : { rows: [] as TermTemplateQueryRow[] };
    const reminderRows =
      canReminderManage && context.activeDepartmentId
        ? await client.query<ReminderRuleQueryRow>(
            `select rule_key, enabled, severity, threshold_minutes
               from reminder_rules
              where tenant_id = $1 and department_id = $2`,
            [context.tenantId, context.activeDepartmentId],
          )
        : { rows: [] as ReminderRuleQueryRow[] };

    return {
      canDict,
      canPool,
      canCap,
      canReminderManage,
      isL1: context.accessLevel === "L1",
      dictionaries: dictionaries.rows,
      dictionaryUsage: dictionaryUsage.rows,
      departments: departments.rows,
      policies: policies.rows,
      caps: caps.rows,
      members: members.rows,
      codeRules: codeRules.rows,
      dedupDomains: dedupDomains.rows,
      paymentAccounts: paymentAccounts.rows,
      termTemplates: termTemplates.rows,
      reminderRows: reminderRows.rows,
    };
  });

  if (!data) {
    return (
      <section className={pageWrap}>
        <div className={emptyState}>当前账号没有 CRM 配置权限，请联系 L1 老板授权。</div>
      </section>
    );
  }

  const usageByKey = new Map(
    data.dictionaryUsage.map((row) => [`${row.dict_type}:${row.code}`, row.total]),
  );

  const dictionaries: DictionaryItem[] = data.dictionaries.map((row) => ({
    id: row.id,
    dictType: row.dict_type,
    code: row.code,
    label: row.label,
    labelEn: row.label_en ?? "",
    sort: row.sort,
    enabled: row.enabled,
    usage: usageByKey.get(`${row.dict_type}:${row.code}`) ?? 0,
  }));

  const policyByDepartment = new Map(data.policies.map((row) => [row.department_id, row]));
  const policies: PolicyRow[] = data.departments.map((department) => {
    const policy = policyByDepartment.get(department.id);
    return {
      departmentId: department.id,
      departmentName: department.name,
      holderCap: policy?.holder_cap ?? 150,
      managerHolderCap: policy?.manager_holder_cap ?? 500,
      keyGradeThreshold: policy?.key_grade_threshold ?? 80,
      keyPendingTtlDays: policy?.key_pending_ttl_days ?? 7,
      claimMode: policy?.claim_mode ?? "self",
      configured: Boolean(policy),
      canWrite: department.can_write,
    };
  });

  const caps: HolderCapRow[] = data.caps.map((row) => ({
    userId: row.user_id,
    userName: row.user_name?.trim() || "未命名成员",
    holderCap: row.holder_cap,
    reason: row.reason ?? "",
    validUntil: row.valid_until ? row.valid_until.toISOString() : null,
  }));

  const members: SettingsMember[] = data.members.map((row) => ({
    id: row.id,
    name: row.name?.trim() || "未命名成员",
    departmentName: row.department_name,
  }));

  const dictTypes = [...new Set(dictionaries.map((item) => item.dictType))].sort();

  const ruleByType = new Map(data.codeRules.map((row) => [row.code_type, row.prefix]));
  const codeRules: CodeRuleRow[] = CODE_TYPES.map((type) => ({
    codeType: type.key,
    label: type.label,
    prefix: ruleByType.get(type.key) ?? type.fallback,
    configured: ruleByType.has(type.key),
  }));

  const dedupDomains: DedupDomainRow[] = data.dedupDomains.map((row) => ({
    id: row.id,
    domain: row.domain,
    enabled: row.enabled,
  }));

  const paymentAccounts = data.paymentAccounts.map((row) => ({
    id: row.id,
    method: row.method,
    currency: row.currency ?? "",
    beneficiary: row.beneficiary ?? "",
    bankName: row.bank_name ?? "",
    bankAddress: row.bank_address ?? "",
    accountNumber: row.account_number ?? "",
    swiftCode: row.swift_code ?? "",
    paypalEmail: row.paypal_email ?? "",
    wuReceiverName: row.wu_receiver_name ?? "",
    wuReceiverCountry: row.wu_receiver_country ?? "",
    wuReceiverPhone: row.wu_receiver_phone ?? "",
    isDefault: row.is_default,
  }));

  const termTemplates = data.termTemplates.map((row) => ({
    id: row.id,
    name: row.name,
    sections: row.sections ?? {},
    isDefault: row.is_default,
    legalApproved: row.legal_approved,
  }));

  const paymentMethodOptions = dictionaries
    .filter((item) => item.dictType === "payment_method")
    .map((item) => ({ value: item.label, label: item.label }));
  const currencyOptions = [
    ...new Map(
      dictionaries
        .filter((item) => item.dictType === "currency")
        .map((item) => {
          const value = crmCurrencyValue(item.label);
          return [value, { value, label: item.label }] as const;
        }),
    ).values(),
  ];

  const reminderOverrides = new Map(data.reminderRows.map((row) => [row.rule_key, row]));
  const reminderRules: ReminderRuleConfig[] = REMINDER_RULES.map((rule) => {
    const override = reminderOverrides.get(rule.key);
    return {
      ...rule,
      enabled: override ? override.enabled : true,
      configured: Boolean(override),
      severity: override ? normalizeSeverity(override.severity) : rule.severity,
      threshold: override ? thresholdFromMinutes(rule, override.threshold_minutes) : rule.threshold,
    };
  });

  const initialTab =
    tab === "dict" || tab === "code" || tab === "policy" || tab === "reminder" ? tab : undefined;

  return (
    <CrmSettingsClient
      dictionaries={dictionaries}
      policies={policies}
      caps={caps}
      members={members}
      dictTypes={dictTypes}
      codeRules={codeRules}
      dedupDomains={dedupDomains}
      paymentAccounts={paymentAccounts}
      termTemplates={termTemplates}
      paymentMethodOptions={paymentMethodOptions}
      currencyOptions={currencyOptions}
      reminderRules={reminderRules}
      reminderDepartmentName={context.activeDepartmentName ?? "当前部门"}
      canDict={data.canDict}
      canPool={data.canPool}
      canCap={data.canCap}
      canReminderManage={data.canReminderManage}
      isL1={data.isL1}
      initialTab={initialTab}
    />
  );
}
