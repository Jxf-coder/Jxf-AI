"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { toast } from "@/components/ui/toast";
import { Select } from "@/components/ui/select";
import {
  btnBlue,
  btnGhost,
  card,
  cardDesc,
  cardHead,
  cardTitle,
  fieldLabel,
  input,
  meta,
} from "@/components/knowledge/tokens";

import {
  deletePaymentAccount,
  deleteTermTemplate,
  savePaymentAccount,
  saveTermTemplate,
} from "./actions";

export interface PaymentAccountView {
  id: string;
  method: string;
  currency: string;
  beneficiary: string;
  bankName: string;
  bankAddress: string;
  accountNumber: string;
  swiftCode: string;
  paypalEmail: string;
  wuReceiverName: string;
  wuReceiverCountry: string;
  wuReceiverPhone: string;
  isDefault: boolean;
}

export interface TermTemplateView {
  id: string;
  name: string;
  sections: Record<string, string>;
  isDefault: boolean;
  legalApproved: boolean;
}

/** 英文条款的固定段落，与合同编辑器、PDF 渲染保持同一顺序 */
const TERM_SECTIONS: Array<{ key: string; label: string }> = [
  { key: "payment", label: "1. Payment" },
  { key: "deliveryTime", label: "2. Delivery Time" },
  { key: "packing", label: "3. Packing" },
  { key: "transshipment", label: "4. Transshipment" },
  { key: "partialShipment", label: "5. Partial Shipment" },
  { key: "portAndTradeTerms", label: "6. Port of Loading and Trade Terms" },
  { key: "qualityInspectionClaims", label: "7. Quality Inspection and Claims" },
  { key: "paymentDefault", label: "8. Payment Default and Late Payment" },
  { key: "retentionOfTitle", label: "9. Retention of Title and Transfer of Risk" },
  {
    key: "buyerIntellectualProperty",
    label: "10. Buyer-Supplied Designs, Specifications and Intellectual Property Rights",
  },
  { key: "orderCancellation", label: "11. Order Cancellation and Modification" },
  {
    key: "delayedShipment",
    label: "12. Delayed Shipment, Collection or Taking Delivery",
  },
  { key: "governingLawDispute", label: "13. Governing Law and Dispute Resolution" },
  { key: "forceMajeure", label: "14. Force Majeure" },
  { key: "amendmentsLanguage", label: "15. Contract Amendments and Language" },
];

const EMPTY_ACCOUNT: PaymentAccountView = {
  id: "",
  method: "",
  currency: "",
  beneficiary: "",
  bankName: "",
  bankAddress: "",
  accountNumber: "",
  swiftCode: "",
  paypalEmail: "",
  wuReceiverName: "",
  wuReceiverCountry: "",
  wuReceiverPhone: "",
  isDefault: false,
};

const EMPTY_TEMPLATE: TermTemplateView = {
  id: "",
  name: "",
  sections: {},
  isDefault: false,
  legalApproved: false,
};

export function ContractTradeSettings({
  accounts,
  templates,
  paymentMethods,
  currencies,
}: {
  accounts: PaymentAccountView[];
  templates: TermTemplateView[];
  paymentMethods: Array<{ value: string; label: string }>;
  currencies: Array<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [accountRows, setAccountRows] = useState<PaymentAccountView[]>(accounts);
  const [templateRows, setTemplateRows] = useState<TermTemplateView[]>(templates);
  const [busyKey, setBusyKey] = useState("");

  function updateAccount(index: number, patch: Partial<PaymentAccountView>) {
    setAccountRows((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }

  function updateTemplate(index: number, patch: Partial<TermTemplateView>) {
    setTemplateRows((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }

  function saveAccount(row: PaymentAccountView, index: number) {
    if (!row.method) {
      toast("请选择付款方式", "error");
      return;
    }
    setBusyKey(`account-${index}`);
    startTransition(async () => {
      const result = await savePaymentAccount(row);
      setBusyKey("");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function removeAccount(row: PaymentAccountView) {
    if (!row.id) {
      setAccountRows((current) => current.filter((item) => item !== row));
      return;
    }
    setBusyKey(`account-${row.id}`);
    startTransition(async () => {
      const result = await deletePaymentAccount({ id: row.id });
      setBusyKey("");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setAccountRows((current) => current.filter((item) => item.id !== row.id));
        router.refresh();
      }
    });
  }

  function saveTemplate(row: TermTemplateView, index: number) {
    setBusyKey(`template-${index}`);
    startTransition(async () => {
      const result = await saveTermTemplate(row);
      setBusyKey("");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        router.refresh();
      }
    });
  }

  function removeTemplate(row: TermTemplateView) {
    if (!row.id) {
      setTemplateRows((current) => current.filter((item) => item !== row));
      return;
    }
    setBusyKey(`template-${row.id}`);
    startTransition(async () => {
      const result = await deleteTermTemplate({ id: row.id });
      setBusyKey("");
      toast(result.message, result.ok ? "success" : "error");
      if (result.ok) {
        setTemplateRows((current) => current.filter((item) => item.id !== row.id));
        router.refresh();
      }
    });
  }

  return (
    <>
      <section className={card}>
        <div className={cardHead}>
          <div>
            <h3 className={cardTitle}>收款账户</h3>
            <p className={cardDesc}>
              合同上的固定收款信息只读引用这里，保存时固化快照；修改配置不影响已保存合同。
            </p>
          </div>
          <button
            type="button"
            className={btnGhost}
            onClick={() => setAccountRows((current) => [...current, { ...EMPTY_ACCOUNT }])}
          >
            新增账户
          </button>
        </div>
        {accountRows.length === 0 ? (
          <p className={meta}>还没有收款账户。先新增一个账户，合同才能自动带出银行信息。</p>
        ) : (
          <div className="space-y-3">
            {accountRows.map((row, index) => (
              <article key={row.id || `new-account-${index}`} className="rounded-xl border border-black/[0.06] p-3">
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                  <label>
                    <span className={fieldLabel}>付款方式 *</span>
                    <Select
                      field
                      className="w-full"
                      value={row.method}
                      onValueChange={(value) => updateAccount(index, { method: value })}
                      options={[
                        { value: "", label: "请选择" },
                        ...(row.method && !paymentMethods.some((item) => item.value === row.method)
                          ? [{ value: row.method, label: `${row.method}（历史值）` }]
                          : []),
                        ...paymentMethods,
                      ]}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>币种</span>
                    <Select
                      field
                      className="w-full"
                      value={row.currency}
                      onValueChange={(value) => updateAccount(index, { currency: value })}
                      options={[
                        { value: "", label: "不限" },
                        ...(row.currency && !currencies.some((item) => item.value === row.currency)
                          ? [{ value: row.currency, label: row.currency }]
                          : []),
                        ...currencies,
                      ]}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>收款人 Beneficiary</span>
                    <input
                      className={input}
                      maxLength={200}
                      value={row.beneficiary}
                      onChange={(event) => updateAccount(index, { beneficiary: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>开户行 Bank Name</span>
                    <input
                      className={input}
                      maxLength={200}
                      value={row.bankName}
                      onChange={(event) => updateAccount(index, { bankName: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>银行地址</span>
                    <input
                      className={input}
                      maxLength={400}
                      value={row.bankAddress}
                      onChange={(event) => updateAccount(index, { bankAddress: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>账号</span>
                    <input
                      className={input}
                      maxLength={120}
                      value={row.accountNumber}
                      onChange={(event) => updateAccount(index, { accountNumber: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>SWIFT</span>
                    <input
                      className={input}
                      maxLength={40}
                      value={row.swiftCode}
                      onChange={(event) => updateAccount(index, { swiftCode: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>PayPal 账号</span>
                    <input
                      className={input}
                      maxLength={200}
                      value={row.paypalEmail}
                      onChange={(event) => updateAccount(index, { paypalEmail: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>西联收款人</span>
                    <input
                      className={input}
                      maxLength={200}
                      value={row.wuReceiverName}
                      onChange={(event) => updateAccount(index, { wuReceiverName: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>西联收款国家</span>
                    <input
                      className={input}
                      maxLength={120}
                      value={row.wuReceiverCountry}
                      onChange={(event) => updateAccount(index, { wuReceiverCountry: event.target.value })}
                    />
                  </label>
                  <label>
                    <span className={fieldLabel}>西联收款电话</span>
                    <input
                      className={input}
                      maxLength={60}
                      value={row.wuReceiverPhone}
                      onChange={(event) => updateAccount(index, { wuReceiverPhone: event.target.value })}
                    />
                  </label>
                  <label className="flex items-end gap-2 pb-2">
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                      checked={row.isDefault}
                      onChange={(event) => updateAccount(index, { isDefault: event.target.checked })}
                    />
                    <span className="text-[12px] text-zinc-600">设为该付款方式默认</span>
                  </label>
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    className={btnBlue}
                    disabled={pending && busyKey === `account-${index}`}
                    onClick={() => saveAccount(row, index)}
                  >
                    {pending && busyKey === `account-${index}` ? "保存中…" : "保存"}
                  </button>
                  <button
                    type="button"
                    className="rounded-xl px-3 py-1.5 text-[12px] font-medium text-rose-600 transition-colors hover:bg-rose-50"
                    disabled={pending && busyKey === `account-${row.id || index}`}
                    onClick={() => removeAccount(row)}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className={card}>
        <div className={cardHead}>
          <div>
            <h3 className={cardTitle}>英文合同条款模板</h3>
            <p className={cardDesc}>
              合同选择模板后会把条款快照到合同正文；法务审核通过后才能勾选「已审核」。
            </p>
          </div>
          <button
            type="button"
            className={btnGhost}
            onClick={() => setTemplateRows((current) => [...current, { ...EMPTY_TEMPLATE }])}
          >
            新增模板
          </button>
        </div>
        {templateRows.length === 0 ? (
          <p className={meta}>还没有条款模板。可新增模板，或在合同中手动填写条款。</p>
        ) : (
          <div className="space-y-3">
            {templateRows.map((row, index) => (
              <article key={row.id || `new-template-${index}`} className="rounded-xl border border-black/[0.06] p-3">
                <div className="grid gap-3 md:grid-cols-3">
                  <label className="md:col-span-2">
                    <span className={fieldLabel}>模板名称 *</span>
                    <input
                      className={input}
                      maxLength={120}
                      value={row.name}
                      onChange={(event) => updateTemplate(index, { name: event.target.value })}
                    />
                  </label>
                  <div className="flex items-end gap-4 pb-2">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                        checked={row.isDefault}
                        onChange={(event) => updateTemplate(index, { isDefault: event.target.checked })}
                      />
                      <span className="text-[12px] text-zinc-600">默认模板</span>
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 rounded border-zinc-300 accent-apple-blue"
                        checked={row.legalApproved}
                        onChange={(event) => updateTemplate(index, { legalApproved: event.target.checked })}
                      />
                      <span className="text-[12px] text-zinc-600">法务已审核</span>
                    </label>
                  </div>
                </div>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  {TERM_SECTIONS.map((section) => (
                    <label key={section.key}>
                      <span className={fieldLabel}>{section.label}</span>
                      <textarea
                        className={`${input} min-h-[68px] resize-y`}
                        maxLength={4000}
                        value={row.sections[section.key] ?? ""}
                        onChange={(event) =>
                          updateTemplate(index, {
                            sections: { ...row.sections, [section.key]: event.target.value },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    className={btnBlue}
                    disabled={pending && busyKey === `template-${index}`}
                    onClick={() => saveTemplate(row, index)}
                  >
                    {pending && busyKey === `template-${index}` ? "保存中…" : "保存"}
                  </button>
                  <button
                    type="button"
                    className="rounded-xl px-3 py-1.5 text-[12px] font-medium text-rose-600 transition-colors hover:bg-rose-50"
                    onClick={() => removeTemplate(row)}
                  >
                    删除
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
