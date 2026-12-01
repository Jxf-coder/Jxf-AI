# Jxf-AI 运维 runner 启动器（Windows 计划任务调用）
#
# 作用：常驻 `npm run ops:runner`，异常退出后 10 秒自动重启；
# 输出追加到 backups/ops-runner.log，避免计划任务无控制台时丢日志。
#
# 分工（Docker 部署）：
#   - 收信 / IDLE / 补拉 / 提醒 / 自动回复 / 群发 / 定时发信由 mail-worker 容器负责，
#     这里用 --no-mail 关闭，避免两个进程重复连同一个邮箱；
#   - 本进程只保留运维任务（备份 / 恢复演练，需要宿主机 docker CLI）、连接器体检、
#     产线与数据库维护。
#
# 不使用 Docker 部署时：把下面的 `-- --no-mail` 去掉，即可恢复宿主机全量模式
# （收信重新由本进程负责）。

$ErrorActionPreference = "Stop"

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $repoRoot

$logDir = Join-Path $repoRoot "backups"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir "ops-runner.log"

while ($true) {
  "[$(Get-Date -Format o)] starting ops:runner" | Out-File -FilePath $logFile -Append -Encoding utf8
  & npm.cmd run ops:runner -- --no-mail 2>&1 | Out-File -FilePath $logFile -Append -Encoding utf8
  $code = $LASTEXITCODE
  "[$(Get-Date -Format o)] ops:runner exited with $code, restart in 10s" |
    Out-File -FilePath $logFile -Append -Encoding utf8
  Start-Sleep -Seconds 10
}
