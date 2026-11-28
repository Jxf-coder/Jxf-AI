"use client";

import { useState } from "react";

import { input } from "@/components/knowledge/tokens";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Modal } from "@/components/ui/modal";
import { toast } from "@/components/ui/toast";

interface TokenRevealModalProps {
  token: string;
  /** 仅在已复制或用户在二次确认中选择「确认关闭」后调用 */
  onClose: () => void;
}

/**
 * 新令牌明文弹窗：全局居中展示，强制确认复制状态。
 * 未点击「复制令牌」时，任何关闭入口都会先弹出二次确认。
 *
 * 弹层本体与二次确认分别复用共享 Modal / ConfirmDialog，弹层栈与 Escape 由共享 overlay 统一处理。
 */
export function TokenRevealModal({ token, onClose }: TokenRevealModalProps) {
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  async function copyToken() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      setCopyFailed(false);
      toast("已复制到剪贴板");
      return;
    } catch {
      // 剪贴板受限时退回选区复制
    }
    const field = document.getElementById("issued-token-plaintext") as HTMLInputElement | null;
    field?.focus();
    field?.select();
    try {
      if (document.execCommand("copy")) {
        setCopied(true);
        setCopyFailed(false);
        toast("已复制到剪贴板");
        return;
      }
    } catch {
      // 忽略，下面统一提示
    }
    setCopyFailed(true);
  }

  function requestClose() {
    if (!copied) {
      setConfirming(true);
      return;
    }
    onClose();
  }

  return (
    <>
      <Modal
        open
        wide={false}
        title="新令牌（仅显示一次）"
        description="请立即复制并妥善保存；关闭后无法再次查看明文。"
        onClose={requestClose}
        footer={
          <>
            <Button variant="ghost" onClick={requestClose}>
              确定
            </Button>
            <Button variant="primary" onClick={copyToken}>
              {copied ? "已复制" : "复制令牌"}
            </Button>
          </>
        }
      >
        <input
          id="issued-token-plaintext"
          className={`${input} w-full font-mono text-[12px]`}
          readOnly
          value={token}
          onFocus={(event) => event.currentTarget.select()}
        />

        {copyFailed ? (
          <p className="mt-2 text-[12px] text-rose-600">
            自动复制失败，请手动选中上面的令牌复制后再关闭。
          </p>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={confirming}
        title="确认关闭"
        description="您尚未复制新令牌，关闭后将无法再次查看明文，确定要关闭吗？"
        confirmLabel="确认关闭"
        cancelLabel="返回复制"
        danger
        onConfirm={onClose}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
