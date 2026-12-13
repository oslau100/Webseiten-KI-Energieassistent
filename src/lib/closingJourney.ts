import { createCustomerJourneyClient, JourneyError, prepareClosingSigning } from "./customerJourney";

export type ClosingScalar = string | number | boolean | null;
type InputType = "text" | "select" | "checkbox" | "date" | "email" | "tel" | "iban";
export type ClosingField = {
  key: string;
  kind: "DATA";
  required: boolean;
  oneOf: string | null;
  readOnly: boolean;
  inputType: InputType;
  options: readonly ClosingScalar[] | null;
  value?: ClosingScalar;
};
type Confirmation = { key: string; text: string; textHash: string };
export type ClosingManifest = {
  schemaVersion: 1;
  effectMode: "LIVE" | "TEST_ONLY";
  fingerprint: string;
  recommendationVersionId: string;
  scenario: "supplier_switch" | "move_in";
  paymentMethod: "SEPA" | "TRANSFER";
  fields: readonly ClosingField[];
  confirmations: readonly Confirmation[];
  signerRoles: readonly ("customer" | "account_holder" | "advisor")[];
};
type Edits = {
  fields: Readonly<Record<string, ClosingScalar>>;
  confirmations: Readonly<Record<string, boolean>>;
};

/** Mirrored v1 field identifiers and control types, not provider rules or validation. */
const controls: Record<InputType, readonly string[]> = {
  checkbox: ["payment.self_payment", "billing.is_different", "billing.is_company", "supply.scenario_new_move", "supply.scenario_switch", "supply.asap"],
  date: ["customer.birth_date", "supply.move_in_date", "supply.desired_start_date", "previous_supplier.termination_date"],
  select: ["customer.salutation", "customer.title", "payment.holder_salutation", "billing.salutation", "supply.country", "payment.holder_country", "billing.country"],
  tel: ["contact.landline_number", "contact.other_number", "contact.mobile_number", "contact.landline_prefix", "contact.other_prefix", "contact.mobile_prefix"],
  email: ["contact.email"],
  iban: ["payment.iban", "account_holder.iban"],
  text: [
    "customer.first_name", "customer.last_name", "payment.holder_first_name", "payment.holder_last_name",
    "billing.first_name", "billing.last_name", "supply.postal_code", "payment.holder_postal_code", "billing.postal_code",
    "supply.city", "supply.street", "payment.holder_city", "payment.holder_street", "billing.city", "billing.street",
    "supply.house_number", "payment.holder_house_number", "billing.house_number",
    "meter.number", "order.meter_number", "previous_supplier.customer_number", "billing.company", "previous_supplier.name",
    "order.previous_provider", "payment.bank_name", "payment.bic", "payment.bank_code", "payment.account_number", "meter.malo_id", "order.malo",
  ],
};
const inputTypes = new Map(Object.entries(controls).flatMap(([type, keys]) => keys.map(key => [key, type] as const)));
const record = (v: unknown): v is Record<string, unknown> => !!v && Object.getPrototypeOf(v) === Object.prototype;
const exact = (r: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(r).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(r, key));
const id = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const scalar = (v: unknown): v is ClosingScalar =>
  v === null || typeof v === "boolean" || typeof v === "number" && Number.isFinite(v) ||
  typeof v === "string" && v.length <= 2048;
const unique = (values: readonly unknown[]) => new Set(values).size === values.length;
const fieldKeys = ["key", "kind", "required", "oneOf", "readOnly", "inputType", "options"];

function supportedValue(field: { key: string; inputType: string; options: readonly ClosingScalar[] | null }, value: unknown): value is ClosingScalar {
  if (!scalar(value)) return false;
  if (value === null) return true;
  if (field.key === "previous_supplier.customer_number" && typeof value !== "string") return false;
  if (field.inputType === "checkbox" && typeof value !== "boolean") return false;
  if (field.inputType === "date") {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T12:00:00Z`);
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) return false;
  }
  if (field.options) return field.options.includes(value);
  return field.inputType === "checkbox" || typeof value === "string";
}

function field(v: unknown): v is ClosingField {
  if (!record(v) || !exact(v, "value" in v ? [...fieldKeys, "value"] : fieldKeys) ||
      !id(v.key) || v.kind !== "DATA" || typeof v.required !== "boolean" ||
      !(v.oneOf === null || id(v.oneOf)) || typeof v.readOnly !== "boolean" ||
      typeof v.inputType !== "string" || inputTypes.get(v.key) !== v.inputType) return false;
  if (v.options !== null && (!Array.isArray(v.options) || !v.options.length || v.options.length > 128 ||
      !v.options.every(scalar) || !unique(v.options))) return false;
  if (v.inputType === "select" && !v.readOnly && v.options === null) return false;
  const descriptor = { key: v.key, inputType: v.inputType, options: v.options as ClosingField["options"] };
  if (descriptor.options?.some(option => !supportedValue(descriptor, option))) return false;
  return !("value" in v) || supportedValue(descriptor, v.value) ||
    v.readOnly && v.inputType === "select" && v.options === null && scalar(v.value);
}

function confirmation(v: unknown): v is Confirmation {
  return record(v) && exact(v, ["key", "text", "textHash"]) && id(v.key) && !v.key.startsWith("advisor.") &&
    typeof v.text === "string" && !!v.text.trim() && v.text.length <= 20000 && hash(v.textHash);
}

export function parseClosingManifest(v: unknown): ClosingManifest | null {
  if (!record(v) || !exact(v, ["schemaVersion", "effectMode", "fingerprint", "recommendationVersionId", "scenario", "paymentMethod", "fields", "confirmations", "signerRoles"]) ||
      v.schemaVersion !== 1 || (v.effectMode !== "LIVE" && v.effectMode !== "TEST_ONLY") ||
      !hash(v.fingerprint) || !uuid(v.recommendationVersionId) ||
      (v.scenario !== "supplier_switch" && v.scenario !== "move_in") || (v.paymentMethod !== "SEPA" && v.paymentMethod !== "TRANSFER") ||
      !Array.isArray(v.fields) || v.fields.length > 128 || !v.fields.every(field) || !unique(v.fields.map(f => f.key)) ||
      !Array.isArray(v.confirmations) || v.confirmations.length > 128 || !v.confirmations.every(confirmation) || !unique(v.confirmations.map(c => c.key)) ||
      !Array.isArray(v.signerRoles) || !v.signerRoles.length || !unique(v.signerRoles) ||
      !v.signerRoles.every(role => role === "customer" || role === "account_holder" || role === "advisor")) return null;
  const { fields, confirmations } = v;
  if (fields.some(f => f.oneOf !== null && fields.filter(other => other.oneOf === f.oneOf).length < 2)) return null;
  if (confirmations.some(c => fields.some(f => f.key === c.key))) return null;
  return structuredClone(v) as ClosingManifest;
}

function comparable(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    record(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}

function normalizedField(key: string, value: ClosingScalar): ClosingScalar {
  if (typeof value !== "string") return value;
  const text = value.trim().normalize("NFC");
  if (!text) return null;
  return key === "payment.iban" || key === "account_holder.iban" ? text.replace(/[\s-]/g, "").toUpperCase() : text;
}

function completeFields(manifest: ClosingManifest): boolean {
  const filled = (f: ClosingField) => f.value !== undefined && normalizedField(f.key, f.value) !== null;
  return manifest.fields.every(f => !f.required || (f.oneOf === null
    ? filled(f)
    : manifest.fields.some(other => other.oneOf === f.oneOf && filled(other))));
}

function verifyEdits(manifest: ClosingManifest, edits: Edits): Edits {
  if (!record(edits.fields) || !record(edits.confirmations)) throw new JourneyError("INVALID_CLOSING_EDITS");
  for (const [key, value] of Object.entries(edits.fields)) {
    const f = manifest.fields.find(item => item.key === key);
    if (!f || f.readOnly || !supportedValue(f, value)) throw new JourneyError("INVALID_CLOSING_FIELD");
  }
  for (const [key, value] of Object.entries(edits.confirmations)) {
    if (typeof value !== "boolean" || !manifest.confirmations.some(c => c.key === key)) {
      throw new JourneyError("INVALID_CLOSING_CONFIRMATION");
    }
  }
  return structuredClone(edits);
}

/** One mounted, host-selected Closing context. All authority remains with the same-origin server. */
export function createClosingJourney(recommendationVersionId: string, transport?: typeof fetch) {
  const client = createCustomerJourneyClient(transport);
  let current: ClosingManifest | undefined;
  let verified: ClosingManifest | undefined;
  const decisions = new Map<string, { definition: Confirmation; accepted: boolean }>();
  const unconfirmed = new Map<string, ClosingScalar>();
  let pending: { base: ClosingManifest; edits: Edits; response?: ClosingManifest } | undefined;
  let opening: ReturnType<typeof prepareClosingSigning> | undefined;
  let busy = false;
  let handedOff = false;

  async function exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (busy) throw new JourneyError("CLOSING_BUSY");
    busy = true;
    try { return await run(); }
    finally { busy = false; }
  }

  async function readManifest(response: Response): Promise<ClosingManifest> {
    if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
      throw new JourneyError("INVALID_CLOSING_MANIFEST");
    }
    const raw: unknown = await response.json().catch(() => null);
    const manifest = parseClosingManifest(raw);
    if (!manifest || manifest.recommendationVersionId !== recommendationVersionId) {
      throw new JourneyError("INVALID_CLOSING_MANIFEST");
    }
    return manifest;
  }

  async function readCurrent(signal: AbortSignal) {
    if (!uuid(recommendationVersionId)) throw new JourneyError("INVALID_CLOSING_CONTEXT");
    return readManifest(await client.read("closing/manifest", {}, signal));
  }

  function clearVerified() {
    current = undefined;
    verified = undefined;
    decisions.clear();
    unconfirmed.clear();
  }

  function load(signal: AbortSignal) {
    return exclusive(async () => {
      if (pending || opening || handedOff) throw new JourneyError("CLOSING_IN_PROGRESS");
      clearVerified();
      current = await readCurrent(signal);
      return structuredClone(current);
    });
  }

  function sameScope(a: ClosingManifest, b: ClosingManifest): boolean {
    return a.recommendationVersionId === b.recommendationVersionId && a.scenario === b.scenario &&
      a.paymentMethod === b.paymentMethod && a.effectMode === b.effectMode;
  }

  function retryable(error: unknown): boolean {
    return !(error instanceof JourneyError) || error.status >= 500 || error.code === "UNSAFE_RESPONSE";
  }

  async function finishSave(signal: AbortSignal) {
    const attempt = pending;
    if (!attempt) throw new JourneyError("NO_PENDING_CLOSING_SAVE");
    try {
      if (!attempt.response) {
        const { base, edits } = attempt;
        attempt.response = await readManifest(await client.command("closing/answers", {
          manifestFingerprint: base.fingerprint, fields: edits.fields, confirmations: edits.confirmations,
        }, "closing:answers", signal));
        if (!sameScope(base, attempt.response) || Object.entries(edits.fields).some(([key, value]) => {
          const saved = attempt.response!.fields.find(f => f.key === key);
          return saved !== undefined && (saved.value ?? null) !== normalizedField(key, value);
        }) || Object.keys(edits.confirmations).some(key => {
          const before = base.confirmations.find(c => c.key === key);
          const after = attempt.response!.confirmations.find(c => c.key === key);
          return !before || !after || comparable(before) !== comparable(after);
        })) throw new JourneyError("UNCONFIRMED_CLOSING_SAVE");
      }
      // The command response is already a fresh, post-commit server readback.
      const readback = attempt.response;

      // An authoritative manifest can hide a submitted field after a condition
      // changes. Its value has no readback proof until the field is visible again.
      for (const [key, value] of Object.entries(attempt.edits.fields)) {
        if (readback.fields.some(f => f.key === key)) unconfirmed.delete(key);
        else unconfirmed.set(key, value);
      }
      for (const [key, value] of unconfirmed) {
        const observed = readback.fields.find(f => f.key === key);
        if (observed && (observed.value ?? null) === normalizedField(key, value)) unconfirmed.delete(key);
      }

      for (const [key, choice] of decisions) {
        if (!readback.confirmations.some(c => comparable(c) === comparable(choice.definition))) decisions.delete(key);
      }
      for (const [key, accepted] of Object.entries(attempt.edits.confirmations)) {
        const definition = readback.confirmations.find(c => c.key === key)!;
        decisions.set(key, { definition, accepted });
      }
      verified = current = readback;
      pending = undefined;
      return structuredClone(readback);
    } catch (error) {
      if (!retryable(error)) {
        pending = undefined;
        clearVerified();
      }
      throw error;
    }
  }

  function save(edits: Edits, signal: AbortSignal) {
    return exclusive(async () => {
      if (!current || pending || opening || handedOff) throw new JourneyError("CLOSING_IN_PROGRESS");
      const body = verifyEdits(current, edits);
      verified = undefined;
      pending = { base: current, edits: body };
      return finishSave(signal);
    });
  }

  function retrySave(signal: AbortSignal) {
    return exclusive(() => finishSave(signal));
  }

  function discardHiddenEdits() {
    if (!verified || busy || pending || opening || handedOff) throw new JourneyError("CLOSING_IN_PROGRESS");
    for (const key of unconfirmed.keys()) {
      if (!verified.fields.some(f => f.key === key && !f.readOnly)) unconfirmed.delete(key);
    }
  }

  const readyToOpen = () => !!verified && !pending && !handedOff && unconfirmed.size === 0 && completeFields(verified) &&
    verified.confirmations.every(c => decisions.has(c.key));

  function open(signal: AbortSignal) {
    return exclusive(async () => {
      if (!readyToOpen()) throw new JourneyError("CLOSING_NOT_READY");
      try {
        if (!opening) {
          const readback = await readCurrent(signal);
          if (comparable(readback) !== comparable(verified)) throw new JourneyError("STALE");
          const receipt = await client.command("closing/continue", {
            manifestFingerprint: readback.fingerprint, fields: {}, confirmations: {},
          }, `closing:continue:${readback.recommendationVersionId}:${readback.fingerprint}`, signal);
          const confirmed = await receipt.json();
          if (confirmed?.status !== "ACCEPTED" || confirmed.recommendationVersionId !== readback.recommendationVersionId ||
              confirmed.effectMode !== readback.effectMode) throw new JourneyError("INVALID_CLOSING_ACK");
          opening = prepareClosingSigning({
            recommendationVersionId: readback.recommendationVersionId, manifestFingerprint: readback.fingerprint,
          }, client);
        }
        const signed = await opening.open(signal);
        handedOff = true;
        clearVerified();
        return signed.sessionId;
      } catch (error) {
        if (!retryable(error) || error instanceof SyntaxError) {
          opening = undefined;
          clearVerified();
        }
        throw error;
      }
    });
  }

  return { load, save, retrySave, open, readyToOpen, discardHiddenEdits,
    unconfirmedFields: (): Readonly<Record<string, ClosingScalar>> => Object.fromEntries(unconfirmed),
    hasManifest: () => !!current,
    hasPendingSave: () => !!pending, hasPendingOpen: () => !!opening && !handedOff };
}
