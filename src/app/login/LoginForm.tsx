"use client";

import { signIn } from "next-auth/react";
import { useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";

export function LoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);

    const formData = new FormData(event.currentTarget);
    const result = await signIn("credentials", {
      email: String(formData.get("identifier") ?? ""),
      password: String(formData.get("password") ?? ""),
      redirect: false,
    });

    setPending(false);

    if (!result || result.error) {
      setError("账号或密码错误，或该账号没有有效任用");
      return;
    }

    window.location.href = "/chat";
  }

  return (
    <>
      {error ? <Alert tone="error">{error}</Alert> : null}

      <form onSubmit={onSubmit} className="form-grid">
        <label>
          邮箱或手机号
          <input name="identifier" type="text" autoComplete="username" required />
        </label>
        <label>
          密码
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        <Button type="submit" disabled={pending}>
          {pending ? "登录中…" : "登录"}
        </Button>
      </form>

      <p className="hint">会话由 Auth.js 签发；权限每次请求从数据库重新解析。</p>
    </>
  );
}
