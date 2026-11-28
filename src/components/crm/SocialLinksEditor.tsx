"use client";

import { useState } from "react";

import { Plus, Trash2 } from "lucide-react";

import { fieldLabel, input, meta } from "@/components/knowledge/tokens";
import { Select } from "@/components/ui/select";
import {
  SOCIAL_LINK_MAX,
  SOCIAL_PLATFORMS,
  type SocialLink,
} from "@/lib/crm/social-links";

interface SocialLinksEditorProps {
  /** 表单字段名：整行数据以 JSON 文本写进隐藏 input */
  name?: string;
  defaultValue?: readonly SocialLink[];
  label?: string;
  hint?: string;
}

/** 空白行默认平台：新增时先给一个最常用的，减少一次选择 */
const BLANK_ROW: SocialLink = { platform: "LinkedIn", url: "", note: "" };

/**
 * 「社媒链接」动态列表：每条 = 平台类型 + 链接 + 备注，可增删。
 *
 * 只用内部状态维护行数据，提交时把整组行序列化成 JSON（服务端会再归一化一次），
 * 因此新增弹窗与编辑抽屉可以共用同一份实现。
 */
export function SocialLinksEditor({
  name = "socialLinks",
  defaultValue = [],
  label = "社媒链接",
  hint = "支持 LinkedIn、WhatsApp、Facebook、Instagram、TikTok 等主页或沟通链接，可添加多条。",
}: SocialLinksEditorProps) {
  const [rows, setRows] = useState<SocialLink[]>(() =>
    defaultValue.map((row) => ({
      platform: row.platform || "其他",
      url: row.url,
      note: row.note,
    })),
  );

  function updateRow(index: number, patch: Partial<SocialLink>) {
    setRows((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }

  function addRow() {
    setRows((current) => (current.length >= SOCIAL_LINK_MAX ? current : [...current, { ...BLANK_ROW }]));
  }

  function removeRow(index: number) {
    setRows((current) => current.filter((_, rowIndex) => rowIndex !== index));
  }

  return (
    <div className="min-w-0">
      <input type="hidden" name={name} value={JSON.stringify(rows)} />
      <div className="flex items-center justify-between gap-2">
        <span className={fieldLabel}>{label}</span>
        <span className={meta}>
          {rows.length} / {SOCIAL_LINK_MAX}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="rounded-2xl bg-apple-canvas px-3.5 py-2.5 text-[12px] text-zinc-400">{hint}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row, index) => (
            <li
              key={index}
              className="flex flex-wrap items-center gap-2 rounded-2xl bg-apple-canvas p-2"
            >
              <Select
                className="w-[8.5rem] shrink-0"
                value={row.platform}
                onValueChange={(value) => updateRow(index, { platform: value })}
                options={SOCIAL_PLATFORMS.map((platform) => ({ value: platform, label: platform }))}
                aria-label={`第 ${index + 1} 条社媒平台`}
              />
              <input
                className={`${input} min-w-[10rem] flex-1 bg-white`}
                value={row.url}
                maxLength={500}
                placeholder="链接，如 linkedin.com/company/xxx"
                aria-label={`第 ${index + 1} 条社媒链接`}
                onChange={(event) => updateRow(index, { url: event.target.value })}
              />
              <input
                className={`${input} w-full bg-white sm:w-[9.5rem]`}
                value={row.note}
                maxLength={120}
                placeholder="备注（选填）"
                aria-label={`第 ${index + 1} 条社媒备注`}
                onChange={(event) => updateRow(index, { note: event.target.value })}
              />
              <button
                type="button"
                aria-label={`删除第 ${index + 1} 条社媒链接`}
                title="删除这条链接"
                onClick={() => removeRow(index)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white hover:text-rose-600"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={addRow}
        disabled={rows.length >= SOCIAL_LINK_MAX}
        className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-xl bg-apple-canvas px-3 text-[12px] font-medium text-zinc-800 transition-colors hover:bg-apple-hover-tint disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Plus className="h-3.5 w-3.5" />
        添加链接
      </button>
    </div>
  );
}
