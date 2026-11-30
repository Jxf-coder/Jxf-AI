"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Alert } from "@/components/ui/alert";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";
import { btnBlue, btnGhost, emptyState, fieldLabel, input, meta } from "@/components/knowledge/tokens";
import {
  MERGE_TRANSFER_LABELS,
  buildMergeRows,
  type MergeChoice,
  type MergeRequestDetail,
} from "@/lib/crm/account-merge";
import {
  REJECT_REASON_MAX_LENGTH,
  REJECT_REASON_REQUIRED_MESSAGE,
  isRejectReasonFilled,
} from "@/lib/crm/approval-reason";

import { decideMergeRequest, loadMergeRequest } from "@/app/(app)/crm/accounts/merge-request-actions";

export interface MergeApprovalItem {
  id: string;
  sourceId: string;
  sourceLabel: string;
  targetId: string;
  targetLabel: string;
  requesterName: string;
  requesterLevel: string;
  reason: string;
  submittedAt: string;
}

function choiceOf(detail: MergeRequestDetail, key: string): MergeChoice {
  return detail.choices[key] ?? "target";
}

/**
 * 审批中心的「合并申请」：列表 + 合并方案预览 + 批准/驳回。
 *
 * 批准后由服务端在单个事务内执行字段更新与关联数据迁移；
 * 驳回只改申请状态，双方档案不做任何改动。
 */
export function MergeApprovals({ requests }: { requests: MergeApprovalItem[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MergeRequestDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  function openRequest(requestId: string) {
    setOpenId(requestId);
    setDetail(null);
    setError("");
    setNote("");
    setLoading(true);
    void (async () => {
      const result = await loadMergeRequest({ requestId });
      setLoading(false);
      if (result.ok) {
        setDetail(result.request);
      } else {
        setError(result.message);
      }
    })();
  }

  function closeRequest() {
    if (pending) {
      return;
    }
    setOpenId(null);
    setDetail(null);
    setError("");
    setNote("");
  }

  function decide(approve: boolean) {
    if (!openId) {
      return;
    }
    if (!approve && !isRejectReasonFilled(note)) {
      return;
    }
    const requestId = openId;
    startTransition(async () => {
      const result = await decideMergeRequest({ requestId, approve, note });
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setOpenId(null);
        setDetail(null);
        setNote("");
        router.refresh();
      }
    });
  }

  // 列表清空后即卸载，处理结果由全局 toast 承接
  if (requests.length === 0) {
    return null;
  }

  const planRows =
    detail?.sourceSnapshot && detail.targetSnapshot
      ? buildMergeRows(detail.targetSnapshot, detail.sourceSnapshot).filter(
          (row) => choiceOf(detail, row.key) !== "target",
        )
      : [];
  const counts = detail
    ? MERGE_TRANSFER_LABELS.map((item) => ({
        label: item.label,
        value: detail.counts[item.key],
      })).filter((item) => item.value > 0)
    : [];

  return (
    <div>
      {requests.length > 0 ? (
        <section className="settings-group">
          <h2 className="settings-group-title">合并申请（{requests.length}）</h2>
        {requests.map((item) => (
          <div className="settings-card" key={item.id}>
            <div className="settings-row">
              <span className="settings-label">合并</span>
              <div className="settings-value">
                <a className="link-action" href={`/crm/archives/${item.sourceId}`}>
                  {item.sourceLabel}
                </a>
                <span className="perm-muted"> → </span>
                <a className="link-action" href={`/crm/archives/${item.targetId}`}>
                  {item.targetLabel}
                </a>
                <span className="perm-muted">（前者归档，后者保留）</span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">申请人</span>
              <div className="settings-value">
                {item.requesterName}
                <span className={`badge level-${item.requesterLevel.toLowerCase()}`}>
                  {item.requesterLevel}
                </span>
                <span className="perm-muted"> · {item.submittedAt}</span>
              </div>
            </div>
            <div className="settings-row">
              <span className="settings-label">原因</span>
              <div className="settings-value">{item.reason}</div>
            </div>
            <div className="settings-row">
              <span className="settings-label">操作</span>
              <div className="settings-value approval-actions">
                <button
                  type="button"
                  className="button"
                  onClick={() => openRequest(item.id)}
                  disabled={pending}
                >
                  查看方案并审批
                </button>
              </div>
            </div>
          </div>
        ))}
        </section>
      ) : null}

      <Modal
        open={openId !== null}
        title="合并申请审批"
        description="预览确认后才会执行；驳回不修改任何档案"
        pending={pending}
        onClose={closeRequest}
        footer={
          <>
            <button type="button" className={btnGhost} onClick={closeRequest} disabled={pending}>
              关闭
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={() => decide(false)}
              disabled={pending || !detail?.canDecide || !isRejectReasonFilled(note)}
            >
              {pending ? "处理中…" : "驳回申请"}
            </button>
            <button
              type="button"
              className={btnBlue}
              onClick={() => decide(true)}
              disabled={pending || !detail?.canDecide}
            >
              {pending ? "处理中…" : "批准并合并"}
            </button>
          </>
        }
      >
        {loading ? <p className={meta}>正在读取合并方案…</p> : null}
        {error ? (
          <p className="rounded-2xl bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-600">{error}</p>
        ) : null}
        {detail ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-2xl border border-apple-blue/30 bg-apple-blue/[0.04] p-3">
                <span className="rounded-full bg-apple-blue px-2 py-0.5 text-[10px] font-semibold text-white">
                  主档案 · 最终保留
                </span>
                <p className="mt-2 truncate text-[13px] font-semibold text-zinc-900">
                  {detail.target.name}
                </p>
                <p className="text-[11px] tabular-nums text-zinc-500">{detail.target.code}</p>
              </div>
              <div className="rounded-2xl border border-black/[0.08] bg-zinc-50 p-3">
                <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[10px] font-semibold text-zinc-700">
                  被合并档案 · 归档
                </span>
                <p className="mt-2 truncate text-[13px] font-semibold text-zinc-900">
                  {detail.source.name}
                </p>
                <p className="text-[11px] tabular-nums text-zinc-500">{detail.source.code}</p>
              </div>
            </div>

            <div>
              <p className="text-[11px] font-medium text-zinc-500">申请信息</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-700">
                申请人：{detail.requesterName}（{detail.requesterLevel}）· 提交于{" "}
                {new Date(detail.createdAt).toLocaleString("zh-CN", { hour12: false })}
              </p>
              <p className="mt-0.5 text-[12.5px] leading-relaxed text-zinc-700">原因：{detail.reason}</p>
            </div>

            <div>
              <p className="text-[11px] font-medium text-zinc-500">
                字段选择方案
                {planRows.length > 0 ? `（${planRows.length} 项将变更）` : "（全部保留主档案）"}
              </p>
              {planRows.length === 0 ? (
                <p className={`${meta} mt-1`}>不修改主档案字段，仅迁移关联数据。</p>
              ) : (
                <ul className="mt-1.5 space-y-1.5">
                  {planRows.map((row) => {
                    const choice = choiceOf(detail, row.key);
                    const nextValue =
                      choice === "concat"
                        ? [row.mainValue, row.mergedValue]
                            .filter((value) => value.trim().length > 0)
                            .join("\n\n")
                        : choice === "keep_both"
                          ? `${row.mainValue || "空"}（主档案保留）+ 另建次要联系人：${row.mergedValue || "空"}`
                          : row.mergedValue;
                    return (
                      <li
                        key={row.key}
                        className="rounded-xl border border-black/[0.06] bg-white px-2.5 py-1.5"
                      >
                        <p className="text-[12px] font-medium text-zinc-800">
                          {row.label}
                          <span className="ml-1.5 rounded-full bg-apple-canvas px-1.5 py-0.5 text-[10px] font-normal text-zinc-500">
                            {choice === "concat"
                              ? "合并拼接"
                              : choice === "keep_both"
                                ? "两者都保留"
                                : "采用被合并档案"}
                          </span>
                        </p>
                        <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[11.5px] text-zinc-500">
                          当前：{row.mainValue || "空"} → 合并后：{nextValue || "空"}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div>
              <p className="text-[11px] font-medium text-zinc-500">待迁移关联数据</p>
              {detail.sourceSnapshot && detail.targetSnapshot ? (
                counts.length === 0 ? (
                  <p className={`${meta} mt-1`}>该客户没有需要迁移的关联数据。</p>
                ) : (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {counts.map((item) => (
                      <span
                        key={item.label}
                        className="rounded-full bg-apple-canvas px-2 py-0.5 text-[11px] text-zinc-600"
                      >
                        {item.label} {item.value}
                      </span>
                    ))}
                  </div>
                )
              ) : (
                <p className={`${meta} mt-1`}>档案已归档或超出可见范围，无法统计关联数据。</p>
              )}
            </div>

            {detail.blockedReason ? (
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-[11.5px] text-amber-700 ring-1 ring-inset ring-amber-200">
                {detail.blockedReason}
              </p>
            ) : null}

            <label className="block">
              <span className={fieldLabel}>审批意见（通过选填；驳回必填，最多 200 字）</span>
              <input
                className={input}
                value={note}
                maxLength={REJECT_REASON_MAX_LENGTH}
                onChange={(event) => setNote(event.target.value)}
                placeholder="如：确认为同一集团重复建档"
              />
            </label>

            {isRejectReasonFilled(note) ? null : (
              <Alert variant="inline" tone="warning" className="mb-0">
                {REJECT_REASON_REQUIRED_MESSAGE}
              </Alert>
            )}

            {!detail.canDecide ? (
              <p className={emptyState}>当前账号不能审批这条申请。</p>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
