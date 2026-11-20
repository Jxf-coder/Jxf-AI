-- 签名图片：邮件签名除文本外可附带一张内嵌图片（公司 LOGO、印章等）。
-- 只存 storage_key 与元数据，文件落在 public/uploads 之下；发送时作为 inline 附件以 cid 引用。
alter table mail_signatures
  add column if not exists image_storage_key text,
  add column if not exists image_mime text,
  add column if not exists image_name text,
  add column if not exists image_size_bytes integer,
  add column if not exists image_sha256 text;
