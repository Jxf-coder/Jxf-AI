"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Strikethrough,
  Table2,
  Underline,
} from "lucide-react";

import { MAIL_KEYWORD_OPTIONS } from "@/lib/mail/variables";

import { plainTextToParagraphs } from "./composeHtml";

/**
 * 写邮件 / 邮件群发唯一共用的富文本编辑器（contentEditable）。
 *
 * - 第一行：插入关键词 / 插入邮件模板 / 常用语 / 插入签名，统一为下拉；
 * - 第二行：字体、字号、颜色、粗斜下划删除、对齐、列表、链接、表格、图片等排版工具；
 * - 关键词数据源来自 MAIL_KEYWORD_OPTIONS，单发与群发完全一致；
 * - 签名区块与正文分开渲染：正文在上方可编辑，签名在下方只读并带分隔线，切换签名不覆盖正文；
 * - 输出 HTML 交给服务端 sanitizeRichMailHtml 再发信，前端只做排版。
 */

export interface UnifiedEmailEditorHandle {
  focus: () => void;
  insertHtml: (html: string) => void;
  insertText: (text: string) => void;
  setHtml: (html: string) => void;
  getHtml: () => string;
  getText: () => string;
}

export interface UnifiedEmailTemplateOption {
  id: string;
  name: string;
  body: string;
}

export interface UnifiedEmailQuickReplyOption {
  id: string;
  title: string;
  content: string;
}

export interface UnifiedEmailOption {
  value: string;
  label: string;
}

export interface UnifiedEmailEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  className?: string;
  minHeightClassName?: string;
  disabled?: boolean;
  /** 拖入本地文件时交给附件区处理 */
  onDropFiles?: (files: File[]) => void;
  /** 进入页面时聚焦正文并定位到顶部，方便直接打字 */
  autoFocus?: boolean;
  /** 模板下拉；插入到光标处，不覆盖已有正文 */
  templates?: UnifiedEmailTemplateOption[];
  onTemplateApplied?: (templateId: string) => void;
  /** 常用语下拉；插入到光标处，不覆盖已有正文与签名 */
  quickReplies?: UnifiedEmailQuickReplyOption[];
  /** 签名下拉；切换只更新下方签名区块 */
  signatures?: UnifiedEmailOption[];
  signatureId?: string;
  onSelectSignature?: (id: string) => void;
  /** 签名区块 HTML（只读展示，与正文分隔） */
  signatureHtml?: string;
}

const FONT_FACES = [
  { value: "", label: "默认字体" },
  { value: "Arial", label: "Arial" },
  { value: "Helvetica", label: "Helvetica" },
  { value: "Times New Roman", label: "Times New Roman" },
  { value: "Georgia", label: "Georgia" },
  { value: "微软雅黑", label: "微软雅黑" },
  { value: "宋体", label: "宋体" },
  { value: "黑体", label: "黑体" },
];

const FONT_SIZES = [
  { value: "", label: "默认字号" },
  { value: "2", label: "小" },
  { value: "3", label: "正常" },
  { value: "4", label: "中大" },
  { value: "5", label: "大" },
  { value: "6", label: "特大" },
];

const TOOL_BUTTON =
  "inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40";
const TOOL_SELECT = "ui-control ui-control-xs pr-5";

export const UnifiedEmailEditor = forwardRef<UnifiedEmailEditorHandle, UnifiedEmailEditorProps>(
  function UnifiedEmailEditor(
    {
      value,
      onChange,
      placeholder = "请输入邮件正文",
      className = "",
      minHeightClassName = "min-h-[260px]",
      disabled = false,
      onDropFiles,
      autoFocus = false,
      templates = [],
      onTemplateApplied,
      quickReplies = [],
      signatures = [],
      signatureId = "",
      onSelectSignature,
      signatureHtml = "",
    },
    ref,
  ) {
    const editorRef = useRef<HTMLDivElement | null>(null);
    const savedRange = useRef<Range | null>(null);
    const lastEmitted = useRef(value);

    // 仅在外部值变化（模板 / 草稿切换）时回写 DOM，避免输入过程中光标跳回开头
    useEffect(() => {
      const element = editorRef.current;
      if (!element) {
        return;
      }
      if (value !== lastEmitted.current && value !== element.innerHTML) {
        element.innerHTML = value;
        lastEmitted.current = value;
      }
    }, [value]);

    useEffect(() => {
      const element = editorRef.current;
      if (!element) {
        return;
      }
      element.innerHTML = value;
      lastEmitted.current = value;
      // 初始化只在挂载时执行一次
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 进入页面时把光标放到正文最顶部，签名区块不抢焦点
    useEffect(() => {
      if (!autoFocus || disabled) {
        return;
      }
      const element = editorRef.current;
      if (!element) {
        return;
      }
      element.focus();
      const selection = window.getSelection();
      if (!selection) {
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      savedRange.current = range.cloneRange();
      // 只在首次挂载时定位一次
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function emit(): void {
      const element = editorRef.current;
      if (!element) {
        return;
      }
      lastEmitted.current = element.innerHTML;
      onChange(element.innerHTML);
    }

    function rememberRange(): void {
      const selection = window.getSelection();
      const editor = editorRef.current;
      if (!selection || selection.rangeCount === 0 || !editor) {
        return;
      }
      const range = selection.getRangeAt(0);
      if (editor.contains(range.commonAncestorContainer)) {
        savedRange.current = range.cloneRange();
      }
    }

    function restoreRange(): void {
      const editor = editorRef.current;
      if (!editor) {
        return;
      }
      editor.focus();
      const range = savedRange.current;
      if (!range) {
        return;
      }
      const selection = window.getSelection();
      if (!selection) {
        return;
      }
      selection.removeAllRanges();
      selection.addRange(range);
    }

    function exec(command: string, argument?: string): void {
      if (disabled) {
        return;
      }
      restoreRange();
      document.execCommand("styleWithCSS", false, "false");
      document.execCommand(command, false, argument);
      rememberRange();
      emit();
    }

    function insertHtml(html: string): void {
      if (disabled) {
        return;
      }
      restoreRange();
      document.execCommand("insertHTML", false, html);
      rememberRange();
      emit();
    }

    function insertText(text: string): void {
      if (disabled) {
        return;
      }
      restoreRange();
      if (!document.execCommand("insertText", false, text)) {
        document.execCommand("insertHTML", false, text.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
      }
      rememberRange();
      emit();
    }

    function insertTable(): void {
      const input = window.prompt("插入表格：行数×列数，例如 3×3", "3×3");
      if (!input) {
        return;
      }
      const matched = /^(\d{1,2})\s*[x×*]\s*(\d{1,2})$/i.exec(input.trim());
      const rows = matched ? Math.min(20, Math.max(1, Number(matched[1]))) : 3;
      const cols = matched ? Math.min(10, Math.max(1, Number(matched[2]))) : 3;
      const cells = `<td style="padding:6px"><br></td>`.repeat(cols);
      const body = `<tr>${cells}</tr>`.repeat(rows);
      insertHtml(
        `<table border="1" cellpadding="6" style="border-collapse:collapse;width:100%"><tbody>${body}</tbody></table><p><br></p>`,
      );
    }

    function insertLink(): void {
      const url = window.prompt("请输入链接地址（http:// 或 https://）", "https://");
      if (!url) {
        return;
      }
      if (!/^https?:\/\//i.test(url.trim())) {
        window.alert("只支持 http:// 或 https:// 链接");
        return;
      }
      restoreRange();
      const selection = window.getSelection();
      const hasSelection = Boolean(selection && !selection.isCollapsed);
      if (hasSelection) {
        exec("createLink", url.trim());
      } else {
        insertHtml(
          `<a href="${url.trim()}" target="_blank" rel="noopener noreferrer">${url.trim()}</a>`,
        );
      }
    }

    function insertImage(): void {
      const url = window.prompt("请输入图片地址（http:// 或 https://）", "https://");
      if (!url) {
        return;
      }
      if (!/^https?:\/\//i.test(url.trim())) {
        window.alert("图片地址只支持 http:// 或 https://");
        return;
      }
      insertHtml(`<p><img src="${url.trim()}" style="max-width:100%" /></p>`);
    }

    function insertTemplate(templateId: string): void {
      const template = templates.find((item) => item.id === templateId);
      if (!template) {
        return;
      }
      // 插入到光标处，不覆盖已有正文
      insertHtml(plainTextToParagraphs(template.body));
      onTemplateApplied?.(templateId);
    }

    function insertQuickReply(quickReplyId: string): void {
      const picked = quickReplies.find((item) => item.id === quickReplyId);
      if (!picked) {
        return;
      }
      // 插入到光标处，不覆盖已有正文与签名
      insertHtml(plainTextToParagraphs(picked.content));
    }

    useImperativeHandle(ref, () => ({
      focus() {
        editorRef.current?.focus();
      },
      insertHtml,
      insertText,
      setHtml(html: string) {
        const element = editorRef.current;
        if (!element) {
          return;
        }
        element.innerHTML = html;
        lastEmitted.current = html;
        onChange(html);
      },
      getHtml() {
        return editorRef.current?.innerHTML ?? "";
      },
      getText() {
        return editorRef.current?.innerText ?? "";
      },
    }));

    const isEmpty = value.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim() === "";

    return (
      <div
        className={`overflow-hidden rounded-xl border border-black/[0.08] bg-white transition-colors focus-within:border-apple-blue/40 ${className}`}
      >
        {/* 第一行：业务功能下拉（关键词 / 模板 / 签名） */}
        <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] bg-apple-canvas/60 px-2 py-1.5">
          <select
            className={TOOL_SELECT}
            value=""
            disabled={disabled}
            title="插入关键词"
            aria-label="插入关键词"
            onChange={(event) => {
              const token = event.target.value;
              event.target.value = "";
              if (token) {
                insertText(token);
              }
            }}
          >
            <option value="">插入关键词</option>
            {MAIL_KEYWORD_OPTIONS.map((item) => (
              <option key={item.token} value={item.token}>
                {item.label}
              </option>
            ))}
          </select>
          <select
            className={TOOL_SELECT}
            value=""
            disabled={disabled || templates.length === 0}
            title={templates.length > 0 ? "插入邮件模板" : "暂无邮件模板"}
            aria-label="插入邮件模板"
            onChange={(event) => {
              const templateId = event.target.value;
              event.target.value = "";
              if (templateId) {
                insertTemplate(templateId);
              }
            }}
          >
            <option value="">{templates.length > 0 ? "插入邮件模板" : "暂无邮件模板"}</option>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <select
            className={TOOL_SELECT}
            value=""
            disabled={disabled || quickReplies.length === 0}
            title={quickReplies.length > 0 ? "插入常用语" : "暂无常用语"}
            aria-label="插入常用语"
            onChange={(event) => {
              const quickReplyId = event.target.value;
              event.target.value = "";
              if (quickReplyId) {
                insertQuickReply(quickReplyId);
              }
            }}
          >
            <option value="">{quickReplies.length > 0 ? "常用语" : "暂无常用语"}</option>
            {quickReplies.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
          <select
            className={TOOL_SELECT}
            value={signatureId}
            disabled={disabled || (signatures.length === 0 && !signatureId)}
            title="插入签名"
            aria-label="插入签名"
            onChange={(event) => onSelectSignature?.(event.target.value)}
          >
            <option value="">插入签名</option>
            {signatures.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        {/* 第二行：富文本排版工具栏 */}
        <div className="flex flex-wrap items-center gap-1 border-b border-black/[0.06] px-2 py-1.5">
          <select
            className={TOOL_SELECT}
            value=""
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value) {
                exec("fontName", event.target.value);
              }
              event.target.value = "";
            }}
            aria-label="字体"
          >
            {FONT_FACES.map((item) => (
              <option key={item.value || "default"} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <select
            className={TOOL_SELECT}
            value=""
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value) {
                exec("fontSize", event.target.value);
              }
              event.target.value = "";
            }}
            aria-label="字号"
          >
            {FONT_SIZES.map((item) => (
              <option key={item.value || "default"} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <label
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-500 hover:bg-apple-canvas"
            title="字体颜色"
            onMouseDown={rememberRange}
          >
            <span className="text-[13px] font-semibold leading-none">A</span>
            <span className="ml-0.5 h-3.5 w-1 rounded-sm bg-gradient-to-b from-rose-500 to-amber-400" />
            <input
              type="color"
              className="sr-only"
              disabled={disabled}
              onChange={(event) => exec("foreColor", event.target.value)}
              aria-label="字体颜色"
            />
          </label>
          <span className="mx-1 h-4 w-px bg-black/[0.08]" />
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="加粗" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("bold")}>
            <Bold className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="斜体" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("italic")}>
            <Italic className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="下划线" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("underline")}>
            <Underline className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="删除线" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("strikeThrough")}>
            <Strikethrough className="h-3.5 w-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-black/[0.08]" />
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="左对齐" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("justifyLeft")}>
            <AlignLeft className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="居中" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("justifyCenter")}>
            <AlignCenter className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="右对齐" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("justifyRight")}>
            <AlignRight className="h-3.5 w-3.5" />
          </button>
          <span className="mx-1 h-4 w-px bg-black/[0.08]" />
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="无序列表" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("insertUnorderedList")}>
            <List className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="有序列表" onMouseDown={(e) => e.preventDefault()} onClick={() => exec("insertOrderedList")}>
            <ListOrdered className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="插入超链接" onMouseDown={(e) => e.preventDefault()} onClick={insertLink}>
            <Link2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="插入表格" onMouseDown={(e) => e.preventDefault()} onClick={insertTable}>
            <Table2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" className={TOOL_BUTTON} disabled={disabled} title="插入图片" onMouseDown={(e) => e.preventDefault()} onClick={insertImage}>
            <ImageIcon className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="relative">
          {isEmpty ? (
            <span className="pointer-events-none absolute left-3.5 top-3 text-[13px] text-zinc-400">
              {placeholder}
            </span>
          ) : null}
          <div
            ref={editorRef}
            contentEditable={!disabled}
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            className={`w-full px-3.5 py-3 text-[13px] leading-relaxed text-zinc-800 outline-none [&_a]:text-apple-blue [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-black/10 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-500 [&_img]:max-w-full [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:text-[12.5px] [&_td]:align-top [&_ul]:list-disc [&_ul]:pl-5 ${minHeightClassName}`}
            onInput={emit}
            onBlur={() => {
              rememberRange();
              emit();
            }}
            onKeyUp={rememberRange}
            onMouseUp={rememberRange}
            onDragOver={(event) => {
              if (onDropFiles && event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
              }
            }}
            onDrop={(event) => {
              if (!onDropFiles) {
                return;
              }
              const files = Array.from(event.dataTransfer.files ?? []);
              if (files.length > 0) {
                event.preventDefault();
                onDropFiles(files);
              }
            }}
          />
        </div>
        {signatureHtml.trim() ? (
          <div className="border-t border-dashed border-black/[0.14] bg-apple-canvas/50 px-3.5 py-3">
            <p className="mb-1 text-[10.5px] font-medium tracking-wide text-zinc-400">邮件签名（正文与签名分开）</p>
            <div
              contentEditable={false}
              aria-readonly="true"
              className="select-text text-[13px] leading-relaxed text-zinc-500 [&_a]:text-apple-blue [&_a]:underline [&_img]:max-w-full [&_p]:mb-1"
              dangerouslySetInnerHTML={{ __html: signatureHtml }}
            />
          </div>
        ) : null}
      </div>
    );
  },
);
