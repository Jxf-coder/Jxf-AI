/**
 * 技能契约使用的 JSON Schema 子集（自研，不引第三方校验库）。
 *
 * 支持：type / properties / required / additionalProperties / items / minItems /
 * maxItems / enum / const / minLength / maxLength / pattern / minimum / maximum /
 * multipleOf，以及用于表单生成的 title / description / default。
 *
 * 明确拒绝：$ref、oneOf、anyOf、allOf、$defs、definitions、format 等未实现关键字；
 * 非法或未支持的关键字会作为 Schema 问题返回，不做静默忽略。
 */

export type JsonSchemaType = "object" | "array" | "string" | "number" | "integer" | "boolean";

export interface JsonSchema {
  type?: JsonSchemaType;
  title?: string;
  description?: string;
  default?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  multipleOf?: number;
  [key: string]: unknown;
}

export interface ValidationIssue {
  /** 例如 input.company.name / output.items[0].id */
  path: string;
  message: string;
}

export const SCHEMA_LIMITS = {
  maxDepth: 6,
  maxProperties: 50,
  maxRequired: 50,
  maxEnum: 100,
  maxPatternLength: 200,
} as const;

/** 正则校验前截断的输入长度，避免超长字符串把 pattern 变成性能负担 */
const MAX_REGEX_INPUT = 10_000;

const SCHEMA_KEYWORDS = new Set([
  "type",
  "title",
  "description",
  "default",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "minItems",
  "maxItems",
  "enum",
  "const",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "multipleOf",
]);

const TYPE_KEYWORDS: { type: JsonSchemaType; keywords: string[] }[] = [
  { type: "object", keywords: ["properties", "required", "additionalProperties"] },
  { type: "array", keywords: ["items", "minItems", "maxItems"] },
  { type: "string", keywords: ["minLength", "maxLength", "pattern"] },
  { type: "number", keywords: ["minimum", "maximum", "multipleOf"] },
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 保守判断正则是否安全：拒绝回溯引用、环视与明显嵌套量词 */
function isSafePattern(pattern: string): boolean {
  if (pattern.length > SCHEMA_LIMITS.maxPatternLength) {
    return false;
  }
  if (/\(\?<|\(\?=|\(\?!|\\[1-9]/.test(pattern)) {
    return false;
  }
  if (/\([^()]*[*+?][^()]*\)\s*[*+?{]/.test(pattern)) {
    return false;
  }
  try {
    new RegExp(pattern);
  } catch {
    return false;
  }
  return true;
}

function schemaPath(base: string, suffix: string): string {
  return base ? `${base}.${suffix}` : suffix;
}

/** 校验 Schema 本身；返回空数组表示可以用作契约 */
export function validateSchema(
  schema: unknown,
  path = "schema",
  depth = 0,
): ValidationIssue[] {
  if (schema === null || schema === undefined) {
    return [];
  }
  if (!isPlainObject(schema)) {
    return [{ path, message: "Schema 必须是对象" }];
  }
  if (depth > SCHEMA_LIMITS.maxDepth) {
    return [{ path, message: `Schema 嵌套超过 ${SCHEMA_LIMITS.maxDepth} 层` }];
  }

  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(schema)) {
    if (!SCHEMA_KEYWORDS.has(key)) {
      issues.push({ path, message: `不支持的 Schema 关键字：${key}` });
    }
  }

  const type = schema.type;
  if (
    type !== undefined &&
    !["object", "array", "string", "number", "integer", "boolean"].includes(String(type))
  ) {
    issues.push({ path: schemaPath(path, "type"), message: "type 不在支持范围内" });
  }

  for (const group of TYPE_KEYWORDS) {
    const used = group.keywords.filter((keyword) => schema[keyword] !== undefined);
    if (used.length === 0) {
      continue;
    }
    const compatible = type === group.type || (group.type === "number" && type === "integer");
    if (!compatible) {
      issues.push({
        path,
        message: `${used.join(" / ")} 只能用于 type=${group.type} 的 Schema`,
      });
    }
  }

  if (schema.title !== undefined && typeof schema.title !== "string") {
    issues.push({ path: schemaPath(path, "title"), message: "title 必须是字符串" });
  }
  if (schema.description !== undefined && typeof schema.description !== "string") {
    issues.push({ path: schemaPath(path, "description"), message: "description 必须是字符串" });
  }

  if (schema.properties !== undefined) {
    if (!isPlainObject(schema.properties)) {
      issues.push({ path: schemaPath(path, "properties"), message: "properties 必须是对象" });
    } else {
      const keys = Object.keys(schema.properties);
      if (keys.length > SCHEMA_LIMITS.maxProperties) {
        issues.push({
          path: schemaPath(path, "properties"),
          message: `属性数超过 ${SCHEMA_LIMITS.maxProperties}`,
        });
      }
      for (const key of keys) {
        if (!key.trim()) {
          issues.push({ path: schemaPath(path, "properties"), message: "属性名不能为空" });
          continue;
        }
        issues.push(
          ...validateSchema(
            schema.properties[key],
            `${schemaPath(path, "properties")}.${key}`,
            depth + 1,
          ),
        );
      }
    }
  }

  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      issues.push({ path: schemaPath(path, "required"), message: "required 必须是数组" });
    } else {
      if (schema.required.length > SCHEMA_LIMITS.maxRequired) {
        issues.push({
          path: schemaPath(path, "required"),
          message: `required 超过 ${SCHEMA_LIMITS.maxRequired} 项`,
        });
      }
      const seen = new Set<string>();
      for (const item of schema.required) {
        if (typeof item !== "string" || !item.trim()) {
          issues.push({ path: schemaPath(path, "required"), message: "required 项必须是非空字符串" });
          continue;
        }
        if (seen.has(item)) {
          issues.push({ path: schemaPath(path, "required"), message: `required 重复：${item}` });
        }
        seen.add(item);
      }
    }
  }

  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") {
    issues.push({
      path: schemaPath(path, "additionalProperties"),
      message: "additionalProperties 只支持布尔值",
    });
  }

  if (schema.items !== undefined) {
    issues.push(...validateSchema(schema.items, schemaPath(path, "items"), depth + 1));
  }

  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      issues.push({ path: schemaPath(path, "enum"), message: "enum 必须是非空数组" });
    } else {
      if (schema.enum.length > SCHEMA_LIMITS.maxEnum) {
        issues.push({
          path: schemaPath(path, "enum"),
          message: `enum 超过 ${SCHEMA_LIMITS.maxEnum} 项`,
        });
      }
      const values = new Set(schema.enum.map((item) => JSON.stringify(item)));
      if (values.size !== schema.enum.length) {
        issues.push({ path: schemaPath(path, "enum"), message: "enum 存在重复值" });
      }
    }
  }

  for (const key of ["minItems", "maxItems", "minLength", "maxLength"]) {
    if (schema[key] !== undefined && !isNonNegativeInteger(schema[key])) {
      issues.push({ path: schemaPath(path, key), message: `${key} 必须是非负整数` });
    }
  }
  for (const [minKey, maxKey] of [
    ["minItems", "maxItems"],
    ["minLength", "maxLength"],
  ] as const) {
    const min = schema[minKey];
    const max = schema[maxKey];
    if (isNonNegativeInteger(min) && isNonNegativeInteger(max) && min > max) {
      issues.push({ path, message: `${minKey} 不能大于 ${maxKey}` });
    }
  }

  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string") {
      issues.push({ path: schemaPath(path, "pattern"), message: "pattern 必须是字符串" });
    } else if (!isSafePattern(schema.pattern)) {
      issues.push({
        path: schemaPath(path, "pattern"),
        message: "pattern 为空、过长、语法非法或包含不安全结构",
      });
    }
  }

  for (const key of ["minimum", "maximum"]) {
    if (schema[key] !== undefined && !isFiniteNumber(schema[key])) {
      issues.push({ path: schemaPath(path, key), message: `${key} 必须是有限数字` });
    }
  }
  if (isFiniteNumber(schema.minimum) && isFiniteNumber(schema.maximum)) {
    if (schema.minimum > schema.maximum) {
      issues.push({ path, message: "minimum 不能大于 maximum" });
    }
  }
  if (schema.multipleOf !== undefined) {
    if (!isFiniteNumber(schema.multipleOf) || schema.multipleOf <= 0) {
      issues.push({ path: schemaPath(path, "multipleOf"), message: "multipleOf 必须是正数" });
    }
  }

  return issues;
}

function joinPath(base: string, key: string): string {
  return base ? `${base}.${key}` : key;
}

function joinIndex(base: string, index: number): string {
  return `${base}[${index}]`;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 按 Schema 校验一个值；Schema 自身不合法时直接返回 Schema 问题 */
export function validateValue(
  schema: JsonSchema | null | undefined,
  value: unknown,
  path = "value",
): ValidationIssue[] {
  if (!schema) {
    return [];
  }
  const schemaIssues = validateSchema(schema);
  if (schemaIssues.length > 0) {
    const prefix = path ? `${path}.` : "";
    return schemaIssues.map((issue) => ({
      path: issue.path === "schema" ? path || "value" : issue.path.replace(/^schema\.?/, prefix),
      message: issue.message,
    }));
  }

  if (schema.const !== undefined && !sameJson(schema.const, value)) {
    return [{ path, message: `必须等于 ${JSON.stringify(schema.const)}` }];
  }
  if (schema.enum !== undefined) {
    const matched = schema.enum.some((item) => sameJson(item, value));
    if (!matched) {
      return [{ path, message: `必须是枚举值之一：${schema.enum.map((item) => JSON.stringify(item)).join(" / ")}` }];
    }
  }

  const type = schema.type;
  if (!type) {
    return [];
  }

  switch (type) {
    case "object": {
      if (!isPlainObject(value)) {
        return [{ path, message: "必须是对象" }];
      }
      const issues: ValidationIssue[] = [];
      for (const key of schema.required ?? []) {
        if (!(key in value)) {
          issues.push({ path: joinPath(path, key), message: "缺少必填字段" });
        }
      }
      const properties = schema.properties ?? {};
      for (const [key, child] of Object.entries(properties)) {
        if (key in value) {
          issues.push(...validateValue(child, value[key], joinPath(path, key)));
        }
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!(key in properties)) {
            issues.push({ path: joinPath(path, key), message: "不允许的额外字段" });
          }
        }
      }
      return issues;
    }
    case "array": {
      if (!Array.isArray(value)) {
        return [{ path, message: "必须是数组" }];
      }
      const issues: ValidationIssue[] = [];
      if (typeof schema.minItems === "number" && value.length < schema.minItems) {
        issues.push({ path, message: `至少需要 ${schema.minItems} 项` });
      }
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
        issues.push({ path, message: `最多允许 ${schema.maxItems} 项` });
      }
      if (schema.items) {
        value.forEach((item, index) => {
          issues.push(...validateValue(schema.items, item, joinIndex(path, index)));
        });
      }
      return issues;
    }
    case "string": {
      if (typeof value !== "string") {
        return [{ path, message: "必须是字符串" }];
      }
      const issues: ValidationIssue[] = [];
      if (typeof schema.minLength === "number" && value.length < schema.minLength) {
        issues.push({ path, message: `长度不能少于 ${schema.minLength}` });
      }
      if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
        issues.push({ path, message: `长度不能超过 ${schema.maxLength}` });
      }
      if (typeof schema.pattern === "string") {
        const target = value.length > MAX_REGEX_INPUT ? value.slice(0, MAX_REGEX_INPUT) : value;
        if (!new RegExp(schema.pattern).test(target)) {
          issues.push({ path, message: "格式不符合要求" });
        }
      }
      return issues;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return [{ path, message: "必须是数字" }];
      }
      if (type === "integer" && !Number.isInteger(value)) {
        return [{ path, message: "必须是整数" }];
      }
      const issues: ValidationIssue[] = [];
      if (typeof schema.minimum === "number" && value < schema.minimum) {
        issues.push({ path, message: `不能小于 ${schema.minimum}` });
      }
      if (typeof schema.maximum === "number" && value > schema.maximum) {
        issues.push({ path, message: `不能大于 ${schema.maximum}` });
      }
      if (typeof schema.multipleOf === "number") {
        const quotient = value / schema.multipleOf;
        if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
          issues.push({ path, message: `必须是 ${schema.multipleOf} 的倍数` });
        }
      }
      return issues;
    }
    case "boolean":
      return typeof value === "boolean" ? [] : [{ path, message: "必须是布尔值" }];
    default:
      return [{ path, message: "不支持的 Schema 类型" }];
  }
}
