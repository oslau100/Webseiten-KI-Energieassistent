import { describe, expect, it } from "vitest";
import { germanBankDate, inspectClosingIban, lookUpGermanBank, suggestClosingBankFields } from "./closingIban";
import type { ClosingField, ClosingManifest } from "./closingJourney";

const today = "2026-12-08";
function sample(country: string, bban: string) {
  const numeric = (bban + country + "00").replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  const digits = String(98n - BigInt(numeric) % 97n).padStart(2, "0");
  return country + digits + bban;
}
const de = sample("DE", "10000000" + "0000098765");
const foreign = sample("NL", "TEST" + "0000000000");
const field = (key: string, overrides: Partial<ClosingField> = {}): ClosingField => ({
  key, kind: "DATA", required: false, oneOf: null, readOnly: false, inputType: "text", options: null, ...overrides,
});
const manifest = (fields: ClosingField[], paymentMethod: ClosingManifest["paymentMethod"] = "SEPA"): ClosingManifest => ({
  schemaVersion: 1, effectMode: "TEST_ONLY", fingerprint: "a".repeat(64),
  recommendationVersionId: "11111111-2222-4333-8444-555555555555",
  fields, scenario: "supplier_switch", paymentMethod, confirmations: [], signerRoles: ["customer"],
});
const iban = field("payment.iban", { inputType: "iban" });
const bankCode = field("payment.bank_code");
const accountNumber = field("payment.account_number");
const bankName = field("payment.bank_name");
const bic = field("payment.bic");

describe("local IBAN assistance", () => {
  it("normalizes separators and checks DE length, character classes and MOD97", () => {
    expect(inspectClosingIban(de.toLowerCase().replace(/(.{4})/g, "$1 - "))).toEqual({ normalized: de, status: "valid" });
    expect(inspectClosingIban(de.slice(0, -1)).status).toBe("incomplete");
    expect(inspectClosingIban(de + "0").status).toBe("invalid");
    expect(inspectClosingIban(de.slice(0, -1) + "6").status).toBe("invalid");
    expect(inspectClosingIban(sample("DE", "A00000000000000000")).status).toBe("invalid");
  });

  it("checks a known foreign format and marks an unverified country without a country ban", () => {
    expect(inspectClosingIban(foreign).status).toBe("valid");
    expect(inspectClosingIban(sample("NL", "12340000000000")).status).toBe("invalid");
    expect(inspectClosingIban(sample("ZZ", "Z0000000000000000000")).status).toBe("unverified");
    expect(suggestClosingBankFields(manifest([iban, { ...bankCode, readOnly: true }]), { "payment.iban": foreign }, today))
      .toMatchObject({ values: {}, summary: {}, noFallback: true });
    expect(suggestClosingBankFields(manifest([iban, bankCode, bic]), { "payment.iban": foreign }, today))
      .toMatchObject({ values: {}, summary: {}, review: false, manual: new Set(["payment.bank_code", "payment.bic"]) });
  });

  it("retains leading zeros and only uses a current leading-directory entry", () => {
    expect(lookUpGermanBank("10000000", today)?.[0]).toBeTruthy();
    expect(lookUpGermanBank("00000000", today)).toBeUndefined();
    expect(lookUpGermanBank("10000000", "2027-03-08")).toBeUndefined();
    const known = suggestClosingBankFields(manifest([iban, bankCode, accountNumber, bankName, bic]), { "payment.iban": de }, today);
    expect(known.values).toMatchObject({
      "payment.bank_code": "10000000", "payment.account_number": "0000098765",
      "payment.bank_name": expect.any(String), "payment.bic": expect.any(String),
    });
    const expired = suggestClosingBankFields(manifest([iban, bankName, accountNumber]), { "payment.iban": de }, "2027-03-08");
    expect(expired).toMatchObject({ values: {}, summary: {}, manual: new Set(["payment.bank_name", "payment.account_number"]), review: false });
    expect(suggestClosingBankFields(manifest([iban, bic]), { "payment.iban": sample("DE", "000000000000098765") }, today))
      .toMatchObject({ values: {}, summary: {}, manual: new Set(["payment.bic"]), review: false });
  });

  it("uses the Berlin calendar day at the directory expiry boundary", () => {
    const before = germanBankDate(new Date("2027-03-07T22:59:59Z"));
    const expired = germanBankDate(new Date("2027-03-07T23:00:00Z"));
    expect(lookUpGermanBank("10000000", before)).toBeDefined();
    expect(lookUpGermanBank("10000000", expired)).toBeUndefined();
  });

  it("never adds absent, readonly or option-incompatible fields or guesses between two IBANs", () => {
    expect(suggestClosingBankFields(manifest([
      iban, { ...bankName, readOnly: true }, { ...bankCode, options: ["99999999"] },
    ]), { "payment.iban": de }, today).values).toEqual({});
    expect(suggestClosingBankFields(manifest([
      iban, field("account_holder.iban", { inputType: "iban", readOnly: true }), accountNumber,
    ]), { "payment.iban": de }, today)).toMatchObject({ values: {}, summary: {}, review: false, manual: new Set(["payment.account_number"]) });
    expect(suggestClosingBankFields(manifest([iban, accountNumber], "TRANSFER"), { "payment.iban": de }, today).values)
      .toEqual({});
  });

  it("uses a prefilled IBAN, keeps oneOf manual and never offers to overwrite read-only conflicts", () => {
    const m = manifest([{ ...iban, value: de }, { ...bankCode, readOnly: true, value: "22222222" },
      { ...bankName, oneOf: "bank" }, { ...bic, oneOf: "bank" }, accountNumber]);
    expect(suggestClosingBankFields(m, {}, today)).toMatchObject({
      values: {}, summary: {}, corrections: {}, review: true, manual: new Set(["payment.bank_code", "payment.bank_name", "payment.bic"]),
    });
  });

  it("changes provisional values with the IBAN and preserves manual and confirmed values", () => {
    const m = manifest([iban, { ...bankCode, value: "11111111" }, accountNumber, bankName]);
    const draft = { "payment.iban": de, "payment.bank_name": "Manueller Testwert" };
    expect(suggestClosingBankFields(m, draft, today)).toMatchObject({
      values: {}, summary: {}, manual: new Set(["payment.bank_code", "payment.bank_name"]), review: true,
    });
    expect(suggestClosingBankFields(m, { ...draft, "payment.iban": de.slice(0, 8) }, today).values).toEqual({});
    expect(suggestClosingBankFields(m, {
      "payment.iban": sample("DE", "100000000000000042"), "payment.bank_code": "10000000",
    }, today).values).toMatchObject({ "payment.account_number": "0000000042" });
    expect(draft).toEqual({ "payment.iban": de, "payment.bank_name": "Manueller Testwert" });
  });
});
