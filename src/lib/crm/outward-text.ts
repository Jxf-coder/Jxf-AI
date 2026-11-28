/**
 * 对外英文报价单的文本口径校验。
 *
 * 信纸预览、PDF / Excel 与打印页只会输出「对外字段」，这些字段必须是英文。
 * 这里集中定义中文检测与字段清单，前端在点击「提交审批」前先拦截；
 * 后端在提交审批接口里用同一函数对库内最新数据再校验一次。
 *
 * 纯函数模块：不依赖服务端 API，客户端与服务端均可导入。
 */

/** 覆盖扩展 A 区与基本汉字区，足以识别报价单里的中文内容 */
const CHINESE_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;

export function containsChinese(value: string): boolean {
  return CHINESE_PATTERN.test(value);
}

/** 明细行里会出现在对外英文报价单上的字段 */
export interface OutwardTextItem {
  lineNo: number;
  nameEn: string;
  nameCn: string;
  specCn: string;
  material: string;
  cartonSpec: string;
  leadTime: string;
  remark: string;
}

/** 表头里会出现在对外英文报价单上的字段 */
export interface OutwardTextHeader {
  priceTermNote: string;
  paymentTerm: string;
  portLoading: string;
  portDestination: string;
  remark: string;
}

/** 客户信息里会出现在对外英文报价单上的字段 */
export interface OutwardTextCustomer {
  address: string;
  country: string;
}

/** 一条中文拦截项：key 用于前端定位输入框，label 用于 Toast 说明 */
export interface OutwardChineseIssue {
  key: string;
  label: string;
}

/**
 * 收集含中文的对外字段（用于非阻塞 Toast 提示）。
 * key 约定：
 * - header:<字段> / customer:<字段>
 * - item:<行号 1 起>:<字段>
 */
export function collectOutwardChineseIssues(
  header: OutwardTextHeader,
  items: OutwardTextItem[],
  customer: OutwardTextCustomer,
): OutwardChineseIssue[] {
  const issues: OutwardChineseIssue[] = [];
  const check = (key: string, label: string, value: string) => {
    if (value && containsChinese(value)) {
      issues.push({ key, label });
    }
  };

  check("header:priceTermNote", "价格条款说明", header.priceTermNote);
  check("header:paymentTerm", "付款方式", header.paymentTerm);
  check("header:portLoading", "起运港", header.portLoading);
  check("header:portDestination", "目的港", header.portDestination);
  check("header:remark", "报价备注", header.remark);
  check("customer:address", "客户地址", customer.address);
  check("customer:country", "客户国家 / 地区", customer.country);

  for (const item of items) {
    const line = `第 ${item.lineNo} 行`;
    const prefix = `item:${item.lineNo}`;
    if (item.nameEn.trim()) {
      check(`${prefix}:nameEn`, `${line}英文品名`, item.nameEn);
    } else if (containsChinese(item.nameCn)) {
      issues.push({ key: `${prefix}:nameEn`, label: `${line}品名（请补充英文品名）` });
    }
    check(`${prefix}:specCn`, `${line}规格描述`, item.specCn);
    check(`${prefix}:material`, `${line}材质`, item.material);
    check(`${prefix}:cartonSpec`, `${line}包装`, item.cartonSpec);
    check(`${prefix}:leadTime`, `${line}交货期`, item.leadTime);
    check(`${prefix}:remark`, `${line}备注`, item.remark);
  }

  return issues;
}

/** 统一的拦截提示文案 */
export function outwardChineseMessage(issues: OutwardChineseIssue[]): string {
  return `以下对外英文内容包含中文，请修改为英文后再提交审批：${issues
    .map((issue) => issue.label)
    .join("、")}`;
}
