import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import "@/components/ui/V1SurveyFields.css";
import "./SigningShell.css";

export type SigningPageFrame = {
  lang: string;
  style?: CSSProperties;
  header: ReactNode;
  footer?: ReactNode;
};

export function SigningPageLayout({ lang, style, header, footer, children, pdfFirst = false }: SigningPageFrame & {
  children: ReactNode;
  pdfFirst?: boolean;
}) {
  return <div className={`v9-signing bg-background text-foreground notranslate ${pdfFirst ? "v9-signing-pdf-first" : "min-h-screen flex flex-col"}`}
    translate="no" lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} style={style} data-signing-shell data-no-translate="true">
    <header className={pdfFirst ? "v9-signing-viewer-header" : "border-b"}>
      <div className={pdfFirst ? "v9-signing-viewer-bar" : "container max-w-7xl px-4 py-5 flex flex-wrap items-center justify-between gap-4"}>
        {header}
      </div>
    </header>
    <main className={pdfFirst ? "v9-signing-viewer-main" : "container max-w-7xl flex-1 px-4 py-8 md:py-12 space-y-6"}>
      {children}
    </main>
    {footer && <footer className={pdfFirst ? "v9-signing-viewer-footer" : "border-t"}>
      <div className={pdfFirst ? "v9-signing-footer-links" : "container max-w-7xl px-4 py-6 flex flex-wrap gap-5 text-sm"}>
        {footer}
      </div>
    </footer>}
  </div>;
}

/** Only presentation state. The PDF and the drawing surface keep their DOM and event clocks. */
export function SigningReviewLayout({ page, pdf, tools, details, notice, guideHelp, headingText, initialSigning = false, handoverOnly = false,
  ready, blocked = false, busy }: {
  page: SigningPageFrame;
  pdf: ReactNode;
  tools: ReactNode;
  details: ReactNode;
  notice?: ReactNode;
  guideHelp?: ReactNode;
  headingText?: string;
  initialSigning?: boolean;
  handoverOnly?: boolean;
  ready: boolean;
  blocked?: boolean;
  busy?: boolean;
}) {
  const { t } = signingI18n(useI18n());
  const titleId = useId();
  const descriptionId = useId();
  const dialogId = useId();
  const [presented, setPresented] = useState(false);
  const [view, setView] = useState<"guide" | "sign" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const documentHeading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const canOpen = !blocked && (ready || presented || handoverOnly);
  const backdrop = useRef<{ id: number; x: number; y: number; ended?: boolean } | null>(null);
  const active = blocked ? null : view;
  const guide = active === "guide";
  function close() { if (!busy) setView(null); }
  function outside(target: EventTarget, element: HTMLDialogElement, x: number, y: number) {
    if (target !== element) return false;
    const rect = element.getBoundingClientRect();
    return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
  }

  useLayoutEffect(() => {
    if (blocked) {
      setView(null);
    } else if ((ready || handoverOnly) && !presented) {
      setPresented(true);
      setView(initialSigning || handoverOnly ? "sign" : "guide");
    }
  }, [ready, blocked, presented, initialSigning, handoverOnly]);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (active) {
      if (!element.open) element.showModal();
      heading.current?.focus({ preventScroll: true });
    } else if (element.open) {
      element.close();
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      else documentHeading.current?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [active]);

  return <SigningPageLayout {...page} pdfFirst header={tools} footer={<>
    <div className="v9-signing-footer-legal">{page.footer}</div>
    {canOpen && !handoverOnly && <Button variant="link" type="button" className="v9-signing-help" aria-haspopup="dialog"
      aria-controls={dialogId} onClick={event => { opener.current = event.currentTarget; setView("guide"); }}>
      {t("signing_help")}
    </Button>}
  </>}>
    <h1 className="sr-only" ref={documentHeading} tabIndex={-1}>{t("signing_document")}</h1>
    {notice}
    {pdf}
    {canOpen && <Button type="button" className="v9-survey-action v9-signing-open" aria-haspopup="dialog"
      aria-controls={dialogId} onClick={event => { opener.current = event.currentTarget; setView("sign"); }}>
      {t(handoverOnly ? "signing_takeOver" : "signing_confirm_and_sign")}
    </Button>}
    <dialog ref={dialog} id={dialogId} className="v9-signing-dialog" aria-modal="true"
      aria-labelledby={titleId} aria-describedby={guide ? descriptionId : undefined} aria-busy={busy}
      onCancel={event => { event.preventDefault(); close(); }}
      onPointerDown={event => {
        backdrop.current = guide && event.button === 0 && outside(event.target, event.currentTarget, event.clientX, event.clientY)
          ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
      }}
      onPointerMove={event => {
        const press = backdrop.current;
        if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) backdrop.current = null;
      }}
      onPointerCancel={() => { backdrop.current = null; }}
      onPointerUp={event => {
        const press = backdrop.current;
        if (press) press.ended = press.id === event.pointerId &&
          Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 8 &&
          outside(event.target, event.currentTarget, event.clientX, event.clientY);
      }}
      onClick={event => {
        const ended = backdrop.current?.ended;
        backdrop.current = null;
        if (guide && ended && outside(event.target, event.currentTarget, event.clientX, event.clientY)) close();
      }}>
      <header className="v9-signing-dialog-header">
        <h1 id={titleId} ref={heading} tabIndex={-1}>{guide ? t("signing_guide_title") : headingText}</h1>
        {guide && <p id={descriptionId}>{t("signing_guide_intro")}</p>}
        {!guide && !handoverOnly && <p className="v9-signing-dialog-subtitle">{t("signing_confirm_and_sign")}</p>}
        <Button type="button" variant="ghost" className="v9-signing-close" aria-label={t("signing_dialog_close")}
          disabled={busy} onClick={close}>×</Button>
      </header>
      <div className="v9-signing-dialog-body">
        {guide && <>
          <ol className="v9-signing-guide-steps">
            <li>{t("signing_guide_read")}</li>
            <li>{t("signing_guide_sign")}</li>
          </ol>
          {guideHelp}
          <Button type="button" className="v9-survey-action w-full" onClick={close}>{t("signing_guide_review")}</Button>
        </>}
        <div hidden={active !== "sign"} className="v9-signing-fields">{details}</div>
      </div>
    </dialog>
  </SigningPageLayout>;
}
