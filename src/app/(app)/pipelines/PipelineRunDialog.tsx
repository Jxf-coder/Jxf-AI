"use client";

import { useMemo, useState } from "react";

import { Field } from "@/components/knowledge/Field";
import { input, meta } from "@/components/knowledge/tokens";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { PipelineView } from "@/lib/pipelines";
import type { JsonSchema } from "@/lib/skills/schema";

type FieldKind = "text" | "textarea" | "number" | "boolean" | "enum" | "json";

interface FieldSpec {
  name: string;
  label: string;
  hint?: string;
  required: boolean;
  kind: FieldKind;
  enumValues?: unknown[];
  initial: string | boolean;
}

function labelOf(schema: JsonSchema, fallback: string): string {
  return typeof schema.title === "string" && schema.title.trim() ? schema.title : fallback;
}

function toField(name: string, schema: JsonSchema, required: boolean): FieldSpec {
  const enumValues = Array.isArray(schema.enum) ? schema.enum : undefined;
  let kind: FieldKind;
  if (enumValues) {
    kind = "enum";
  } else if (schema.type === "boolean") {
    kind = "boolean";
  } else if (schema.type === "number" || schema.type === "integer") {
    kind = "number";
  } else if (schema.type === "array" || schema.type === "object") {
    kind = "json";
  } else if (typeof schema.maxLength === "number" && schema.maxLength > 200) {
    kind = "textarea";
  } else {
    kind = "text";
  }

  let initial: string | boolean = "";
  if (kind === "boolean") {
    initial = schema.default === true;
  } else if (kind === "enum" && enumValues) {
    const index = enumValues.findIndex((value) => String(value) === String(schema.default));
    initial = String(index >= 0 ? index : 0);
  } else if (kind === "json" && schema.default !== undefined) {
    initial = JSON.stringify(schema.default, null, 2);
  } else if (schema.default !== undefined) {
    initial = String(schema.default);
  }

  return {
    name,
    label: labelOf(schema, name),
    hint: typeof schema.description === "string" ? schema.description : undefined,
    required,
    kind,
    enumValues,
    initial,
  };
}

export function countPipelineParams(pipeline: PipelineView): number {
  const properties = pipeline.params?.properties;
  return properties ? Object.keys(properties).length : 0;
}

function buildFields(pipeline: PipelineView): FieldSpec[] {
  const schema = pipeline.params;
  if (!schema?.properties) {
    return [];
  }
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(schema.properties).map(([name, property]) =>
    toField(name, property, required.has(name)),
  );
}

function coerceField(field: FieldSpec, raw: string | boolean): { value?: unknown; error?: string } {
  if (field.kind === "boolean") {
    return { value: raw === true };
  }
  const text = String(raw);
  if (!text.trim()) {
    return field.required ? { error: `${field.label} 不能为空` } : {};
  }
  if (field.kind === "number") {
    const value = Number(text);
    return Number.isFinite(value) ? { value } : { error: `${field.label} 必须是数字` };
  }
  if (field.kind === "enum") {
    const index = Number(text);
    const value = field.enumValues?.[index];
    return value === undefined ? { error: `${field.label} 取值不合法` } : { value };
  }
  if (field.kind === "json") {
    try {
      return { value: JSON.parse(text) };
    } catch {
      return { error: `${field.label} 不是合法 JSON` };
    }
  }
  return { value: text };
}

interface PipelineRunDialogProps {
  open: boolean;
  pipeline: PipelineView | null;
  preview: boolean;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (params: Record<string, unknown>) => void;
}

/** 填参运行：按 pipeline.params 生成表单，提交前本地校验必填与类型 */
export function PipelineRunDialog({
  open,
  pipeline,
  preview,
  pending,
  onCancel,
  onConfirm,
}: PipelineRunDialogProps) {
  const fields = useMemo(() => (pipeline ? buildFields(pipeline) : []), [pipeline]);
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(fields.map((field) => [field.name, field.initial])),
  );
  const [error, setError] = useState<string | null>(null);

  function setValue(name: string, value: string | boolean) {
    setValues((prev) => ({ ...prev, [name]: value }));
  }

  function submit() {
    const params: Record<string, unknown> = {};
    for (const field of fields) {
      const result = coerceField(field, values[field.name] ?? field.initial);
      if (result.error) {
        setError(result.error);
        return;
      }
      if (result.value !== undefined) {
        params[field.name] = result.value;
      }
    }
    setError(null);
    onConfirm(params);
  }

  return (
    <Modal
      open={open}
      title={preview ? "试跑草稿产线" : "填参运行"}
      description={pipeline?.name}
      onClose={onCancel}
      pending={pending}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={onCancel}>
            取消
          </Button>
          <Button disabled={pending} onClick={submit}>
            {pending ? "提交中…" : preview ? "试跑" : "运行"}
          </Button>
        </>
      }
    >
      {preview ? (
        <Alert variant="inline" tone="info">
          草稿试跑会派出第一步并生成工作项，但不计入正式历史；发布后才能定时 / Webhook / 事件触发。
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="inline" tone="error">
          {error}
        </Alert>
      ) : null}
      <div className="grid gap-3.5">
        {fields.map((field) => {
          const value = values[field.name] ?? field.initial;
          if (field.kind === "boolean") {
            return (
              <div key={field.name} className="flex items-center justify-between gap-3">
                <span className="text-[13px] text-zinc-700">{field.label}</span>
                <Switch
                  checked={value === true}
                  label={field.label}
                  onChange={(next) => setValue(field.name, next)}
                />
              </div>
            );
          }
          if (field.kind === "enum") {
            return (
              <Field key={field.name} label={`${field.label}${field.required ? " *" : ""}`}>
                <Select
                  className="w-full"
                  value={String(value)}
                  aria-label={field.label}
                  onValueChange={(next) => setValue(field.name, next)}
                  options={(field.enumValues ?? []).map((item, index) => ({
                    value: String(index),
                    label: typeof item === "string" ? item : JSON.stringify(item),
                  }))}
                />
              </Field>
            );
          }
          return (
            <Field key={field.name} label={`${field.label}${field.required ? " *" : ""}`}>
              {field.kind === "text" ? (
                <input
                  className={input}
                  value={String(value)}
                  onChange={(event) => setValue(field.name, event.target.value)}
                  placeholder={field.hint}
                />
              ) : (
                <textarea
                  className={`${input} min-h-[100px]`}
                  value={String(value)}
                  onChange={(event) => setValue(field.name, event.target.value)}
                  placeholder={field.hint ?? (field.kind === "json" ? "JSON" : undefined)}
                />
              )}
            </Field>
          );
        })}
        <p className={meta}>参数会替换步骤说明里的 {"{{param.键名}}"}；未提供的可选参数显示为「未提供」。</p>
      </div>
    </Modal>
  );
}
