-- 签名图片位置：支持把图片放在签名文字上方或下方（默认下方）。
-- 纯加列，旧数据自动回填 below，不影响历史签名渲染。

alter table mail_signatures
  add column if not exists image_position text not null default 'below';
--> statement-breakpoint

alter table mail_signatures drop constraint if exists mail_signatures_image_position_check;
--> statement-breakpoint

alter table mail_signatures add constraint mail_signatures_image_position_check
  check (image_position in ('above', 'below'));
