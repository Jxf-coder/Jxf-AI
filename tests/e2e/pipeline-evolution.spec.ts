import { expect, test } from "@playwright/test";

import { login } from "./support/auth";

test.describe("产线：双 Tab 与关键表单", () => {
  test("可在流程应用与定时任务之间切换，并打开新建表单", async ({ page }) => {
    await login(page);
    await page.goto("/pipelines");

    await expect(page.getByRole("heading", { level: 1, name: "自动化产线" })).toBeVisible();

    const pipelineTab = page.getByRole("button", { name: "流程应用", exact: true });
    const automationTab = page.getByRole("button", { name: /^定时任务/ });
    await expect(pipelineTab).toBeVisible();
    await expect(automationTab).toBeVisible();

    // 切到定时任务页签：说明文案与列表区出现
    await automationTab.click();
    await expect(
      page.getByText("到点把一段提示词交给指定 AI 员工执行一轮", { exact: false }),
    ).toBeVisible();

    const createTask = page.getByRole("button", { name: "新建任务", exact: true });
    if (await createTask.isVisible()) {
      await createTask.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("heading", { name: "新建定时任务" })).toBeVisible();
      await expect(dialog.getByText("执行间隔（分钟）")).toBeVisible();
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await expect(page.getByRole("heading", { name: "新建定时任务" })).toHaveCount(0);
    }

    // 切回流程应用页签：卡片区出现，展开新建产线表单
    await pipelineTab.click();
    await expect(page.getByRole("heading", { name: "产线", exact: true })).toBeVisible();

    const createPipeline = page.getByRole("button", { name: "新建产线", exact: true });
    if (await createPipeline.isVisible()) {
      await createPipeline.click();
      await expect(page.getByText("运行参数 Schema（JSON，可选）")).toBeVisible();
      await expect(page.getByText("人工卡点：派发前需审批")).toBeVisible();
      await expect(page.getByLabel("失败策略").first()).toBeVisible();
      await page.getByRole("button", { name: "收起", exact: true }).click();
      await expect(page.getByText("运行参数 Schema（JSON，可选）")).toHaveCount(0);
    }
  });
});

test.describe("产线：卡片与详情页", () => {
  test("从卡片进入产线详情，步骤与按产线运行记录分区可见", async ({ page }) => {
    await login(page);
    await page.goto("/pipelines");

    await expect(page.getByRole("heading", { name: "全部运行", exact: true })).toBeVisible();

    const openLink = page.getByRole("link", { name: "打开", exact: true }).first();
    if (!(await openLink.isVisible())) {
      test.skip(true, "当前环境没有产线");
    }
    await openLink.click();

    await expect(page).toHaveURL(/\/pipelines\/[0-9a-f-]{36}/);
    await expect(page.getByRole("heading", { name: "步骤", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "触发与收口", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "这条产线的运行记录", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /← 自动化产线/ })).toBeVisible();
  });
});

test.describe("产线：运行记录详情", () => {
  test("打开运行详情弹窗并关闭（无运行记录时跳过）", async ({ page }) => {
    await login(page);
    await page.goto("/pipelines");

    await expect(page.getByRole("heading", { name: "全部运行", exact: true })).toBeVisible();

    const detailButton = page.getByRole("button", { name: "详情", exact: true }).first();
    if (!(await detailButton.isVisible())) {
      test.skip(true, "当前环境没有产线运行记录");
    }
    await detailButton.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: /运行详情/ })).toBeVisible();
    await expect(dialog.getByText("运行参数：")).toBeVisible();
    // 遮罩同样带 aria-label="关闭"，用可见文字过滤真正的关闭按钮
    await dialog
      .getByRole("button", { name: "关闭", exact: true })
      .filter({ hasText: "关闭" })
      .click();
    await expect(page.getByRole("heading", { name: /运行详情/ })).toHaveCount(0);
  });
});

test.describe("审批中心：产线卡点", () => {
  test("展示产线卡点分区，驳回弹窗可取消（无待审批时跳过）", async ({ page }) => {
    await login(page);
    await page.goto("/me/approvals");

    await expect(page.getByRole("heading", { level: 1, name: "审批中心" })).toBeVisible();

    const gateHeading = page.getByRole("heading", { name: /产线卡点待审批/ });
    if (!(await gateHeading.isVisible())) {
      test.skip(true, "当前没有待审批的产线卡点");
    }

    const gateSection = gateHeading.locator("xpath=ancestor::section[1]");
    await gateSection.getByRole("button", { name: "驳回", exact: true }).first().click();
    const dialog = page.getByRole("dialog", { name: "驳回该产线卡点" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("驳回说明")).toBeVisible();
    // 遮罩同样带 aria-label="取消"，用可见文字过滤真正的取消按钮
    await dialog
      .getByRole("button", { name: "取消", exact: true })
      .filter({ hasText: "取消" })
      .click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("AI 员工：资产与汇报面板", () => {
  test("员工详情可切换资产与汇报页签（无员工详情时跳过）", async ({ page }) => {
    await login(page);
    await page.goto("/ai-employees");

    await expect(page.getByRole("heading", { level: 1, name: "AI 员工" })).toBeVisible();

    const panelTitle = page.getByText("员工资产与汇报", { exact: true });
    if (!(await panelTitle.isVisible())) {
      test.skip(true, "当前没有可展示的 AI 员工详情");
    }

    await page.getByRole("button", { name: /^汇报（/ }).click();
    await expect(page.getByText("起始日期", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "生成草稿", exact: true })).toBeVisible();

    await page.getByRole("button", { name: /^资产（/ }).click();
    await expect(page.getByRole("button", { name: "新增资产", exact: true })).toBeVisible();
  });
});
