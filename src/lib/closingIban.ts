import { bundesbankBanks, bundesbankSource } from "@/data/bundesbankDec2026";
import type { ClosingManifest, ClosingScalar } from "./closingJourney";

const formats: Readonly<Record<string, { length: number; bban: RegExp }>> = {
  DE: { length: 22, bban: /^\d{18}$/ },
  AT: { length: 20, bban: /^\d{16}$/ },
  BE: { length: 16, bban: /^\d{12}$/ },
  FR: { length: 27, bban: /^\d{10}[A-Z0-9]{11}\d{2}$/ },
  NL: { length: 18, bban: /^[A-Z]{4}\d{10}$/ },
};
const ibanKeys = new Set(["payment.iban", "account_holder.iban"]);
export const closingBankKeys = ["payment.bank_name", "payment.bic", "payment.bank_code", "payment.account_number"] as const;
const owns = (r: object, key: string) => Object.prototype.hasOwnProperty.call(r, key);
const hasValue = (value: ClosingScalar | undefined) => value != null && (typeof value !== "string" || value.trim() !== "");

export type IbanStatus = "empty" | "incomplete" | "invalid" | "unverified" | "valid";

export function inspectClosingIban(input: string): { normalized: string; status: IbanStatus } {
  const compact = input.replace(/[\s-]/g, "");
  const normalized = compact.toUpperCase();
  const result = (status: IbanStatus) => ({ normalized, status });
  if (!compact) return result("empty");
  if (!/^[A-Za-z0-9]+$/.test(compact) || !/^[A-Z]{1,2}$/.test(normalized.slice(0, 2)) ||
      !/^\d{0,2}$/.test(normalized.slice(2, 4))) return result("invalid");
  const country = normalized.slice(0, 2);
  const format = formats[country];
  if (compact.length < (format?.length ?? 15)) return result("incomplete");
  if (compact.length > (format?.length ?? 34) || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(normalized) ||
      format && !format.bban.test(normalized.slice(4))) return result("invalid");
  let remainder = 0;
  // Same streaming MOD97 as the pinned affiliate-payout-core implementation.
  for (const char of normalized.slice(4) + normalized.slice(0, 4)) {
    const digits = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  const check = Number(normalized.slice(2, 4));
  if (remainder !== 1 || check < 2 || check > 98) return result("invalid");
  return result(format ? "valid" : "unverified");
}

const germanDateFormatter = new Intl.DateTimeFormat("en", {
  timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
});

export function germanBankDate(now: Date): string {
  const parts = Object.fromEntries(germanDateFormatter.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

type Directory = Readonly<Record<string, readonly [string, string]>>;
export function lookUpGermanBank(
  blz: string, today: string, directory: Directory = bundesbankBanks,
): readonly [string, string] | undefined {
  if (!/^\d{8}$/.test(blz) || today < bundesbankSource.start || today > bundesbankSource.end) return undefined;
  return directory[blz];
}


/** View and save suggestions are derived together. Only explicit edits or readback are authoritative. */
export function suggestClosingBankFields(
  manifest: ClosingManifest | undefined,
  edits: Readonly<Record<string, ClosingScalar>>,
  today: string,
) {
  const values: Record<string, string> = {};
  const summary: Record<string, string> = {};
  const corrections: Record<string, string> = {};
  const current = (f: ClosingManifest["fields"][number]) => owns(edits, f.key) ? edits[f.key] : f.value;
  const bankFields = manifest?.paymentMethod === "SEPA"
    ? manifest.fields.filter(f => closingBankKeys.some(key => key === f.key)) : [];
  const authorized = manifest?.fields.filter(f => ibanKeys.has(f.key)) ?? [];
  const iban = authorized.length === 1 ? current(authorized[0]) : undefined;
  const { status, normalized } = inspectClosingIban(typeof iban === "string" ? iban : "");
  const blz = normalized.slice(4, 12);
  const bank = authorized[0]?.oneOf === null && status === "valid" && normalized.startsWith("DE") ? lookUpGermanBank(blz, today) : undefined;
  const projected: Record<string, string> = bank ? {
    "payment.bank_name": bank[0],
    "payment.bic": bank[1],
    "payment.bank_code": blz,
    "payment.account_number": normalized.slice(12),
  } : {};
  const manual = new Set<string>();
  let review = false;
  for (const f of bankFields) {
    const next = projected[f.key];
    const value = current(f);
    const writable = !f.readOnly && f.inputType === "text" && f.oneOf === null &&
      (!f.options || f.options.includes(next));
    if (next && f.oneOf === null && (value === next || writable && !hasValue(value) && !owns(edits, f.key))) {
      summary[f.key] = next;
      if (value !== next) values[f.key] = next;
      continue;
    }
    const conflict = next !== undefined && hasValue(value) && value !== next;
    if (conflict) {
      review = true;
      if (writable) corrections[f.key] = next;
    }
    if (f.oneOf !== null || f.readOnly || hasValue(value) || owns(edits, f.key) ||
      authorized.length !== 1 || status === "valid" || status === "unverified") manual.add(f.key);
  }
  const needsFallback = !bank && (authorized.length !== 1 || status === "valid" || status === "unverified");
  const noFallback = needsFallback && !bankFields.some(f => !f.readOnly);
  if (review) {
    for (const f of bankFields) if (hasValue(current(f))) manual.add(f.key);
    return { values: {}, summary: {}, review, manual, corrections, noFallback };
  }
  return { values, summary, review, manual, corrections, noFallback };
}
