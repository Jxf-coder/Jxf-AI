#!/bin/sh
# 公网反向隧道：把公网 HTTPS 入口转发到容器网络内的 web:3000。
# 默认使用 Pinggy 免费通道（免账号），地址由服务端分配并打印在日志中，形如：
#   https://<随机前缀>.run.pinggy-free.link
# 注意：
#   1) 免费通道单次会话约 60 分钟到期，且每次断开重连都会分配新地址，旧地址随即失效；
#   2) 之前的 localhost.run 免费通道在高峰期会排队限速（日志提示 slowed / delayed），已弃用；
#   3) 因此这里用循环守护：断线或到期后自动重连，并明确提示“以最新一条 https 链接为准”。
set -u

TARGET="${TUNNEL_TARGET:-jxf-ai:3000}"

echo "[tunnel] target=${TARGET} provider=pinggy"

while :; do
  echo "[tunnel] 正在向 Pinggy 申请公网地址，成功后日志会打印 https 链接..."
  ssh -T \
    -p 443 \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR \
    -o ConnectTimeout=15 \
    -o ServerAliveInterval=20 \
    -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes \
    -R "0:${TARGET}" \
    a.pinggy.io || true
  echo "[tunnel] 连接已断开或已到期：3 秒后重连；重连后地址会变化，请以最新一条 https 链接为准。"
  sleep 3
done
