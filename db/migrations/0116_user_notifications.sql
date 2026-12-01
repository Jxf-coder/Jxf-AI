-- 0116 站内通知
--
-- 审批结果等站内消息按人落库，供顶栏铃铛未读计数与「我的通知」页使用。
-- 业务角色只能读自己的行、只能把 read_at 置为已读（见 089 的 RLS）；
-- 新通知一律经 app.user_notification_create（SECURITY DEFINER）写入，
-- 避免审批人越权给任意用户伪造消息。

create table if not exists user_notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (length(kind) between 1 and 40),
  title text not null check (length(title) between 1 and 200),
  body text not null default '',
  path text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
--> statement-breakpoint

-- 未读计数：部分索引只覆盖未读行，铃铛每次渲染都能走索引
create index if not exists user_notifications_unread_idx
  on user_notifications (tenant_id, user_id, created_at desc)
  where read_at is null;
--> statement-breakpoint

-- 通知列表：按人倒序取最近 N 条
create index if not exists user_notifications_user_created_idx
  on user_notifications (tenant_id, user_id, created_at desc);
