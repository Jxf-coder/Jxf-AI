-- 个人界面偏好：按租户 + 用户 + 页面存放界面偏好。
-- 当前用于客户查询页「保存为视图」，后续工作台、邮件偏好等复用同一张表。
create table if not exists user_ui_prefs (
  tenant_id uuid not null,
  user_id uuid not null references users(id) on delete cascade,
  page_key text not null,
  prefs jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id, page_key),
  constraint user_ui_prefs_page_key_check check (length(btrim(page_key)) between 1 and 60)
);
