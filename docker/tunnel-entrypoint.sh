#!/bin/sh
# Serveo 反向隧道：把公网 80 端口转发到容器网络内的 web:3000。
# 地址由 Serveo 分配并打印在日志中，形如：
#   Forwarding HTTP traffic from https://<随机子域>.serveousercontent.com
# 注意：Serveo 每次断开重连都会分配新地址，旧地址随即失效（访问返回 502）。
# 因此这里用循环守护：断线自动重连，并明确提示“以最新一行 Forwarding 为准”。
set -u

TARGET="${TUNNEL_TARGET:-jxf-ai:3000}"
PORT="${TUNNEL_PORT:-80}"

echo "[tunnel] target=${TARGET} public_port=${PORT}"

while :; do
  echo "[tunnel] 正在向 serveo.net 申请公网地址，成功后日志会打印 https 链接..."
  ssh -T \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR \
    -o ConnectTimeout=15 \
    -o ServerAliveInterval=20 \
    -o ServerAliveCountMax=3 \
    -o ExitOnForwardFailure=yes \
    -R "${PORT}:${TARGET}" \
    serveo.net || true
  echo "[tunnel] 连接已断开：3 秒后重连；重连后地址会变化，请以最新一行 Forwarding HTTP traffic 为准。"
  sleep 3
done
