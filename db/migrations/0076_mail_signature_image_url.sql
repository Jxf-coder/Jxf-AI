-- 签名图片支持公网 URL：填了 URL 就按远程图片引用，邮件里不再携带图片部件。
-- 内嵌（cid）图片在 Gmail / Apple Mail / Outlook 会被列成附件，URL 引用不会。
alter table mail_signatures
  add column if not exists image_url text;

alter table mail_signatures
  drop constraint if exists mail_signatures_image_url_check;

alter table mail_signatures
  add constraint mail_signatures_image_url_check
  check (image_url is null or (length(image_url) <= 2048 and image_url ~* '^https?://'));
