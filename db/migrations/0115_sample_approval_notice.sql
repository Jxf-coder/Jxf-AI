-- 寄样审批流 + 审批结果通知开关
--
-- 1. sample_shipments 增加审批状态与审批留痕列；
-- 2. app_settings 增加审批结果通知的渠道开关（邮件 / 飞书 / 企微 / 站内）；
-- 3. 重建 app.runtime_settings()，把新开关暴露给运行态。
--
-- 纯加列 / 加约束，旧数据（requested 及之后的状态）不受影响。

alter table sample_shipments
  add column if not exists submitted_by uuid references users(id) on delete set null,
  add column if not exists submitted_level text,
  add column if not exists submitted_at timestamptz,
  add column if not exists decided_by uuid references users(id) on delete set null,
  add column if not exists decided_at timestamptz,
  add column if not exists approval_note text;
--> statement-breakpoint

alter table sample_shipments drop constraint if exists sample_shipments_status_check;
--> statement-breakpoint

alter table sample_shipments add constraint sample_shipments_status_check
  check (
    status in (
      'requested', 'pending_approval', 'approved', 'rejected',
      'preparing', 'shipped', 'received', 'returned', 'cancelled'
    )
  );
--> statement-breakpoint

alter table sample_shipments drop constraint if exists sample_shipments_submitted_level_check;
--> statement-breakpoint

alter table sample_shipments add constraint sample_shipments_submitted_level_check
  check (submitted_level is null or submitted_level in ('L1', 'L2', 'L3'));
--> statement-breakpoint

create index if not exists sample_shipments_pending_approval_idx
  on sample_shipments (tenant_id, department_id, submitted_at)
  where status = 'pending_approval';
--> statement-breakpoint

alter table app_settings
  add column if not exists notify_approval_email boolean not null default true,
  add column if not exists notify_approval_feishu boolean not null default true,
  add column if not exists notify_approval_wecom boolean not null default true,
  add column if not exists notify_approval_inapp boolean not null default true;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.runtime_settings()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'ai_enabled', s.ai_enabled,
    'ai_base_url', s.ai_base_url,
    'ai_api_key_enc', s.ai_api_key_enc,
    'ai_api_key_hint', s.ai_api_key_hint,
    'ai_model_pro', s.ai_model_pro,
    'ai_model_flash', s.ai_model_flash,
    'audit_retention_days', s.audit_retention_days,
    'notify_email_enabled', s.notify_email_enabled,
    'smtp_host', s.smtp_host,
    'smtp_port', s.smtp_port,
    'smtp_user', s.smtp_user,
    'smtp_pass_enc', s.smtp_pass_enc,
    'smtp_pass_hint', s.smtp_pass_hint,
    'notify_email_to', s.notify_email_to,
    'notify_feishu_enabled', s.notify_feishu_enabled,
    'feishu_webhook_enc', s.feishu_webhook_enc,
    'feishu_webhook_hint', s.feishu_webhook_hint,
    'feishu_secret_enc', s.feishu_secret_enc,
    'feishu_secret_hint', s.feishu_secret_hint,
    'notify_feishu_events', to_jsonb(s.notify_feishu_events),
    'notify_wecom_enabled', s.notify_wecom_enabled,
    'wecom_webhook_enc', s.wecom_webhook_enc,
    'wecom_webhook_hint', s.wecom_webhook_hint,
    'notify_wecom_events', to_jsonb(s.notify_wecom_events),
    'notify_approval_email', s.notify_approval_email,
    'notify_approval_feishu', s.notify_approval_feishu,
    'notify_approval_wecom', s.notify_approval_wecom,
    'notify_approval_inapp', s.notify_approval_inapp
  )
  FROM app_settings s
  WHERE s.id = 1
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.runtime_settings() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.runtime_settings() TO jxf_app;
