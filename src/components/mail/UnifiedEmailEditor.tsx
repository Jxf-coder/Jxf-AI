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
  ImagePlus,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Strikethrough,
  Table2,
  Underline,
  Loader2,
} from "lucide-react";

import { toast } from "@/components/ui/toast";
import { MAIL_KEYWORD_OPTIONS } from "@/lib/mail/variables";

import { plainTextToParagraphs } from "./composeHtml";

/**
 * 写邮件 / 邮件群发唯一共用的富文本编辑器（contentEditable）。
 *
 * - 第一行：插入关键词 / 插入邮件模板 / 常用语 / 插入签名，统一为下拉；
 * - 第二行：字体、字号、颜色、粗斜下划删除、对齐、列表、链接、表格、图片等排版工具；
 * - 模板 / 常用语只追加到光标处，不会覆盖已有正文；
 * - 字号统一使用 pt（8–28），默认 12 pt；
 * - 图片支持本地文件上传与公网地址，点击已插入图片可调整尺寸；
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
  /** 签名区块 HTML（只读展示，与正文分隔；含内嵌图片的站内预览地址） */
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

/** 字号统一为磅值；12 pt 为默认档（与正文基础字号一致） */
const DEFAULT_FONT_SIZE_PT = 12;
const FONT_SIZE_PT_OPTIONS = [8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28];

/** execCommand 在 styleWithCSS 下生成的关键字号，转换 pt 前需要识别 */
const LEGACY_FONT_SIZE_VALUE = /^(?:-webkit-)?(?:xxx-large|xx-large|x-large|large|medium|small|x-small)$/i;
const MAX_LOCAL_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_WIDTH_PRESETS = ["25%", "50%", "75%", "100%"];
const IMAGE_SELECTED_CLASS = "mail-editor-selected-image";

const TOOL_BUTTON =
  "inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-apple-canvas hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40";
const TOOL_SELECT = "ui-control ui-control-xs pr-5";

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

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
    const imageInputRef = useRef<HTMLInputElement | null>(null);
    const colorInputRef = useRef<HTMLInputElement | null>(null);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [selectedImage, setSelectedImage] = useState<HTMLImageElement | null>(null);
    const [customWidth, setCustomWidth] = useState("");
    const [imagePanelOpen, setImagePanelOpen] = useState(false);
    const [imageUrl, setImageUrl] = useState("");

    // 仅在外部值变化（草稿切换等）时回写 DOM，避免输入过程中光标跳回开头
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

    /** 取一个仍然有效的插入位置；选区失效时回退到正文末尾 */
    function resolveRange(): Range | null {
      const editor = editorRef.current;
      if (!editor) {
        return null;
      }
      const range = savedRange.current?.cloneRange();
      if (range && editor.contains(range.commonAncestorContainer)) {
        return range;
      }
      const fallback = document.createRange();
      fallback.selectNodeContents(editor);
      fallback.collapse(false);
      return fallback;
    }

    function restoreRange(): void {
      const editor = editorRef.current;
      if (!editor) {
        return;
      }
      editor.focus();
      const range = resolveRange();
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

    /**
     * 插入 HTML。
     * - 默认先清空选中内容（关键词、链接等“替换选区”行为）；
     * - append 模式把选区折叠到末尾再插入，模板 / 常用语永远不会覆盖已有正文。
     */
    function insertHtml(html: string, options?: { append?: boolean }): void {
      if (disabled) {
        return;
      }
      restoreRange();
      if (options?.append) {
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          const range = selection.getRangeAt(0);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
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

    /** 按磅值设置选中文字字号；无选区时作用在后续输入 */
    function applyFontSize(pt: number): void {
      if (disabled) {
        return;
      }
      restoreRange();
      // execCommand 只认 1–7 档：先用最大档占位，再统一改写成 pt
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand("fontSize", false, "7");
      document.execCommand("styleWithCSS", false, "false");
      const root = editorRef.current;
      if (root) {
        root.querySelectorAll('font[size="7"]').forEach((node) => {
          const span = document.createElement("span");
          span.style.fontSize = `${pt}pt`;
          while (node.firstChild) {
            span.appendChild(node.firstChild);
          }
          node.replaceWith(span);
        });
        root.querySelectorAll("span[style], font").forEach((node) => {
          const element = node as HTMLElement;
          if (LEGACY_FONT_SIZE_VALUE.test(element.style.fontSize)) {
            element.style.fontSize = `${pt}pt`;
          }
        });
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
      restoreRange();
      const selection = window.getSelection();
      const editor = editorRef.current;
      if (!selection || selection.rangeCount === 0 || !editor) {
        return;
      }
      const range = selection.getRangeAt(0);
      if (!editor.contains(range.commonAncestorContainer)) {
        return;
      }
      range.deleteContents();

      // 直接构建 DOM 并写内联样式：execCommand("insertHTML") 会丢掉 border-* 声明，
      // 导致表格在编辑/预览/发送时都看不到边框。
      const border = "1px solid #000000";
      const table = document.createElement("table");
      table.setAttribute("border", "1");
      table.setAttribute("cellpadding", "6");
      table.style.borderCollapse = "collapse";
      table.style.width = "100%";
      table.style.border = border;
      const tbody = document.createElement("tbody");
      for (let rowIndex = 0; rowIndex < rows; rowIndex += 1) {
        const tr = document.createElement("tr");
        for (let colIndex = 0; colIndex < cols; colIndex += 1) {
          const td = document.createElement("td");
          td.style.padding = "6px";
          td.style.border = border;
          td.appendChild(document.createElement("br"));
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      range.insertNode(table);
      const tail = document.createElement("p");
      tail.appendChild(document.createElement("br"));
      table.after(tail);

      const caret = document.createRange();
      caret.setStart(tail, 0);
      caret.collapse(true);
      selection.removeAllRanges();
      selection.addRange(caret);
      rememberRange();
      emit();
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

    function insertImageByUrl(raw: string): void {
      const url = raw.trim();
      if (!/^https?:\/\//i.test(url)) {
        toast("图片地址只支持 http:// 或 https://", "error");
        return;
      }
      insertHtml(`<p><img src="${escapeAttribute(url)}" style="max-width:100%" /></p>`);
      setImagePanelOpen(false);
      setImageUrl("");
    }

    /** 本地图片：先上传到站内目录，发信时由服务端转成 cid 内嵌，草稿里只存短地址 */
    async function uploadLocalImage(file: File): Promise<void> {
      if (!file.type.startsWith("image/")) {
        toast("只能插入图片文件", "error");
        return;
      }
      if (file.size > MAX_LOCAL_IMAGE_BYTES) {
        toast("图片不能超过 5MB", "error");
        return;
      }
      // 上传是异步的：先把当前光标位置记下来，完成后仍在原处插入
      rememberRange();
      const targetRange = savedRange.current?.cloneRange() ?? null;
      setUploadingImage(true);
      try {
        const body = new FormData();
        body.set("image", file);
        const response = await fetch("/api/mail/compose/image", { method: "POST", body });
        const payload = (await response.json().catch(() => null)) as
          | { ok?: boolean; url?: string; message?: string }
          | null;
        if (!response.ok || !payload?.url) {
          throw new Error(payload?.message || "图片上传失败");
        }
        if (targetRange) {
          savedRange.current = targetRange;
        }
        insertHtml(
          `<p><img src="${escapeAttribute(payload.url)}" alt="${escapeAttribute(
            file.name,
          )}" style="max-width:100%" /></p>`,
        );
        setImagePanelOpen(false);
      } catch (error) {
        toast(error instanceof Error ? error.message : "图片上传失败", "error");
      } finally {
        setUploadingImage(false);
      }
    }

    function insertTemplate(templateId: string): void {
      const template = templates.find((item) => item.id === templateId);
      if (!template) {
        return;
      }
      // 追加插入：即使正文里有选区也不覆盖，避免连续插模板时整篇被替换
      insertHtml(plainTextToParagraphs(template.body), { append: true });
      onTemplateApplied?.(templateId);
    }

    function insertQuickReply(quickReplyId: string): void {
      const picked = quickReplies.find((item) => item.id === quickReplyId);
      if (!picked) {
        return;
      }
      // 追加插入到光标处，不覆盖已有正文与签名
      insertHtml(plainTextToParagraphs(picked.content), { append: true });
    }

    function selectImage(image: HTMLImageElement): void {
      const root = editorRef.current;
      if (root) {
        root
          .querySelectorAll(`img.${IMAGE_SELECTED_CLASS}`)
          .forEach((node) => node.classList.remove(IMAGE_SELECTED_CLASS));
      }
      image.classList.add(IMAGE_SELECTED_CLASS);
      setSelectedImage(image);
      setCustomWidth("");
    }

    function applyImageWidth(width: string): void {
      const image = selectedImage;
      if (!image) {
        return;
      }
      image.style.width = width;
      image.style.height = "auto";
      image.removeAttribute("height");
      emit();
    }

    function removeSelectedImage(): void {
      const image = selectedImage;
      if (!image) {
        return;
      }
      image.remove();
      setSelectedImage(null);
      setCustomWidth("");
      emit();
    }

    useImperativeHandle(ref, () => ({
      focus() {
        editorRef.current?.focus();
      },
      insertHtml(html: string) {
        insertHtml(html);
      },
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
        {/* 第一行：业务功能下拉（关键词 / 模板 / 常用语 / 签名） */}
        <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] bg-apple-canvas/60 px-2 py-1.5">
          <select
            className={TOOL_SELECT}
            value=""
            disabled={disabled}
            title="插入关键词"
            aria-label="插入关键词"
            onMouseDown={rememberRange}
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
            onMouseDown={rememberRange}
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
            onMouseDown={rememberRange}
            onChange={(event) => {
              const quickReplyId = event.target.value;
              event.target.value = "";
              if (quickReplyId) {
                insertQuickReply(quickReplyId);
              }
            }}
          >
            <option value="">{quickReplies.length > 0 ? "插入常用语" : "暂无常用语"}</option>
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
            onMouseDown={rememberRange}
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
            onMouseDown={rememberRange}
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
            title="字号（pt）"
            aria-label="字号"
            onMouseDown={rememberRange}
            onChange={(event) => {
              const size = Number(event.target.value);
              event.target.value = "";
              if (Number.isFinite(size) && size > 0) {
                applyFontSize(size);
              }
            }}
          >
            <option value="">默认字号（{DEFAULT_FONT_SIZE_PT} pt）</option>
            {FONT_SIZE_PT_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {size} pt
              </option>
            ))}
          </select>
          <label
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-500 hover:bg-apple-canvas"
            title="字体颜色"
            onMouseDown={(event) => {
              rememberRange();
              event.preventDefault();
            }}
            onClick={() => {
              colorInputRef.current?.showPicker?.();
            }}
          >
            <span className="text-[13px] font-semibold leading-none">A</span>
            <span className="ml-0.5 h-3.5 w-1 rounded-sm bg-gradient-to-b from-rose-500 to-amber-400" />
            <input
              ref={colorInputRef}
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
          <button
            type="button"
            className={TOOL_BUTTON}
            disabled={disabled || uploadingImage}
            title="插入图片（本地文件 / 图片地址）"
            aria-label="插入图片"
            onMouseDown={(e) => {
              e.preventDefault();
              rememberRange();
            }}
            onClick={() => setImagePanelOpen((open) => !open)}
          >
            {uploadingImage ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImageIcon className="h-3.5 w-3.5" />}
          </button>
        </div>
        {imagePanelOpen ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] bg-apple-canvas/50 px-2 py-1.5 text-[11.5px] text-zinc-600">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 font-medium text-apple-blue ring-1 ring-black/[0.08] hover:bg-apple-blue-soft/40 disabled:opacity-50"
              disabled={disabled || uploadingImage}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => imageInputRef.current?.click()}
            >
              <ImagePlus className="h-3.5 w-3.5" />
              {uploadingImage ? "上传中…" : "选择本地图片"}
            </button>
            <span className="text-zinc-400">或</span>
            <input
              value={imageUrl}
              onChange={(event) => setImageUrl(event.target.value)}
              placeholder="https://example.com/image.png"
              className="ui-control ui-control-xs w-[240px]"
              aria-label="图片地址"
            />
            <button
              type="button"
              className="rounded-md bg-white px-2 py-1 font-medium text-zinc-700 ring-1 ring-black/[0.08] hover:bg-apple-canvas"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => insertImageByUrl(imageUrl)}
            >
              插入地址
            </button>
            <span className="text-[11px] text-zinc-400">本地图片 ≤ 5MB；插入后点击图片可调整尺寸</span>
          </div>
        ) : null}
        {selectedImage ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-black/[0.06] bg-apple-blue-soft/30 px-2 py-1.5 text-[11.5px] text-zinc-600">
            <span className="font-medium text-zinc-700">图片尺寸</span>
            {IMAGE_WIDTH_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 ring-1 ring-black/[0.08] hover:bg-apple-canvas"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyImageWidth(preset)}
              >
                {preset}
              </button>
            ))}
            <input
              value={customWidth}
              onChange={(event) => setCustomWidth(event.target.value.replace(/[^\d]/g, ""))}
              placeholder="宽度 px"
              className="ui-control ui-control-xs w-[84px]"
              aria-label="图片宽度像素"
            />
            <button
              type="button"
              className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 ring-1 ring-black/[0.08] hover:bg-apple-canvas"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const px = Number(customWidth);
                if (!Number.isFinite(px) || px < 20 || px > 2000) {
                  toast("图片宽度需在 20–2000 px 之间", "error");
                  return;
                }
                applyImageWidth(`${Math.round(px)}px`);
              }}
            >
              应用
            </button>
            <button
              type="button"
              className="rounded-md px-2 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
              onMouseDown={(e) => e.preventDefault()}
              onClick={removeSelectedImage}
            >
              删除图片
            </button>
          </div>
        ) : null}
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
            className={`w-full px-3.5 py-3 text-[12pt] leading-relaxed text-zinc-800 outline-none selection:bg-[#b4d5fe] selection:text-zinc-900 [&_a]:text-apple-blue [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-black/10 [&_blockquote]:pl-3 [&_blockquote]:text-zinc-500 [&_img]:max-w-full [&_ol]:list-decimal [&_ol]:pl-5 [&_table]:border-collapse [&_table]:text-[12px] [&_td]:align-top [&_td]:border [&_td]:border-black [&_table]:border [&_table]:border-black [&_ul]:list-disc [&_ul]:pl-5 ${minHeightClassName}`}
            onInput={emit}
            onBlur={() => {
              rememberRange();
              emit();
            }}
            onKeyUp={rememberRange}
            onMouseUp={rememberRange}
            onClick={(event) => {
              const target = event.target;
              if (target instanceof HTMLImageElement) {
                selectImage(target);
              } else if (!(target instanceof Element) || !target.closest("img")) {
                setSelectedImage(null);
              }
            }}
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
        <input
          ref={imageInputRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          className="hidden"
          onChange={(event) => {
            const picked = event.target.files?.[0];
            if (picked) {
              void uploadLocalImage(picked);
            }
            event.target.value = "";
          }}
        />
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
