import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 容器交付使用 standalone 产物，镜像只包含运行时必需文件
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["pg", "imapflow", "mailparser"],
  experimental: {
    // 写邮件附件经 Server Action 上传：单封最多 40MB，留一点表单开销
    serverActions: {
      bodySizeLimit: "45mb",
      // 公网隧道（Serveo / Cloudflare Quick Tunnel）会把 Host 改写成内网目标，
      // Server Action 的 Origin 校验会直接拒绝请求（保存草稿/发信 500）。
      // 只放行本项目使用的隧道域名后缀，其余来源仍按同源校验。
      allowedOrigins: ["*.serveousercontent.com", "*.serveo.net", "*.trycloudflare.com"],
    },
    // 中间件会克隆请求体再转发，Next 默认只保留前 10MB，
    // 超限时正文被静默截断，Server Action 会报 "Unexpected end of form"。
    // 必须高于上面的 45MB 上限，否则带附件发信会在解析阶段失败。
    middlewareClientMaxBodySize: "50mb",
  },
  logging: {
    fetches: { fullUrl: false },
  },
};

export default nextConfig;
