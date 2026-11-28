import { redirect } from "next/navigation";

import { auth } from "@/auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await auth();
  // 登录后的默认落点是 Agent（/chat），不再进外贸 CRM 工作台
  redirect(session?.user?.id ? "/chat" : "/login");
}
