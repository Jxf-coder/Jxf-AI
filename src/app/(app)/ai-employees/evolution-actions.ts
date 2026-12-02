"use server";

import { revalidatePath } from "next/cache";

import { requireSession } from "@/lib/auth/session";
import { resolveUserContext } from "@/lib/db/user-context";
import {
  archiveEmployeeAsset,
  createEmployeeAsset,
  promoteEmployeeAsset,
  updateEmployeeAsset,
  type EmployeeAssetInput,
} from "@/lib/employee-assets";
import {
  generateEmployeeReport,
  submitEmployeeReport,
  type GenerateEmployeeReportInput,
} from "@/lib/employee-reports";
import { toPermissionMessage } from "@/lib/permissions/guard";
import { PipelineInputError } from "@/lib/pipelines";

export interface EvolutionActionResult {
  ok: boolean;
  message: string;
}

async function contextOf() {
  const session = await requireSession();
  return resolveUserContext(session.userId);
}

function revalidateAiEmployees() {
  revalidatePath("/ai-employees");
}

function failure(error: unknown): EvolutionActionResult {
  if (error instanceof PipelineInputError) {
    return { ok: false, message: error.message };
  }
  return { ok: false, message: toPermissionMessage(error) };
}

export async function createEmployeeAssetAction(
  input: EmployeeAssetInput,
): Promise<EvolutionActionResult> {
  try {
    await createEmployeeAsset(await contextOf(), input);
    revalidateAiEmployees();
    return { ok: true, message: "资产已保存为草稿；转正后才视为生效" };
  } catch (error) {
    return failure(error);
  }
}

export async function updateEmployeeAssetAction(
  assetId: string,
  input: { title: string; body: string; evidence?: unknown[] },
): Promise<EvolutionActionResult> {
  try {
    await updateEmployeeAsset(await contextOf(), assetId, input);
    revalidateAiEmployees();
    return { ok: true, message: "员工资产已更新" };
  } catch (error) {
    return failure(error);
  }
}

export async function archiveEmployeeAssetAction(
  assetId: string,
): Promise<EvolutionActionResult> {
  try {
    await archiveEmployeeAsset(await contextOf(), assetId);
    revalidateAiEmployees();
    return { ok: true, message: "员工资产已归档" };
  } catch (error) {
    return failure(error);
  }
}

/** 转正：仅 L1 或持有 knowledge:confirm 的人可操作，服务端函数内再次校验 */
export async function promoteEmployeeAssetAction(
  assetId: string,
): Promise<EvolutionActionResult> {
  try {
    await promoteEmployeeAsset(await contextOf(), assetId);
    revalidateAiEmployees();
    return { ok: true, message: "员工资产已转正" };
  } catch (error) {
    return failure(error);
  }
}

export async function generateEmployeeReportAction(
  input: GenerateEmployeeReportInput,
): Promise<EvolutionActionResult> {
  try {
    await generateEmployeeReport(await contextOf(), input);
    revalidateAiEmployees();
    return { ok: true, message: "汇报草稿已生成，确认后提交" };
  } catch (error) {
    return failure(error);
  }
}

export async function submitEmployeeReportAction(
  reportId: string,
): Promise<EvolutionActionResult> {
  try {
    await submitEmployeeReport(await contextOf(), reportId);
    revalidateAiEmployees();
    return { ok: true, message: "汇报已提交" };
  } catch (error) {
    return failure(error);
  }
}
