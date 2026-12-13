import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SimpleFooter } from "@/components/SimpleFooter";
import { ClosingDateInput } from "./ClosingDateInput";
import { ClosingMeterHelp, type ClosingMeterEnergy } from "./ClosingMeterHelp";
import { ClosingOverview } from "./ClosingOverview";
import { closingText, optionLabel, type ClosingText as Text } from "./closingCopy";
import { fieldValue, germanNumber, pairedGermanPrefix, invalidFormat, isFilled, meterKeys } from "./closingFieldUi";
import { JourneyError } from "@/lib/customerJourney";
import { createClosingJourney, type ClosingField, type ClosingManifest, type ClosingScalar } from "@/lib/closingJourney";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import { closingBankKeys, germanBankDate, inspectClosingIban, suggestClosingBankFields } from "@/lib/closingIban";
import "@/components/ui/V1SurveyFields.css";
import "./ClosingForm.css";

const stepOrder = ["customer", "contact", "supply", "previous", "billing", "other", "holder", "sepa", "confirmations", "review"] as const;
type ClosingStep = (typeof stepOrder)[number];
type FieldGroup = { key: string; alternatives: boolean; members: ClosingField[] };
type SurveyStep = { id: string; category: ClosingStep; groups: FieldGroup[]; kind?: "choice" | "meter" };
type FieldIssue = "required" | "invalid";
const sepaKeys = new Set(["payment.iban", "account_holder.iban", ...closingBankKeys]);
const isHolder = (key: string) => key.startsWith("payment.holder_");

function groupClosingSteps(manifest: ClosingManifest): SurveyStep[] {
  const groups = new Map<string, FieldGroup>();
  for (const field of manifest.fields) {
    const key = field.oneOf === null ? `field:${field.key}` : `group:${field.oneOf}`;
    const group = groups.get(key);
    if (group) group.members.push(field);
    else groups.set(key, { key, alternatives: field.oneOf !== null, members: [field] });
  }
  const steps = new Map<ClosingStep, FieldGroup[]>();
  for (const group of groups.values()) {
    const first = group.members[0].key;
    const sepa = manifest.paymentMethod === "SEPA";
    const bank = sepa && group.members.some(({ key }) => sepaKeys.has(key));
    const holder = sepa && group.members.some(({ key }) => isHolder(key));
    const step: ClosingStep = bank ? "sepa" : holder ? "holder" : first.startsWith("customer.") ? "customer"
      : first.startsWith("contact.") ? "contact" : first.startsWith("billing.") ? "billing"
      : first.startsWith("previous_supplier.") || first === "order.previous_provider" ? "previous"
      : first.startsWith("supply.") || first.startsWith("meter.") || first === "order.meter_number" || first === "order.malo" ? "supply" : "other";
    const list = steps.get(step);
    if (list) list.push(group);
    else steps.set(step, [group]);
  }
  const survey: SurveyStep[] = [];
  for (const category of stepOrder) {
    const list = steps.get(category) ?? [];
    let combined: FieldGroup[] = [];
    function flush() {
      if (combined.length) survey.push({ id: `${category}:${combined[0].key}`, category, groups: combined });
      combined = [];
    }
    for (const group of list) {
      const field = group.members[0];
      const separate = !group.alternatives && category !== "sepa";
      const choice = separate && !field.readOnly && field.inputType === "checkbox" &&
        (field.options === null || field.options.some(option => typeof option === "boolean"));
      const meter = separate && meterKeys.has(field.key);
      if (choice || meter) {
        flush();
        survey.push({ id: group.key, category, groups: [group], kind: choice ? "choice" : "meter" });
      } else {
        combined.push(group);
      }
    }
    flush();
  }
  if (manifest.confirmations.length) survey.push({ id: "confirmations", category: "confirmations", groups: [] });
  return [...survey, { id: "review", category: "review", groups: [] }];
}

function issuesFor(groups: readonly FieldGroup[], manifest: ClosingManifest, edits: Readonly<Record<string, ClosingScalar>>) {
  const missing: Record<string, FieldIssue> = {};
  const invalid: Record<string, FieldIssue> = {};
  for (const group of groups) {
    const present = group.members.filter(field => isFilled(fieldValue(field, edits)));
    if (!present.length && group.members.some(field => field.required)) {
      const target = group.members.find(field => !field.readOnly) ?? group.members[0];
      missing[target.key] = "required";
    }
    for (const field of present) {
      if (invalidFormat(field, fieldValue(field, edits), manifest.fields, edits)) invalid[field.key] = "invalid";
    }
  }
  return Object.keys(missing).length ? missing : invalid;
}

function mustReviewReadback(before: ClosingManifest, after: ClosingManifest, submitted: Record<string, ClosingScalar>) {
  const sameDefinition = (a: object, b: object) =>
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => JSON.stringify(a[key]) === JSON.stringify(b[key]));
  return before.signerRoles.join() !== after.signerRoles.join() ||
    before.confirmations.length !== after.confirmations.length ||
    after.confirmations.some(c => !before.confirmations.some(old => sameDefinition(old, c))) ||
    before.fields.length !== after.fields.length ||
    after.fields.some(({ value, ...field }) => {
      const prior = before.fields.find(f => f.key === field.key);
      if (!prior) return true;
      const { value: oldValue, ...oldField } = prior;
      return !sameDefinition(oldField, field) ||
        !Object.prototype.hasOwnProperty.call(submitted, field.key) && (oldValue ?? null) !== (value ?? null);
    });
}

function ChoiceLabel({ children }: { children: string }) {
  return <><span>{children}</span><svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="3" className="closing-choice-chevron"><path d="M9 5l7 7-7 7"/></svg></>;
}

function ClosingControl({ field, value, disabled, text, lang, issue, german, autoNext, onChange }: {
  field: ClosingField; value: ClosingScalar | undefined; disabled: boolean; text: Text; lang: ReturnType<typeof useI18n>["lang"];
  issue?: FieldIssue; german?: boolean;
  autoNext?: (value: ClosingScalar) => void;
  onChange: (value: ClosingScalar) => void;
}) {
  const id = useId();
  const feedbackId = useId();
  const [ibanBlurred, setIbanBlurred] = useState(false);
  const [dialDraft, setDialDraft] = useState<string | null>(null);
  const iban = field.inputType === "iban" && typeof value === "string" ? inspectClosingIban(value) : null;
  const showError = iban?.status === "invalid" && (ibanBlurred || iban.normalized.length >= 15);
  const feedback = issue === "required" ? text("closing_required")
    : issue === "invalid" ? text("closing_invalid") : showError ? text("closing_iban_invalid")
    : iban?.status === "unverified" ? text("closing_iban_unverified")
    : iban?.status === "incomplete" && ibanBlurred ? text("closing_iban_incomplete")
    : null;
  const label = text(`closing_field.${field.key}`);
  const options = field.options ?? (field.inputType === "checkbox" ? [true, false] : null);
  const display = (choice: ClosingScalar | undefined) => optionLabel(field, choice, lang, text);
  const required = field.required && field.oneOf === null;
  if (!field.readOnly && field.inputType === "checkbox") {
    const choices = options?.filter(option => typeof option === "boolean") ?? [];
    if (autoNext && !required) choices.push(null);
    return <fieldset className="closing-survey-field closing-choice-options" disabled={disabled}
      data-field-key={field.key} aria-describedby={feedback ? feedbackId : undefined}>
      <legend>{autoNext ? <span className="sr-only">{label}</span> : label}</legend>
      {choices.map(option =>
        <label key={String(option)} className="v9-survey-card-choice">
          <input type="radio" className="sr-only" name={id} required={required}
            checked={(value ?? null) === option && (option !== null || value === null)}
            onChange={() => { if (!autoNext) onChange(option); }}
            onClick={event => { if (event.detail <= 1) autoNext?.(option); }}
            onKeyDown={event => { if (autoNext && event.key === "Enter") { event.preventDefault(); autoNext(option); } }}/>
          <ChoiceLabel>{option === null ? text("closing_no_answer") : display(option)}</ChoiceLabel>
        </label>
      )}
      {!autoNext && typeof value === "boolean" && <button type="button" className="closing-choice-clear" onClick={() => onChange(null)}>
        {text("signing_clear_short")}
      </button>}
      {feedback && <small id={feedbackId} role="status">{feedback}</small>}
    </fieldset>;
  }
  const inputValue = value === null || value === undefined ? "" : String(value);
  // Only presentation strips the bound country code. Save uses the original value.
  const withoutGermanCode = (number: string) => number.replace(/^\s*(?:\+49|0049)\s*/, "");
  const phone = field.inputType === "tel" && /^contact\.(?:landline|mobile|other)_number$/.test(field.key);
  const input = <Input className="v9-survey-input" id={id} placeholder={label} type={field.inputType === "iban" ? "text" : field.inputType}
      value={phone && german ? dialDraft ?? germanNumber(inputValue) ?? withoutGermanCode(inputValue) : inputValue}
      disabled={disabled} maxLength={2048} aria-required={required}
      aria-invalid={!!issue || showError || undefined} aria-describedby={feedback ? feedbackId : undefined}
      autoComplete="off"
      onBlur={() => { if (field.inputType === "iban") setIbanBlurred(true); if (phone) setDialDraft(null); }}
      onPaste={phone && german ? event => {
        const input = event.currentTarget;
        if (input.value && (input.selectionStart !== 0 || input.selectionEnd !== input.value.length)) return;
        const pasted = event.clipboardData.getData("text");
        const national = germanNumber(pasted);
        if (!national) return;
        event.preventDefault();
        setDialDraft(national);
        onChange(pasted);
      } : undefined}
      onChange={event => {
        const next = event.currentTarget.value;
        if (phone && german) setDialDraft(withoutGermanCode(next));
        onChange(next || null);
      }} />;
  return <div className="closing-survey-field" data-field-key={field.key}>
    <Label className={field.readOnly ? undefined : "sr-only"} htmlFor={id}>{label}{required && <span aria-hidden="true"> *</span>}</Label>
    {phone && german ? <div className="closing-phone-wrap">
          <span className="closing-phone-prefix">
            <span className="closing-phone-flag" aria-hidden="true"/><span>+49</span>
          </span>
          {field.readOnly ? <output id={id} className="v9-survey-input" aria-describedby={feedback ? feedbackId : undefined}>
            {germanNumber(inputValue) ?? withoutGermanCode(display(value))}</output> : input}
        </div>
      : field.readOnly ? <output id={id} className="v9-survey-input" aria-describedby={feedback ? feedbackId : undefined}>{display(value)}</output>
      : options ? <select id={id} className="v9-survey-input"
          value={value === undefined || !options.includes(value) ? "" : String(options.indexOf(value))}
          aria-required={required} disabled={disabled} aria-invalid={!!issue || undefined}
          aria-describedby={feedback ? feedbackId : undefined} onChange={event => {
            const index = event.currentTarget.value;
            onChange(index === "" ? null : options[Number(index)]);
          }}>
          <option value="">{label}</option>
          {options.map((option, i) => <option key={i} value={String(i)}>{display(option)}</option>)}
        </select>
      : field.inputType === "date" ? <ClosingDateInput id={id} label={label} lang={lang}
          value={typeof value === "string" ? value : null} disabled={disabled} required={required}
          format={text("closing_date_format")} error={text("closing_date_invalid")}
          onChange={onChange}/>
      : input}

    {feedback && <small id={feedbackId} role="status">{feedback}</small>}
  </div>;
}

type Props = {
  /** Supplied by the legitimate mounted V2 host, never obtained from the URL. */
  recommendationVersionId: string;
  onSigningSession: (sessionId: string) => void;
  /** In-memory transport injection for local protocol and presentation tests. */
  transport?: typeof fetch;
  /** Only a trusted host's order projection may supply an energy type. */
  meterEnergy?: ClosingMeterEnergy;
};

export function ClosingForm(props: Props) {
  const { lang } = useI18n();
  return <div className="v9-closing-experience" lang={lang} dir={lang === "ar" ? "rtl" : "ltr"}>
    <MountedClosingForm key={props.recommendationVersionId} {...props}/>
    <SimpleFooter/>
  </div>;
}

function MountedClosingForm({ recommendationVersionId, onSigningSession, transport, meterEnergy }: Props) {
  const { t, lang } = signingI18n(useI18n());
  const text: Text = key => closingText(lang, key, t);
  const [journey] = useState(() => createClosingJourney(recommendationVersionId, transport));
  const [manifest, setManifest] = useState<ClosingManifest>();
  const [fields, setFields] = useState<Record<string, ClosingScalar>>({});
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [shownChoices, setShownChoices] = useState<Record<string, boolean>>({});
  const [unconfirmed, setUnconfirmed] = useState<Readonly<Record<string, ClosingScalar>>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const [handedOff, setHandedOff] = useState(false);
  const [chosenStep, setChosenStep] = useState<string>();
  const [editingOverview, setEditingOverview] = useState(false);
  const [missingDecision, setMissingDecision] = useState<string>();
  const [issues, setIssues] = useState<Record<string, FieldIssue>>({});
  const form = useRef<HTMLFormElement>(null);
  const navigation = useRef(false);
  const question = useRef<HTMLHeadingElement>(null);
  const active = useRef<AbortController>();
  const running = useRef(false);

  const run = useCallback(async (signal: AbortSignal, action: () => Promise<void>) => {
    if (signal.aborted || running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure instanceof JourneyError ? failure.code : "UNAVAILABLE");
        if (!journey.hasManifest()) {
          setManifest(undefined);
          setFields({});
          setChoices({});
          setShownChoices({});
          setUnconfirmed({});
          setSaved(false);
        }
      }
    } finally {
      running.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }, [journey]);

  const load = useCallback((signal: AbortSignal) => run(signal, async () => {
    const result = await journey.load(signal);
    if (signal.aborted) return;
    setManifest(result);
    setChosenStep(undefined);
    setEditingOverview(false);
    setMissingDecision(undefined);
    setIssues({});
    setFields({});
    setChoices({});
    setShownChoices({});
    setUnconfirmed({});
    setSaved(false);
  }), [journey, run]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    queueMicrotask(() => { void load(controller.signal); });
    return () => controller.abort();
  }, [load]);

  const bank = suggestClosingBankFields(manifest, fields, germanBankDate(new Date()));
  const pendingSave = journey.hasPendingSave();
  const pendingOpen = journey.hasPendingOpen();
  const dirty = Object.keys(fields).length > 0 || Object.keys(choices).length > 0;
  const locked = busy || pendingSave || pendingOpen;

  // Keep the submitted values across a retry of the same idempotent save.
  const attemptedFields = useRef<Record<string, ClosingScalar>>({});

  function submitFinal() {
    const signal = active.current?.signal;
    if (!manifest || !signal) return;
    void run(signal, async () => {
      const retryOpen = journey.hasPendingOpen();
      const retrySave = journey.hasPendingSave();
      if (!retryOpen && !retrySave && bank.review) {
        setError("BANK_REVIEW");
        return;
      }

      let next = manifest;
      let decisions = { ...shownChoices, ...choices };
      if (!retryOpen && (retrySave || dirty || !saved || Object.keys(bank.values).length > 0)) {
        setSaved(false);
        if (!retrySave) attemptedFields.current = { ...bank.values, ...fields };
        next = retrySave ? await journey.retrySave(signal)
          : await journey.save({ fields: attemptedFields.current, confirmations: choices }, signal);
        if (signal.aborted) return;
        decisions = Object.fromEntries(next.confirmations.flatMap(c => {
          const previous = manifest.confirmations.find(old => old.key === c.key);
          const choice = decisions[c.key];
          return previous?.textHash === c.textHash && previous.text === c.text && typeof choice === "boolean"
            ? [[c.key, choice]] : [];
        }));
        const remaining = journey.unconfirmedFields();
        const restored = Object.fromEntries(next.fields.filter(f => !f.readOnly &&
          Object.prototype.hasOwnProperty.call(remaining, f.key)).map(f => [f.key, remaining[f.key]]));
        setShownChoices(decisions);
        setManifest(next);
        setUnconfirmed(remaining);
        setFields(restored);
        setChoices({});
        setSaved(true);
        if (Object.keys(remaining).length > 0) return;
        const nextBank = suggestClosingBankFields(next, restored, germanBankDate(new Date()));
        if (nextBank.review || mustReviewReadback(manifest, next, attemptedFields.current)) {
          setError(nextBank.review ? "BANK_REVIEW" : "READBACK_CHANGED");
          return;
        }
      }
      if (Object.keys(journey.unconfirmedFields()).length > 0) return;
      if (next.confirmations.some(c => decisions[c.key] === false)) {
        setError("DECLINED");
        return;
      }
      if (!journey.readyToOpen()) {
        setError("CLOSING_NOT_READY");
        return;
      }
      if (signal.aborted) return;
      const sessionId = await journey.open(signal);
      if (signal.aborted) return;
      setManifest(undefined);
      setFields({});
      setChoices({});
      setShownChoices({});
      setUnconfirmed({});
      setSaved(false);
      setHandedOff(true);
      onSigningSession(sessionId);
    });
  }

  useLayoutEffect(() => {
    navigation.current = false;
    if (chosenStep) question.current?.focus();
  }, [chosenStep]);

  useLayoutEffect(() => {
    const first = Object.keys(issues)[0];
    if (!first) return;
    const field = Array.from(form.current?.querySelectorAll<HTMLElement>("[data-field-key]") ?? [])
      .find(node => node.dataset.fieldKey === first);
    (field?.querySelector<HTMLElement>("input, select, button") ?? question.current)?.focus();
  }, [issues]);

  useLayoutEffect(() => {
    if (!missingDecision) return;
    const groups = form.current?.querySelectorAll<HTMLFieldSetElement>("[data-confirmation]");
    const group = Array.from(groups ?? []).find(element => element.dataset.confirmation === missingDecision);
    group?.querySelector("input")?.focus();
  }, [missingDecision, chosenStep]);

  if (handedOff) return <section className="closing-survey"><p role="status">{text("closing_handoff")}</p></section>;
  const message = error === "STALE" ? text("closing_stale")
    : error === "UNAUTHORIZED" ? text("closing_unauthorized")
    : error === "CLOSING_NOT_READY" ? text("closing_incomplete")
    : error === "DECLINED" ? text("closing_declined")
    : error === "READBACK_CHANGED" ? text("closing_readback_changed")
    : error === "BANK_REVIEW" ? text("closing_bank_review")
    : error ? text("closing_failed") : undefined;
  const errorMessage = message && <p role="alert">{message}</p>;

  if (!manifest) return <section className="closing-survey" aria-busy={busy}>
    {errorMessage ?? <p role="status">{text("closing_loading")}</p>}
    {error && <Button className="v9-survey-action w-full" type="button" disabled={busy} onClick={() => { if (active.current) void load(active.current.signal); }}>
      {text("closing_reload")}
    </Button>}
  </section>;

  const unconfirmedKeys = Object.keys(unconfirmed);
  const hidden = unconfirmedKeys.filter(key => !manifest.fields.some(f => f.key === key && !f.readOnly));
  const steps = groupClosingSteps(manifest);
  const index = Math.max(0, steps.findIndex(step => step.id === chosenStep));
  const step = steps[index];
  const finalStep = step.category === "review";
  const declarationsStep = step.category === "confirmations";
  const singleChoice = step.kind === "choice";
  const germanPairs = new Map<string, ClosingField>();
  for (const field of manifest.fields) {
    const prefix = pairedGermanPrefix(field, manifest.fields, fields);
    if (prefix) germanPairs.set(field.key, prefix);
  }
  const combinedPrefixes = new Set([...germanPairs.values()].map(field => field.key));
  const unanswered = manifest.confirmations.find(c => typeof (choices[c.key] ?? shownChoices[c.key]) !== "boolean");
  function nextCard() {
    setChosenStep(editingOverview ? "review" : steps[index + 1].id);
    setEditingOverview(false);
  }
  function editCard(id: string) {
    setIssues({});
    setEditingOverview(true);
    setChosenStep(id);
  }
  function changeField(field: ClosingField, value: ClosingScalar) {
    if (locked || field.readOnly || navigation.current) return;
    setFields(previous => ({ ...previous, [field.key]: value }));
    if (Object.keys(issues).length) setIssues({});
    if (singleChoice) {
      navigation.current = true;
      nextCard();
    }
  }

  const control = (f: ClosingField) => <ClosingControl key={f.key} field={f} text={text} lang={lang}
    value={fieldValue(f, fields)} disabled={locked} issue={issues[f.key]} german={germanPairs.has(f.key)}
    autoNext={singleChoice ? value => changeField(f, value) : undefined} onChange={value => changeField(f, value)}/>;

  return <form ref={form} className="closing-survey" noValidate aria-busy={busy} onSubmit={event => {
    event.preventDefault();
    if (busy || navigation.current || singleChoice || (!finalStep && locked)) return;
    if ((declarationsStep || finalStep && !pendingOpen && !pendingSave) && unanswered) {
      setMissingDecision(unanswered.key);
      if (finalStep) setChosenStep("confirmations");
      return;
    }
    setMissingDecision(undefined);
    const invalidDate = event.currentTarget.querySelector<HTMLInputElement>('[data-closing-date][aria-invalid="true"]');
    if (invalidDate) {
      invalidDate.focus();
      return;
    }
    if (!pendingOpen && !pendingSave) {
      const edits = { ...bank.values, ...fields };
      const target = finalStep ? steps.find(candidate => Object.keys(issuesFor(candidate.groups, manifest, edits)).length > 0) : step;
      const errors = target ? issuesFor(target.groups, manifest, edits) : {};
      if (Object.keys(errors).length) {
        setIssues(errors);
        if (target !== step) setChosenStep(target.id);
        return;
      }
    }
    if (finalStep) submitFinal();
    else if (!locked) { setIssues({}); nextCard(); }
  }}>
    {index > 0 && <Button className="closing-survey-back" type="button" variant="ghost" disabled={locked}
      onClick={() => {
        setIssues({});
        setMissingDecision(undefined);
        setChosenStep(editingOverview ? "review" : steps[index - 1].id);
        setEditingOverview(false);
      }}>
      <span className="closing-survey-back-mark" aria-hidden="true">‹</span>{text("closing_back")}
    </Button>}
    <h2 className="closing-survey-question" ref={question} tabIndex={-1}>
      {finalStep ? text("closing_overview")
        : singleChoice ? text(`closing_field.${step.groups[0].members[0].key}`)
        : step.kind === "meter" ? t("closing_meter_question") : text(`closing_step_${step.category}`)}
    </h2>
    <div className="closing-survey-fields">
      {step.groups.some(group => group.members.some(field => meterKeys.has(field.key))) &&
        <ClosingMeterHelp title={t("closing_meter_help")} body={text("closing_meter_info")}
          back={text("closing_back")} energy={meterEnergy} imageAlt={text("closing_meter_alt")}/>}
      {step.groups.map(group => group.alternatives
        ? <fieldset key={group.key} className="closing-survey-choice-group closing-survey-fields">
          <legend>{group.members.some(member => member.required)
            ? text("closing_one_of_required")
            : text("closing_one_of_optional")}</legend>
          {group.members.map(control)}
        </fieldset>
        : combinedPrefixes.has(group.members[0].key) ? null
        : step.category === "sepa" && closingBankKeys.some(key => key === group.members[0].key) && !bank.manual.has(group.members[0].key) && !issues[group.members[0].key]
          ? null : control(group.members[0]))}
      {(step.category === "holder" || step.category === "sepa") && step.groups.some(group => group.alternatives &&
        group.members.some(f => isHolder(f.key) !== isHolder(group.members[0].key) ||
          sepaKeys.has(f.key) !== sepaKeys.has(group.members[0].key))) &&
        <p role="status">{text("closing_bank_grouped")}</p>}
      {step.category === "sepa" && Object.keys(bank.summary).length > 0 && <div className="closing-bank-summary">
        <dl>{Object.entries(bank.summary).map(([key, value]) => <div key={key}>
          <dt>{text(`closing_field.${key}`)}</dt><dd>{value}</dd>
        </div>)}</dl>
      </div>}
    </div>
    {(step.category === "sepa" || finalStep) && bank.review && <p role="status">
      {text("closing_iban_review_bank_data")}
    </p>}
    {step.category === "sepa" && bank.noFallback && <p role="status">
      {text("closing_iban_no_fallback")}
    </p>}
    {step.category === "sepa" && !bank.noFallback && bank.manual.size > 0 && <p className="text-sm">
      {text("closing_iban_manual_bank_data")}
    </p>}
    {step.category === "sepa" && Object.keys(bank.corrections).length > 0 && <Button type="button" variant="outline"
      disabled={locked} onClick={() => setFields(previous => ({ ...previous, ...bank.corrections }))}>
      {text("closing_iban_correct_bank_data")}
    </Button>}
    {finalStep && <ClosingOverview rows={manifest.fields.flatMap(field => {
      const value = fieldValue(field, fields);
      if (combinedPrefixes.has(field.key) || !isFilled(value)) return [];
      const target = steps.find(item => item.groups.some(group => group.members.some(member => member.key === field.key)));
      const label = text(`closing_field.${field.key}`);
      let shown = optionLabel(field, value, lang, text);
      if ((field.inputType === "iban" || field.key === "payment.account_number") && typeof value === "string") {
        const compact = value.replace(/\s/g, "");
        shown = compact.length > 4 ? `•••• ${compact.slice(-4)}` : "••••";
      } else if (germanPairs.has(field.key) && typeof value === "string" && germanNumber(value)) {
        shown = `+49 ${germanNumber(value)}`;
      }
      return [{ key: field.key, label, value: shown, pending: value !== field.value,
        edit: !field.readOnly && target ? () => editCard(target.id) : undefined }];
    })} editLabel={text("closing_edit")}
      emptyLabel={text("closing_overview_empty")} locked={locked}/>}
    {declarationsStep && manifest.confirmations.map(c => {
      const selection = choices[c.key] ?? shownChoices[c.key];
      const invalid = missingDecision === c.key;
      const feedbackId = `closing-confirmation-${c.key}`;
      return <fieldset key={c.key} disabled={locked} className="closing-survey-choice-group closing-choice-options"
        data-confirmation={c.key} aria-describedby={invalid ? feedbackId : undefined}>
        <legend className="closing-survey-declaration" dir="auto" translate="no">{c.text}</legend>
        {[true, false].map(choice => <label key={String(choice)} className="v9-survey-card-choice">
          <input type="radio" className="sr-only" name={`closing:${c.key}`} checked={selection === choice}
            aria-required="true" aria-invalid={invalid || undefined} aria-describedby={invalid ? feedbackId : undefined}
            onChange={() => { if (!locked) { setChoices(previous => ({ ...previous, [c.key]: choice })); setMissingDecision(undefined); } }} />
          <ChoiceLabel>{choice ? text("closing_confirm") : text("closing_decline")}</ChoiceLabel>
        </label>)}
        {invalid && <small id={feedbackId} role="status">{text("closing_required")}</small>}
      </fieldset>;
    })}
    {errorMessage}
    {finalStep && unanswered && <Button type="button" variant="outline" disabled={locked}
      onClick={() => setChosenStep("confirmations")}>{text("closing_review_decisions")}</Button>}
    {hidden.length > 0 && <div role="status" className="closing-survey-choice-group">
      <p>{text("closing_hidden_edits")}</p>
      <ul className="list-disc ps-6">{hidden.map(key => <li key={key}>{text(`closing_field.${key}`)}</li>)}</ul>
      <Button type="button" variant="outline" disabled={locked} onClick={() => {
        journey.discardHiddenEdits();
        setUnconfirmed(journey.unconfirmedFields());
      }}>
        {text("closing_discard_hidden")}
      </Button>
    </div>}
    {unconfirmedKeys.length > hidden.length && <p role="status">
      {text("closing_restored_edits")}
    </p>}
    {saved && !dirty && unconfirmedKeys.length === 0 && error !== "READBACK_CHANGED" && <p role="status">
      {text("closing_saved")}
    </p>}
    {!singleChoice && <div className="closing-survey-actions">
      <Button className="v9-survey-action w-full" type="submit" disabled={finalStep ? busy : locked}>
        {finalStep ? t("closing_review_title") : editingOverview ? text("closing_to_overview") : text("closing_next")}
      </Button>
    </div>}
  </form>;
}
