-- 0063 邮件同步：已发送文件夹游标
--
-- 收件箱继续复用 mail_accounts.sync_cursor；已发送单独记录游标，
-- 用于拉取在手机 / 网页端等其他客户端发出的邮件。

alter table mail_accounts add column if not exists sent_sync_cursor text;
