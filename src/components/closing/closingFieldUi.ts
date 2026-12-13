import type { ClosingField, ClosingScalar } from "@/lib/closingJourney";

export const meterKeys = new Set(["meter.number", "order.meter_number"]);
export const isFilled = (value: ClosingScalar | undefined) =>
  value != null && (typeof value !== "string" || value.trim() !== "");

export function fieldValue(field: ClosingField, edits: Readonly<Record<string, ClosingScalar>>) {
  return Object.prototype.hasOwnProperty.call(edits, field.key) ? edits[field.key] : field.value;
}

function dialText(value: string) {
  return value.trim().replace(/[\s()-]/g, "");
}

export function germanNumber(value: string): string | null {
  const clean = dialText(value);
  // A foreign international prefix must never become part of a German number.
  if (!/^(?:\+49|0049)?\d+$/.test(clean)) return null;
  if (clean.startsWith("00") && !clean.startsWith("0049")) return null;
  const national = clean.replace(/^(?:\+49|0049)/, "").replace(/^0/, "");
  return /^\d{6,}$/.test(national) ? national : null;
}

function isGerman(value: ClosingScalar | undefined) {
  return typeof value === "string" && /^(?:\+49|0049|49)$/.test(dialText(value));
}

function matchingPrefix(field: ClosingField, siblings: readonly ClosingField[]) {
  if (!/^contact\.(?:landline|mobile|other)_number$/.test(field.key) || field.oneOf !== null) return;
  return siblings.find(f => f.key === field.key.replace(/_number$/, "_prefix") && f.oneOf === null && f.inputType === "tel");
}

export function pairedGermanPrefix(field: ClosingField, siblings: readonly ClosingField[], edits: Readonly<Record<string, ClosingScalar>>) {
  const prefix = matchingPrefix(field, siblings);
  if (!prefix || prefix.options || field.options || field.inputType !== "tel" || !isGerman(prefix.value) || !isGerman(fieldValue(prefix, edits))) return;
  if (typeof field.value === "string") {
    const original = dialText(field.value);
    if (/^(?:\+|00)/.test(original) && !/^(?:\+49|0049)/.test(original)) return;
  }
  return prefix;
}

export function hasGermanPrefix(field: ClosingField, siblings: readonly ClosingField[], edits: Readonly<Record<string, ClosingScalar>>) {
  const prefix = matchingPrefix(field, siblings);
  return !!prefix && isGerman(fieldValue(prefix, edits));
}

export function invalidFormat(field: ClosingField, value: ClosingScalar | undefined, siblings: readonly ClosingField[],
  edits: Readonly<Record<string, ClosingScalar>>) {
  if (field.readOnly || typeof value !== "string" || !value.trim() || field.options) return false;
  if (field.inputType === "email") return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
  if (!/^contact\.(?:landline|mobile|other)_number$/.test(field.key)) return false;
  const prefix = siblings.find(f => f.key === field.key.replace(/_number$/, "_prefix"));
  const qualify = prefix ? hasGermanPrefix(field, siblings, edits) : /^(?:\+49|0049)/.test(dialText(value));
  return qualify && !germanNumber(value);
}
