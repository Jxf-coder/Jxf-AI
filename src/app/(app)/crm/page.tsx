import { redirect } from "next/navigation";

/** 外贸CRM 板块首页：进入 CRM 默认落到工作台 */
export default function CrmHomePage() {
  redirect("/crm/workbench");
}
