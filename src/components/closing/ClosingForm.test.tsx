import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { closingCopy, closingFieldLabels, closingText } from "./closingCopy";
import { signingTranslations } from "@/lib/signing/i18n";
import type { ClosingMeterEnergy } from "./ClosingMeterHelp";
import { ClosingForm } from "./ClosingForm";
import type { ClosingField, ClosingManifest } from "@/lib/closingJourney";

const locale = vi.hoisted(() => ({ lang: "de" }));
vi.mock("@/lib/i18n", () => ({ useI18n: () => ({ lang: locale.lang, t: (key: string) => key, withLang: (path: string) => path }) }));
afterEach(() => { locale.lang = "de"; });

vi.mock("@/lib/websiteConfig", () => ({ useWebsiteConfig: () => ({ getText: () => "Musterenergie" }) }));

const id = "11111111-2222-4333-8444-555555555555";
const sessionId = "33333333-2222-4333-8444-555555555555";
const snapshotId = "22222222-2222-4333-8444-555555555555";

function fixture(scenario: ClosingManifest["scenario"] = "supplier_switch", dynamicBilling = false, presentation?: Partial<Pick<ClosingManifest, "fields" | "paymentMethod" | "confirmations">>, meterEnergy?: ClosingMeterEnergy) {
  const billingAddress = {
    key: "billing.street", kind: "DATA", inputType: "text", required: true,
    readOnly: false, oneOf: null, options: null, value: "Musterweg",
  } as const;
  let current: ClosingManifest = {
    schemaVersion: 1, effectMode: "TEST_ONLY", fingerprint: "a".repeat(64), recommendationVersionId: id,
    scenario, paymentMethod: "SEPA", signerRoles: ["customer", "account_holder"],
    fields: [
      { key: "supply.postal_code", kind: "DATA", inputType: "text", required: true, readOnly: true, oneOf: null, options: null, value: "00001" },
      ...(scenario === "supplier_switch" ? [{ key: "previous_supplier.customer_number", kind: "DATA", inputType: "text", required: true, readOnly: false,
        oneOf: null, options: null, ...(dynamicBilling ? { value: "0009" } : {}) } as const] : []),
      { key: "customer.salutation", kind: "DATA", inputType: "select", required: false, readOnly: false, oneOf: null, options: [0, "0", false] },
      ...(dynamicBilling ? [
        { key: "billing.is_different", kind: "DATA", inputType: "checkbox", required: false, readOnly: false, oneOf: null, options: null, value: true } as const,
        billingAddress,
      ] : []),
    ], confirmations: [
      { key: "confirmation.quality", text: "Synthetische Beratungserklärung", textHash: "b".repeat(64) },
      { key: "confirmation.sepa", text: "Synthetische SEPA-Erklärung", textHash: "c".repeat(64) },
    ],
    ...presentation,
  };
  const writes: { route: string; body: Record<string, unknown> }[] = [];
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });
  let failAnswer = false;
  let readbackStatus = 0;
  let failOpen = false;
  let changeConfirmation = false;
  let holdAnswer: Promise<void> | undefined;
  const routes: string[] = [];
  const transport: typeof fetch = async (input, init) => {
    const route = String(input);
    const body = JSON.parse(String(init?.body));
    routes.push(route);
    if (route === "/api/order/journey-closing-manifest") {
      const status = readbackStatus;
      readbackStatus = 0;
      return status ? json({}, status) : json(current);
    }
    writes.push({ route, body });
    if (route === "/api/order/journey-closing-answers") {
      await holdAnswer;
      if (failAnswer) return json({}, 409);
      let fields = current.fields.map(field =>
        Object.prototype.hasOwnProperty.call(body.fields, field.key) ? { ...field, value: body.fields[field.key] } : field);
      if (dynamicBilling && body.fields["billing.is_different"] === false) fields = fields.filter(f => f.key !== billingAddress.key);
      if (dynamicBilling && body.fields["billing.is_different"] === true && !fields.some(f => f.key === billingAddress.key)) {
        fields = [...fields, billingAddress];
      }
      current = { ...current, fingerprint: "d".repeat(64), fields };
      if (changeConfirmation) current = { ...current, confirmations: [
        ...current.confirmations,
        { key: "confirmation.added", text: "Neue synthetische Erklärung", textHash: "e".repeat(64) },
      ] };
      return json(current);
    }
    if (route === "/api/order/journey-closing-continue") return json({ status: "ACCEPTED", recommendationVersionId: current.recommendationVersionId, effectMode: "TEST_ONLY" });
    if (route === "/api/order/journey-closing-snapshot") return json({ snapshotId, snapshotFingerprint: "e".repeat(64), effectMode: "TEST_ONLY" });
    if (route === "/api/order/journey-signing-open") {
      if (failOpen) {
        failOpen = false;
        return json({}, 503);
      }
      return json({ sessionId, effectMode: "TEST_ONLY", state: "CREATED", revision: 1 });
    }
    throw new Error("Unexpected route");
  };
  const onSigningSession = vi.fn();
  const { unmount } = render(<MemoryRouter><ClosingForm recommendationVersionId={id} transport={transport} onSigningSession={onSigningSession} meterEnergy={meterEnergy}/></MemoryRouter>);
  return {
    routes, writes, onSigningSession, unmount,
    rejectAnswer: () => { failAnswer = true; },
    failNextReadback: (status: number) => { readbackStatus = status; },
    failNextOpen: () => { failOpen = true; },
    addConfirmation: () => { changeConfirmation = true; },
    suspendAnswer: () => {
      let release!: () => void;
      holdAnswer = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
  };
}

const nextStep = () => fireEvent.click(screen.getByRole("button", { name: "Weiter" }));
const finalButton = () => screen.getByRole("button", { name: "Vertrag prüfen" });
const submitFinal = () => fireEvent.click(finalButton());
const confirmAll = (advance = true) => {
  for (const radio of screen.getAllByRole("radio", { name: "Bestätigen" })) fireEvent.click(radio);
  if (advance) nextStep();
};
const previousStep = () => fireEvent.click(screen.getByRole("button", { name: "Zurück" }));

test("one CTA waits for save and both readbacks before handoff, even on click and Enter", async () => {
  const { routes, writes, onSigningSession, suspendAnswer } = fixture();
  fireEvent.change(await screen.findByRole("combobox", { name: "Anrede" }), { target: { value: "0" } });
  nextStep();
  expect(screen.getByText("00001")).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Postleitzahl der Lieferstelle" })).toBeNull();
  nextStep();
  const number = screen.getByRole("textbox", { name: "Bisherige Kundennummer" });
  expect(number).toHaveAttribute("aria-required", "true");
  fireEvent.change(number, { target: { value: "0009" } });
  nextStep();
  const quality = within(screen.getByRole("group", { name: "Synthetische Beratungserklärung" }));
  const sepa = within(screen.getByRole("group", { name: "Synthetische SEPA-Erklärung" }));
  const declaration = quality.getByText("Synthetische Beratungserklärung");
  expect(declaration.tagName).toBe("LEGEND");
  expect(declaration.parentElement?.matches("fieldset[data-confirmation].closing-choice-options")).toBe(true);
  expect(quality.getByRole("radio", { name: "Bestätigen" }).closest("label")).toHaveClass("v9-survey-card-choice");
  nextStep();
  expect(quality.getByRole("radio", { name: "Bestätigen" })).toHaveFocus();
  expect(quality.getByRole("radio", { name: "Bestätigen" }))
    .toHaveAccessibleDescription("Bitte fülle dieses Feld aus, damit wir weitermachen können.");
  expect(writes).toHaveLength(0);
  for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
  expect(screen.queryByRole("button", { name: "Vertragsdaten speichern" })).toBeNull();
  fireEvent.click(quality.getByRole("radio", { name: "Bestätigen" }));
  fireEvent.click(sepa.getByRole("radio", { name: "Bestätigen" }));
  nextStep();
  const release = suspendAnswer();
  const button = finalButton();
  submitFinal();
  fireEvent.submit(button.closest("form")!);
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({
    fields: { "previous_supplier.customer_number": "0009", "customer.salutation": 0 },
    confirmations: { "confirmation.quality": true, "confirmation.sepa": true },
  });
  expect(onSigningSession).not.toHaveBeenCalled();
  release();
  await waitFor(() => expect(onSigningSession).toHaveBeenCalledExactlyOnceWith(sessionId));
  expect(routes).toEqual([
    "/api/order/journey-closing-manifest", "/api/order/journey-closing-answers", "/api/order/journey-closing-manifest",
    "/api/order/journey-closing-manifest", "/api/order/journey-closing-continue", "/api/order/journey-closing-snapshot", "/api/order/journey-signing-open",
  ]);
  expect(writes.map(item => item.route)).toEqual([
    "/api/order/journey-closing-answers", "/api/order/journey-closing-continue", "/api/order/journey-closing-snapshot", "/api/order/journey-signing-open",
  ]);
});

test("move-in has no fabricated prior number and STALE prompts an explicit reload", async () => {
  const { writes, rejectAnswer, onSigningSession } = fixture("move_in", false, { confirmations: [] });
  await screen.findByRole("heading", { name: "Wer ist der Vertragspartner?" });
  nextStep();
  nextStep();
  expect(screen.getByRole("heading", { name: "Deine Angaben" })).toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Bisherige Kundennummer" })).toBeNull();
  rejectAnswer();
  submitFinal();
  expect(await screen.findByRole("alert")).toHaveTextContent("Vertragsdaten haben sich geändert");
  expect(screen.getByRole("button", { name: "Vertragsdaten neu laden" })).toBeEnabled();
  expect(writes).toHaveLength(1);
  expect(writes[0].body.fields).toEqual({});
  expect(writes[0].body.confirmations).toEqual({});
  expect(onSigningSession).not.toHaveBeenCalled();
});

test("warns about an edited field hidden by the readback and restores the pending edit when shown again", async () => {
  const { writes, onSigningSession } = fixture("supplier_switch", true, { confirmations: [] });
  await screen.findByRole("heading", { name: "Wer ist der Vertragspartner?" });
  nextStep();
  nextStep();
  nextStep();
  const billing = within(screen.getByRole("group", { name: "Abweichende Rechnungsanschrift" }));
  fireEvent.click(billing.getByRole("radio", { name: "Nein" }));
  const address = screen.getByRole("textbox", { name: "Straße der Rechnungsanschrift" });
  fireEvent.change(address, { target: { value: "Neuer Testweg" } });
  nextStep();
  submitFinal();

  await screen.findByText(/Der Server-Readback kann ihre Werte nicht bestätigen/);
  expect(screen.queryByRole("textbox", { name: "Straße der Rechnungsanschrift" })).toBeNull();
  expect(screen.queryByText("Vertragsdaten gespeichert.")).toBeNull();
  expect(onSigningSession).not.toHaveBeenCalled();

  previousStep();
  fireEvent.click(within(screen.getByRole("group", { name: "Abweichende Rechnungsanschrift" })).getByRole("radio", { name: "Ja" }));
  submitFinal();
  await screen.findByText("Prüfe die wieder sichtbaren Eingaben und speichere sie erneut.");
  previousStep();
  expect(screen.getByRole("textbox", { name: "Straße der Rechnungsanschrift" })).toHaveValue("Neuer Testweg");
  expect(writes[1].body.fields).toEqual({ "billing.is_different": true });
  nextStep();
  submitFinal();
  await screen.findByText("Vertragsdaten gespeichert.");
  expect(writes[2].body.fields).toEqual({ "billing.street": "Neuer Testweg" });
});

test("keeps the approved SEPA fields and a mixed oneOf group together across navigation", async () => {
  const descriptor = { kind: "DATA", inputType: "text", required: false, readOnly: false, options: null } as const;
  const { writes } = fixture("supplier_switch", false, {
    paymentMethod: "SEPA", confirmations: [],
    fields: [
      { ...descriptor, key: "customer.first_name", oneOf: null },
      { ...descriptor, key: "contact.other_number", inputType: "tel", oneOf: "mixed", required: true },
      { ...descriptor, key: "payment.holder_first_name", oneOf: "mixed", required: true },
      { ...descriptor, key: "payment.iban", inputType: "iban", oneOf: null },
    ],
  });
  const first = await screen.findByRole("textbox", { name: "Vorname" });
  fireEvent.change(first, { target: { value: "Synthetisch" } });
  expect(screen.queryByRole("textbox", { name: "IBAN des Kontoinhabers" })).toBeNull();

  nextStep();
  expect(screen.getByRole("heading", { name: "Wer ist der Kontoinhaber?" })).toBeInTheDocument();
  const group = within(screen.getByRole("group", { name: "Mindestens eine Angabe in dieser Gruppe ist erforderlich" }));
  expect(group.getByRole("textbox", { name: "Weitere Telefonnummer" })).toBeInTheDocument();
  const holder = group.getByRole("textbox", { name: "Vorname des Kontoinhabers" });
  expect(screen.getAllByRole("textbox", { name: "Vorname des Kontoinhabers" })).toHaveLength(1);
  fireEvent.change(holder, { target: { value: "Testhalter" } });

  previousStep();
  expect(screen.getByRole("textbox", { name: "Vorname" })).toHaveValue("Synthetisch");
  nextStep();
  expect(screen.getByRole("textbox", { name: "Vorname des Kontoinhabers" })).toHaveValue("Testhalter");
  nextStep();
  expect(screen.getByRole("heading", { name: "Wie lautet deine IBAN?" })).toBeInTheDocument();
  nextStep();
  expect(writes).toHaveLength(0);
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
  submitFinal();
  await screen.findByText("Vertragsdaten gespeichert.");
  expect(writes[0].body.fields).toEqual({
    "customer.first_name": "Synthetisch",
    "payment.holder_first_name": "Testhalter",
  });
  expect(writes[0].body.confirmations).toEqual({});
});

test("keeps server-provided non-SEPA data visible without a separate SEPA step", async () => {
  const { writes } = fixture("supplier_switch", false, {
    paymentMethod: "TRANSFER",
    fields: [
      { key: "payment.bank_name", kind: "DATA", inputType: "text", required: false, readOnly: true, options: null, oneOf: null, value: "Testbank" },
    ],
  });
  expect(await screen.findByRole("heading", { name: "Angaben zur Bestellung" })).toBeInTheDocument();
  expect(screen.getByText("Testbank")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Wer ist der Kontoinhaber?" })).toBeNull();
  nextStep();
  expect(writes).toHaveLength(0);
});


const bankField = (key: string, extra: Partial<ClosingField> = {}): ClosingField =>
  ({ kind: "DATA", required: false, readOnly: false, oneOf: null, options: null, inputType: "text", key, ...extra });
const ibanField = bankField("payment.iban", { inputType: "iban" });
const accountField = bankField("payment.account_number", { required: true });
function sample(countryCodes: string, bban: string) {
  const numeric = (bban + countryCodes + "00").replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  return countryCodes + String(98n - BigInt(numeric) % 97n).padStart(2, "0") + bban;
}
const localIban = sample("DE", "100000000000098765");

test("starts with IBAN only and derives the current directory summary without editing or saving", async () => {
  const NativeDate = Date;
  vi.stubGlobal("Date", class extends NativeDate {
    constructor(date?: string) { super(date ?? "2026-12-08T12:00Z"); }
  });
  try {
    const { writes } = fixture("supplier_switch", false, {
      paymentMethod: "SEPA", fields: [ibanField, accountField, bankField("payment.bank_code"), bankField("payment.bank_name")],
    });
    const input = await screen.findByRole("textbox", { name: "IBAN des Kontoinhabers" });
    expect(screen.getAllByRole("textbox")).toEqual([input]);
    fireEvent.change(input, { target: { value: localIban } });
    expect(screen.getByText("0000098765")).toBeInTheDocument();
    expect(screen.getByText("Bank", { selector: "dt" })).toBeInTheDocument();
    expect(screen.queryByText("Bankname")).toBeNull();
    expect(screen.queryByText("Quelle: Deutsche Bundesbank")).toBeNull();
    expect(screen.queryByText("Format und Prüfziffer stimmen.")).toBeNull();
    expect(screen.getAllByRole("textbox")).toEqual([input]);
    fireEvent.change(input, { target: { value: sample("DE", "100000000000000042") } });
    expect(screen.queryByText("0000098765")).toBeNull();
    expect(screen.getByText("0000000042")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: localIban.slice(0, -1) } });
    expect(screen.queryByText("0000000042")).toBeNull();
    fireEvent.change(input, { target: { value: localIban.slice(0, -1) + "0" } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("IBAN-Format, Länge oder Prüfziffer stimmt nicht.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: sample("NL", "TEST0000000000") } });
    const account = screen.getByRole("textbox", { name: "Kontonummer" });
    expect(account).toHaveAttribute("aria-required", "true");
    fireEvent.change(account, { target: { value: "0000123456" } });
    fireEvent.change(input, { target: { value: localIban.slice(0, -1) } });
    expect(screen.getByRole("textbox", { name: "Kontonummer" })).toHaveValue("0000123456");
    expect(writes).toHaveLength(0);
  } finally { vi.unstubAllGlobals(); }
});

test("shows a prefilled IBAN, preserves confirmed data and allows explicit writable correction", async () => {
  const NativeDate = Date;
  vi.stubGlobal("Date", class extends NativeDate {
    constructor(date?: string) { super(date ?? "2026-12-08T12:00Z"); }
  });
  try {
    const { writes, onSigningSession } = fixture("supplier_switch", false, {
      paymentMethod: "SEPA", fields: [
        { ...ibanField, value: localIban }, { ...accountField, value: "0000088888" },
        bankField("payment.bank_code", { readOnly: true, value: "10000000" }),
      ],
    });
    expect(await screen.findByRole("textbox", { name: "IBAN des Kontoinhabers" })).toHaveValue(localIban);
    expect(screen.getByText("10000000")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Kontonummer" })).toHaveValue("0000088888");
    nextStep();
    confirmAll();
    submitFinal();
    expect(await screen.findByRole("alert")).toHaveTextContent("widersprüchlichen Bankdaten");
    expect(writes).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Ändern: IBAN des Kontoinhabers" }));
    fireEvent.click(screen.getByRole("button", { name: "Abweichende Bankdaten aus der IBAN übernehmen" }));
    expect(screen.getByText("0000098765")).toBeInTheDocument();
    expect(writes).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Zur Übersicht" }));
    submitFinal();
    await waitFor(() => expect(onSigningSession).toHaveBeenCalledWith(sessionId));
    expect(writes[0].body.fields).toEqual({ "payment.account_number": "0000098765" });
  } finally { vi.unstubAllGlobals(); }
});

test("does not open when a declaration was declined or a required field is missing", async () => {
  const { writes, onSigningSession } = fixture("supplier_switch", false, {
    paymentMethod: "SEPA", fields: [ibanField, accountField],
  });
  const iban = await screen.findByRole("textbox", { name: "IBAN des Kontoinhabers" });
  nextStep();
  expect(screen.getByText("Bitte fülle dieses Feld aus, damit wir weitermachen können.")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
  fireEvent.change(iban, { target: { value: localIban } });
  nextStep();
  confirmAll(false);
  fireEvent.click(within(screen.getByRole("group", { name: "Synthetische SEPA-Erklärung" })).getByRole("radio", { name: "Ablehnen" }));
  nextStep();
  submitFinal();
  expect(await screen.findByRole("alert")).toHaveTextContent("abgelehnten Erklärung");
  expect(writes).toHaveLength(1);
  expect(writes[0].body.confirmations).toMatchObject({ "confirmation.sepa": false });
  expect(onSigningSession).not.toHaveBeenCalled();
});

test("requires explicit review of a new declaration from readback", async () => {
  const { writes, addConfirmation, onSigningSession } = fixture("move_in", false, { fields: [], paymentMethod: "TRANSFER" });
  await screen.findByRole("heading", { name: "Erklärungen" });
  addConfirmation();
  confirmAll();
  submitFinal();
  expect(await screen.findByRole("alert")).toHaveTextContent("Das Formular hat sich geändert");
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Erklärungen prüfen" }));
  nextStep();
  expect(screen.getByText("Bitte fülle dieses Feld aus, damit wir weitermachen können.")).toBeInTheDocument();
  expect(within(screen.getByRole("group", { name: "Neue synthetische Erklärung" })).getByRole("radio", { name: "Bestätigen" })).not.toBeChecked();
  expect(writes).toHaveLength(1);
  expect(onSigningSession).not.toHaveBeenCalled();
});

test("retries the saved readback and failed open with original command identity", async () => {
  const { writes, failNextReadback, failNextOpen, onSigningSession } = fixture("move_in", false, { fields: [], paymentMethod: "TRANSFER" });
  await screen.findByRole("heading", { name: "Erklärungen" });
  confirmAll();
  failNextReadback(503);
  failNextOpen();
  submitFinal();
  await screen.findByRole("alert");
  expect(writes).toHaveLength(1);
  expect(onSigningSession).not.toHaveBeenCalled();
  submitFinal();
  await waitFor(() => expect(writes).toHaveLength(4));
  await screen.findByRole("alert");
  submitFinal();
  await waitFor(() => expect(onSigningSession).toHaveBeenCalledExactlyOnceWith(sessionId));
  expect(writes.map(item => item.route)).toEqual([
    "/api/order/journey-closing-answers", "/api/order/journey-closing-continue", "/api/order/journey-closing-snapshot", "/api/order/journey-signing-open", "/api/order/journey-signing-open",
  ]);
  expect(writes[4].body).toEqual(writes[3].body);
});

test("does not open after a stale readback or an aborted save", async () => {
  const first = fixture("move_in", false, { fields: [], paymentMethod: "TRANSFER" });
  await screen.findByRole("heading", { name: "Erklärungen" });
  confirmAll();
  first.failNextReadback(409);
  submitFinal();
  expect(await screen.findByRole("alert")).toHaveTextContent("Vertragsdaten haben sich geändert");
  expect(first.writes).toHaveLength(1);
  expect(first.onSigningSession).not.toHaveBeenCalled();
  first.unmount();

  const second = fixture("move_in", false, { fields: [], paymentMethod: "TRANSFER" });
  await screen.findByRole("heading", { name: "Erklärungen" });
  confirmAll();
  const release = second.suspendAnswer();
  submitFinal();
  second.unmount();
  release();
  await waitFor(() => expect(second.routes).toHaveLength(3));
  expect(second.writes).toHaveLength(1);
  expect(second.onSigningSession).not.toHaveBeenCalled();
});

test("uses localized Flatpickr with ISO readback, and keeps impossible input for correction", async () => {
  const date = { inputType: "date" } as const;
  const { writes } = fixture("supplier_switch", false, {
    paymentMethod: "SEPA", confirmations: [], fields: [
      bankField("customer.birth_date", { ...date, value: "2000-02-29" }),
      bankField("supply.move_in_date", date), bankField("supply.desired_start_date", date),
      bankField("previous_supplier.termination_date", date),
    ],
  });
  const birth = await screen.findByRole("textbox", { name: "Geburtsdatum" });
  expect(birth).toHaveValue("29.02.2000");
  fireEvent.focus(birth);
  const popup = document.querySelector(".v9-closing-calendar.open")!;
  expect(popup.querySelectorAll("select.flatpickr-monthDropdown-months option")).toHaveLength(12);
  expect(popup.querySelector("select.flatpickr-monthDropdown-months")).toHaveTextContent("Februar");
  expect(popup.querySelector(".cur-year")).toHaveValue(2000);
  fireEvent.input(birth, { target: { value: "31.02.2000" } });
  fireEvent.blur(birth);
  expect(birth).toHaveValue("31.02.2000");
  expect(birth).toHaveAccessibleDescription("Gib ein gültiges Datum ein.");
  nextStep();
  expect(birth).toHaveFocus();
  expect(writes).toHaveLength(0);
  fireEvent.input(birth, { target: { value: "28022000" } });
  nextStep();
  const move = screen.getByRole("textbox", { name: "Einzugsdatum" });
  fireEvent.focus(move);
  const day = document.querySelector(".v9-closing-calendar.open .flatpickr-day:not(.prevMonthDay):not(.nextMonthDay)")!;
  fireEvent.click(day);
  const selected = (move as HTMLInputElement).value.split(".").reverse().join("-");
  expect(selected).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  fireEvent.input(screen.getByRole("textbox", { name: "Gewünschter Lieferbeginn" }), { target: { value: "02.03.2027" } });
  nextStep();
  fireEvent.input(screen.getByRole("textbox", { name: "Kündigungstermin" }), { target: { value: "05.03.2027" } });
  nextStep();
  submitFinal();
  await waitFor(() => expect(writes[0].body.fields).toEqual({ "customer.birth_date": "2000-02-28",
    "supply.move_in_date": selected, "supply.desired_start_date": "2027-03-02",
    "previous_supplier.termination_date": "2027-03-05" }));
});

test("V1 single choice advances immediately, can be changed on Back and does not save", async () => {
  const { writes } = fixture("move_in", false, {
    paymentMethod: "SEPA", confirmations: [], fields: [bankField("billing.is_different", { inputType: "checkbox" })],
  });
  const group = within(await screen.findByRole("group", { name: "Abweichende Rechnungsanschrift" }));
  const yes = group.getByRole("radio", { name: "Ja" });
  expect(yes).not.toBeChecked();
  expect(yes).toHaveClass("sr-only");
  expect(yes.closest("label")?.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  expect(screen.queryByRole("button", { name: "Weiter" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
  yes.focus();
  fireEvent.keyDown(yes, { key: "Enter" });
  expect(screen.getByRole("heading", { name: "Deine Angaben" })).toBeInTheDocument();
  previousStep();
  expect(screen.getByRole("radio", { name: "Ja" })).toBeChecked();
  const no = screen.getByRole("radio", { name: "Nein" });
  fireEvent.click(no, { detail: 2 });
  expect(screen.getByRole("heading", { name: "Abweichende Rechnungsanschrift" })).toBeInTheDocument();
  fireEvent.click(no);
  previousStep();
  expect(screen.getByRole("radio", { name: "Nein" })).toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: "Keine Angabe" }));
  expect(writes).toHaveLength(0);
  submitFinal();
  await waitFor(() => expect(writes[0].body.fields).toEqual({ "billing.is_different": null }));
});

test("validates email and the independent German pair while retaining its wire values", async () => {
  const { writes } = fixture("move_in", false, { paymentMethod: "TRANSFER", confirmations: [], fields: [
    bankField("contact.email", { inputType: "email", required: true }),
    bankField("contact.mobile_number", { inputType: "tel", required: true }),
    bankField("contact.mobile_prefix", { inputType: "tel", value: "+49" }),
    bankField("contact.other_number", { inputType: "tel", value: "+33123456789" }),
  ]});
  const email = await screen.findByRole("textbox", { name: "E-Mail" });
  const phone = screen.getByRole("textbox", { name: "Mobilnummer" });
  expect(screen.queryByRole("textbox", { name: "Mobilvorwahl" })).toBeNull();
  expect(phone.parentElement).toHaveTextContent("+49");
  nextStep();
  expect(email).toHaveAccessibleDescription("Bitte fülle dieses Feld aus, damit wir weitermachen können.");
  expect(phone).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(email, { target: { value: "ungültig@example" } });
  fireEvent.change(phone, { target: { value: "004912345" } });
  nextStep();
  expect(phone).toHaveAccessibleDescription("Bitte prüfe deine Eingabe.");
  expect(email).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(email, { target: { value: "beispiel@example.test" } });
  fireEvent.change(phone, { target: { value: "+33123456789" } });
  nextStep();
  expect(phone).toHaveAttribute("aria-invalid", "true");
  for (const raw of ["0151 0000000", "+491510000000", "00491510000000"]) {
    fireEvent.focus(phone);
    fireEvent.change(phone, { target: { value: raw } });
    fireEvent.blur(phone);
    expect(phone).toHaveValue("1510000000");
  }
  (phone as HTMLInputElement).select();
  fireEvent.paste(phone, { clipboardData: { getData: () => "0049 151 0000000" } });
  expect(phone).toHaveValue("1510000000");
  expect(phone.parentElement).toHaveClass("closing-phone-wrap");
  expect(screen.getByRole("textbox", { name: "Weitere Telefonnummer" })).toHaveValue("+33123456789");
  nextStep();
  expect(screen.getByText("+49 1510000000")).toBeInTheDocument();
  expect(screen.queryByText("Mobilvorwahl")).toBeNull();
  previousStep();
  const backPhone = screen.getByRole("textbox", { name: "Mobilnummer" });
  expect(backPhone).toHaveValue("1510000000");
  fireEvent.change(backPhone, { target: { value: "" } });
  expect(backPhone.parentElement).toHaveTextContent("+49");
  (backPhone as HTMLInputElement).select();
  fireEvent.paste(backPhone, { clipboardData: { getData: () => "0049 151 0000000" } });
  nextStep();
  expect(writes).toHaveLength(0);
  submitFinal();
  await waitFor(() => expect(writes[0].body.fields).toEqual({
    "contact.email": "beispiel@example.test", "contact.mobile_number": "0049 151 0000000",
  }));
});

test.each([undefined, "strom", "gas"] as const)("meter help with %s restores focus without changing a meter number", async energy => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const { writes } = fixture("move_in", false, { paymentMethod: "TRANSFER", fields: [
    bankField("meter.number", { value: "000123" }),
  ]}, energy);
  const open = await screen.findByRole("button", { name: "Wo finde ich diese Nummer?" });
  const meter = screen.getByRole("textbox", { name: "Zählernummer" });
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveAccessibleDescription("Du findest die Zählernummer meistens direkt am Zähler neben dem Barcode oder auf deiner letzten Rechnung beziehungsweise Abrechnung.");
  if (energy) expect(within(dialog).getByRole("img", { name: "Beispiele für Zählernummern neben dem Barcode" }))
    .toHaveAttribute("src", expect.stringContaining(energy === "gas" ? "Gaszaehler.png" : "Stromzaehler.png"));
  else expect(within(dialog).queryByRole("img")).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Zurück" }));
  expect(open).toHaveFocus();
  expect(meter).toHaveValue("000123");
  expect(writes).toHaveLength(0);
});


test("shows current overview values and opens the corresponding editable card without saving", async () => {
  const { writes } = fixture("move_in", false, {
    paymentMethod: "SEPA", fields: [
      bankField("customer.first_name", { value: "Test", required: true }),
      bankField("customer.last_name"),
      { ...ibanField, value: localIban },
    ],
  });
  const first = await screen.findByRole("textbox", { name: "Vorname" });
  fireEvent.change(first, { target: { value: "Geändert" } });
  nextStep();
  nextStep();
  nextStep();
  expect(screen.getByRole("heading", { name: "Erklärungen" })).toBeInTheDocument();
  expect(screen.getAllByRole("radio", { name: "Bestätigen" }).every(radio => !(radio as HTMLInputElement).checked)).toBe(true);
  expect(writes).toHaveLength(0);
  confirmAll();
  expect(screen.getByRole("heading", { name: "Deine Angaben" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Vertrag prüfen" })).toBeNull();
  expect(screen.queryByText("Tarifübersicht")).toBeNull();
  expect(screen.queryByText("Nachname")).toBeNull();
  expect(screen.getByText("Geändert")).toBeInTheDocument();
  expect(screen.queryByText("Noch nicht gespeichert")).toBeNull();
  expect(screen.queryByText(localIban)).toBeNull();
  expect(screen.getByText("•••• " + localIban.slice(-4))).toBeInTheDocument();
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Ändern: Vorname" }));
  const edited = screen.getByRole("textbox", { name: "Vorname" });
  expect(edited).toHaveValue("Geändert");
  fireEvent.change(edited, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Zur Übersicht" }));
  expect(edited).toHaveFocus();
  expect(edited).toHaveAccessibleDescription("Bitte fülle dieses Feld aus, damit wir weitermachen können.");
  fireEvent.change(edited, { target: { value: "Noch einmal" } });
  fireEvent.click(screen.getByRole("button", { name: "Zur Übersicht" }));
  expect(screen.getByText("Noch einmal")).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

test("keeps explicitly foreign and alternative phone controls separate", async () => {
  const { writes } = fixture("move_in", false, { paymentMethod: "TRANSFER", confirmations: [], fields: [
    bankField("contact.landline_number", { inputType: "tel", value: "+33123456789", required: true }),
    bankField("contact.landline_prefix", { inputType: "tel", value: "+33", readOnly: true }),
    bankField("contact.other_number", { inputType: "tel", oneOf: "alternative", required: true }),
    bankField("contact.mobile_number", { inputType: "tel", oneOf: "alternative" }),
    bankField("contact.other_prefix", { inputType: "tel", value: "+49" }),
  ]});
  expect(await screen.findByRole("textbox", { name: "Festnetznummer" })).toHaveValue("+33123456789");
  expect(screen.getByText("+33")).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: "Vorwahl der weiteren Telefonnummer" })).toHaveValue("+49");
  nextStep();
  const other = screen.getByRole("textbox", { name: "Weitere Telefonnummer" });
  expect(other).toHaveFocus();
  fireEvent.change(other, { target: { value: "001123456789" } });
  nextStep();
  expect(screen.getByRole("heading", { name: "Deine Angaben" })).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

test("resolves all closing keys for the twelve languages and keeps wire options and legal text intact", async () => {
  const sharedKeys = ["closing_required", "closing_invalid", "closing_no_answer", "closing_meter_question", "closing_meter_help", "closing_date_format",
    "closing_date_invalid", "closing_review_title", "signing_clear_short"];
  for (const [lang, dictionary] of Object.entries(signingTranslations)) {
    const translate = (key: string) => closingText(lang as keyof typeof signingTranslations, key, key => dictionary[key] ?? key);
    for (const key of [...Object.keys(closingCopy), ...Object.keys(closingFieldLabels).map(key => "closing_field." + key), ...sharedKeys]) {
      expect(translate(key).trim(), lang + "/" + key).not.toBe("");
      expect(translate(key), lang + "/" + key).not.toBe(key);
    }
    expect(translate("closing_required")).toBe(dictionary.closing_required);
    expect(translate("closing_invalid")).toBe(dictionary.closing_invalid);
  }
  locale.lang = "ar";
  const { writes } = fixture("move_in", false, { paymentMethod: "TRANSFER", fields: [
    bankField("customer.salutation", { inputType: "select", options: ["Herr", "Frau", "Divers"] }),
  ]});
  const select = await screen.findByRole("combobox", { name: "اللقب" });
  expect(select.closest("[lang]")).toHaveAttribute("dir", "rtl");
  expect(within(select).getByRole("option", { name: "السيدة" })).toHaveValue("1");
  fireEvent.change(select, { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "التالي" }));
  const exact = screen.getByText("Synthetische Beratungserklärung");
  expect(exact).toHaveAttribute("translate", "no");
  for (const radio of screen.getAllByRole("radio", { name: closingCopy.closing_confirm[4] })) fireEvent.click(radio);
  fireEvent.click(screen.getByRole("button", { name: "التالي" }));
  fireEvent.click(screen.getByRole("button", { name: signingTranslations.ar.closing_review_title }));
  await waitFor(() => expect(writes[0].body.fields).toEqual({ "customer.salutation": "Frau" }));
});
