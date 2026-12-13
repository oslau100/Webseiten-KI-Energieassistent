import { useId, useLayoutEffect, useRef, useState } from "react";
import flatpickr from "flatpickr";
import type { Instance } from "flatpickr/dist/types/instance";
import { Arabic } from "flatpickr/dist/l10n/ar";
import { German } from "flatpickr/dist/l10n/de";
import { Spanish } from "flatpickr/dist/l10n/es";
import { French } from "flatpickr/dist/l10n/fr";
import { Hindi } from "flatpickr/dist/l10n/hi";
import { Italian } from "flatpickr/dist/l10n/it";
import { Dutch } from "flatpickr/dist/l10n/nl";
import { Polish } from "flatpickr/dist/l10n/pl";
import { Russian } from "flatpickr/dist/l10n/ru";
import { Turkish } from "flatpickr/dist/l10n/tr";
import { Mandarin } from "flatpickr/dist/l10n/zh";
import "flatpickr/dist/flatpickr.css";
import { Input } from "@/components/ui/input";

const locales = { ar: Arabic, de: German, es: Spanish, fr: French, hi: Hindi, it: Italian,
  nl: Dutch, pl: Polish, ru: Russian, tr: Turkish, zh: Mandarin };
const displayDate = (iso: string | null) => iso?.split("-").reverse().join(".") ?? "";

function isoDate(text: string): string | null {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  if (!match) return null;
  const [, day, month, year] = match;
  const iso = `${year}-${month}-${day}`;
  const utc = new Date(`${iso}T12:00:00Z`);
  return Number.isFinite(+utc) && utc.toISOString().slice(0, 10) === iso ? iso : null;
}

function localDate(iso: string): Date | undefined {
  const [year, month, day] = iso.split("-").map(Number);
  const local = new Date(0);
  local.setHours(12, 0, 0, 0);
  local.setFullYear(year, month - 1, day);
  return local.getDate() === day && local.getMonth() === month - 1 && local.getFullYear() === year ? local : undefined;
}

export function ClosingDateInput({ id, label, value, lang, disabled, required, format, error, onChange }: {
  id: string; label: string; value: string | null; lang: string; disabled: boolean; required: boolean;
  format: string; error: string; onChange: (value: string | null) => void;
}) {
  const element = useRef<HTMLInputElement>(null);
  const calendar = useRef<Instance>();
  const draft = useRef(displayDate(value));
  const initial = useRef(value);
  const report = useRef(onChange);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  useLayoutEffect(() => { report.current = onChange; }, [onChange]);

  useLayoutEffect(() => {
    const input = element.current!;
    const restoreDraft = () => { input.value = draft.current; };
    const picker = flatpickr(input, {
      allowInput: true, dateFormat: "d.m.Y", monthSelectorType: "dropdown", disableMobile: true,
      locale: locales[lang],
      defaultDate: initial.current ? localDate(initial.current) : undefined,
      minDate: localDate("0000-01-01"), maxDate: localDate("9999-12-31"),
      parseDate: text => {
        const iso = isoDate(text);
        return iso ? localDate(iso) : undefined;
      },
      errorHandler: () => { /* The React input retains and labels invalid text. */ },
      onReady: (_, __, instance) => {
        instance.calendarContainer.classList.add("v9-closing-calendar");
        instance.calendarContainer.dir = lang === "ar" ? "rtl" : "ltr";
      },
      onOpen: (_, __, instance) => {
        const theme = getComputedStyle(input);
        for (const token of ["--survey-primary", "--survey-action-text"]) {
          instance.calendarContainer.style.setProperty(token, theme.getPropertyValue(token));
        }
      },
      onChange: dates => {
        if (input.disabled) return restoreDraft();
        const date = dates[0];
        if (!date) return restoreDraft();
        const iso = [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0")].join("-");
        draft.current = displayDate(iso);
        restoreDraft();
        setInvalid(false);
        report.current(iso);
      },
      onClose: restoreDraft,
    });
    calendar.current = picker;
    restoreDraft();
    return () => { picker.destroy(); calendar.current = undefined; };
  }, [lang]);

  useLayoutEffect(() => {
    if (initial.current === value) return;
    initial.current = value;
    draft.current = displayDate(value);
    calendar.current?.setDate(value ? localDate(value) : [], false);
    if (element.current) element.current.value = draft.current;
    setInvalid(false);
  }, [value]);

  return <>
    <Input ref={element} id={id} type="text" inputMode="numeric" autoComplete="off" maxLength={10}
      className="v9-survey-input" placeholder={`${label} (${format})`} disabled={disabled}
      aria-required={required} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
      data-closing-date onInput={event => {
        const input = event.currentTarget;
        const raw = input.value;
        const digits = raw.replace(/\./g, "");
        const typed = /^\d{1,8}$/.test(digits) ? [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join(".") : raw;
        if (typed !== raw) input.value = typed;
        draft.current = typed;
        const iso = isoDate(typed);
        setInvalid(typed !== "" && !iso);
        if (iso || !typed) onChange(iso);
      }}
      onBlur={event => { if (draft.current && !isoDate(draft.current)) event.currentTarget.value = draft.current; }}/>
    {invalid && <small id={errorId} role="status">{error}</small>}
  </>;
}
