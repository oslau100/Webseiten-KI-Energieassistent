import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { getDocument, PDFWorker, TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import { type SigningManifest, type UnavailableReason, parseSigningManifest, verifyPrivatePdf, type FinalizedProof } from "@/lib/signing/contract";
import type { SigningBrand } from "@/lib/signing/brand";
import { captureKey, changeDrawing, emptySigningDraft, participantComplete } from "@/lib/signing/presentation";
import { SignaturePad } from "./SignaturePad";
import type { SigningClient } from "@/lib/customerJourney";
import { FinalizedContractDownload } from "./FinalizedContractDownload";
import { SigningPageLayout, SigningReviewLayout, type SigningPageFrame } from "./SigningReviewLayout";
/** Presentation props are not credentials. The route obtains current server
 * projections and verified PDF bytes; tests alone supply isolated fixtures. */
export type SigningPresentation = {
    status: "loading";
} | {
    status: "unavailable";
    reason: UnavailableReason;
} | {
    status: "review";
    manifest: SigningManifest;
    pdf: Blob;
    sha256: string;
    brand: SigningBrand;
    client: SigningClient;
} | {
    status: "handover";
    manifest: SigningManifest;
    brand: SigningBrand;
    client: SigningClient;
} | {
    status: "signed";
    proof: FinalizedProof;
    client: SigningClient;
    brand: SigningBrand;
};
function Unavailable({ reason }: {
    reason: UnavailableReason;
}) {
    const { t } = signingI18n(useI18n());
    const key = reason === "expired" ? "expired" : ["superseded", "invalidated"].includes(reason) ? "updated" :
        ["failed", "pdf_missing"].includes(reason) ? "failed" : "unavailable";
    return <div role="status" className="v9-signing-card border bg-muted p-6"><h2 className="text-xl font-semibold">{t("signing_unavailable")}</h2>
    {key !== "unavailable" && <p className="mt-3">{t(`signing_${key}`)}</p>}</div>;
}
export function SigningShell({ state }: {
    state: SigningPresentation;
}) {
    const { t, lang, withLang } = signingI18n(useI18n());
    // A one-shot UI preference owned by this shell/client, never used as authority.
    const continuation = useRef<{ client: SigningClient; digest: string }>();
    const [handoverBusy, setHandoverBusy] = useState(false);
    useEffect(() => {
        const clear = () => { continuation.current = undefined; };
        const visibility = () => { if (document.visibilityState === "hidden") clear(); };
        for (const event of ["focus", "pagehide", "pageshow"]) window.addEventListener(event, clear);
        document.addEventListener("visibilitychange", visibility);
        return () => {
            for (const event of ["focus", "pagehide", "pageshow"]) window.removeEventListener(event, clear);
            document.removeEventListener("visibilitychange", visibility);
        };
    }, []);
    useLayoutEffect(() => {
        if (state.status !== "loading" && state.status !== "handover") continuation.current = undefined;
        if (state.status === "handover" && continuation.current?.client !== state.client) continuation.current = undefined;
    }, [state]);
    const parsed = state.status === "review" || state.status === "handover" ? parseSigningManifest(state.manifest) : null;
    const valid = parsed && (state.status === "review" || state.status === "handover") && !!state.brand;
    const brand = state.status === "signed" || state.status === "handover" ? state.brand : valid && state.status === "review" ? state.brand : null;
    const header = <>
      {brand && <img src={brand.logo} alt={brand.name} className="v9-signing-logo h-16 max-w-[180px] object-contain"/>}
    </>;
    const support = brand && <a className="underline" href={`mailto:${brand.supportEmail}`}>{t("signing_support")}</a>;
    const legal = brand && <>
      <Link className="underline" to={withLang("/datenschutz")} target="_blank" rel="noopener noreferrer">{t("signing_privacy")}</Link>
      <Link className="underline" to={withLang("/impressum")} target="_blank" rel="noopener noreferrer">{t("signing_imprint")}</Link>
    </>;
    const page = { lang, style: brand?.tokens as CSSProperties, header, footer: <>{support}{legal}</> };
    const resume = valid && (state.status === "review" || state.status === "handover") &&
        continuation.current?.client === state.client;
    if (resume && state.status === "handover") {
        return <SigningReviewLayout page={{ ...page, footer: legal }} pdf={null} tools={null} ready={false}
          handoverOnly busy={handoverBusy} headingText={t("signing_takeOver")}
          details={<Takeover client={state.client} signerId={state.manifest.activeSignerId} onBusyChange={setHandoverBusy}/>}/>;
    }
    if (valid && state.status === "review") {
        return <Review key={JSON.stringify(state.manifest)} manifest={state.manifest} pdf={state.pdf} sha256={state.sha256}
          client={state.client} page={page} legal={legal} support={support}
          initialSigning={!!resume && continuation.current?.digest === state.sha256}
          onContinuation={() => { continuation.current = { client: state.client, digest: state.sha256 }; }}/>;
    }
    return <SigningPageLayout {...page}>
      <h1 className="v9-signing-heading">{t("signing_title")}</h1>
      {state.status === "loading" ? <p role="status" aria-busy="true">{t("signing_loading")}</p> :
            state.status === "unavailable" ? <Unavailable reason={state.reason}/> : state.status === "signed" ? <section><h2>{t("status_success_title")}</h2><FinalizedContractDownload client={state.client} proof={state.proof}/></section> : !valid ? <Unavailable reason="unauthorized"/> :
                <Takeover client={state.client} signerId={state.manifest.activeSignerId}/>}
    </SigningPageLayout>;
}

function Takeover({ client, signerId, onBusyChange }: {
    client: SigningClient;
    signerId: string;
    onBusyChange?: (busy: boolean) => void;
}) {
    const { t } = signingI18n(useI18n()), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), lock = useRef(false), controller = useRef(new AbortController());
    useEffect(() => { const owned = new AbortController(); controller.current = owned; return () => owned.abort(); }, []);
    useLayoutEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
    return <section className="space-y-4"><p>{t("signing_handover")}</p>{failed && <p role="alert">{t("signing_failed")}</p>}<Button className="v9-signing-action" disabled={busy} onClick={() => { if (lock.current)
        return; lock.current = true; setBusy(true); void client.handover(signerId, controller.current.signal).then(() => window.dispatchEvent(new Event("signing-context-changed"))).catch(() => { setFailed(true); lock.current = false; setBusy(false); }); }}>{t("signing_takeOver")}</Button></section>;
}
type PdfSize = { width: number; height: number };
type PdfViewProps = { pdf: Blob; sha256: string; zoom: number; title: string; loading: string; error: string; onStatus(ready: boolean): void; onFailure(): void };

/** Display-only PDF API: no scripting manager, annotation actions, external
 * document URL, storage locator or authority. Only verified private bytes. */
export function VerifiedPrivatePdfView({ pdf, sha256, zoom, title, loading, error, onStatus, onFailure }: PdfViewProps) {
    const root = useRef<HTMLDivElement>(null);
    const measuredWidth = useRef(0);
    const [loaded, setLoaded] = useState<{ source: Blob; sha256: string; doc: PDFDocumentProxy; sizes: PdfSize[] } | null>(null);
    const [width, setWidth] = useState(0), [scroll, setScroll] = useState(0), [failed, setFailed] = useState(false), [suspended, setSuspended] = useState(false);
    const [painted, setPainted] = useState<Set<string>>(() => new Set());
    const [stylesReady, setStylesReady] = useState(false);
    const release = useRef<(() => void) | null>(null);
    const source = loaded?.source === pdf && loaded.sha256 === sha256 ? loaded : null;
    const assetBase = `${import.meta.env.BASE_URL}assets/g2-pdf/6.5.438/`;
    const fail = useCallback(() => { release.current?.(); setFailed(true); onStatus(false); onFailure(); }, [onFailure, onStatus]);
    useEffect(() => {
        onStatus(false); setLoaded(null); setPainted(new Set()); setFailed(false);
        if (suspended) return;
        let cancelled = false, worker: PDFWorker | undefined, port: Worker | undefined;
        let task: ReturnType<typeof getDocument> | undefined;
        const dispose = () => {
            if (cancelled) return; cancelled = true; onStatus(false);
            const close = () => { worker?.destroy(); port?.terminate(); };
            if (task) void task.destroy().catch(() => {}).finally(close); else close();
        };
        release.current = dispose;
        void (async () => {
            if (!await verifyPrivatePdf(pdf, sha256)) throw new Error("Private PDF hash mismatch");
            if (cancelled) return;
            const data = new Uint8Array(await pdf.arrayBuffer());
            if (cancelled) return;
            port = new Worker(pdfWorkerUrl, { type: "module" }); worker = PDFWorker.create({ port });
            // Keep the historical eval-disable flag as defense in depth; the
            // locked display API has no viewer scripting manager at all.
            const options = { data, worker, isEvalSupported: false, enableXfa: false, useSystemFonts: false, stopAtErrors: true,
                cMapPacked: true, cMapUrl: assetBase + "cmaps/", standardFontDataUrl: assetBase + "standard_fonts/", wasmUrl: assetBase + "wasm/", iccUrl: assetBase + "iccs/" };
            task = getDocument(options);
            task.onPassword = () => { if (!cancelled) fail(); };
            const doc = await task.promise, sizes: PdfSize[] = [];
            for (let n = 1; n <= doc.numPages; n++) {
                const page = await doc.getPage(n); if (cancelled) return;
                const viewport = page.getViewport({ scale: 1 });
                if (![viewport.width, viewport.height].every(v => Number.isFinite(v) && v > 0)) throw new Error("Invalid PDF geometry");
                sizes.push({ width: viewport.width, height: viewport.height }); page.cleanup();
            }
            if (!cancelled && sizes.length) setLoaded({ source: pdf, sha256, doc, sizes });
        })().catch(() => { if (!cancelled) fail(); });
        return () => {
            dispose(); if (release.current === dispose) release.current = null;
        };
    }, [pdf, sha256, suspended, assetBase, fail, onStatus]);
    useEffect(() => {
        const element = root.current; if (!element) return;
        const measure = () => { const next = Math.max(0, element.clientWidth - 24); if (next !== measuredWidth.current) { measuredWidth.current = next; onStatus(false); setWidth(next); } };
        measure(); const observer = new ResizeObserver(measure); observer.observe(element);
        return () => observer.disconnect();
    }, [onStatus]);
    useEffect(() => {
        const pause = () => { setSuspended(true); onStatus(false); };
        const visibility = () => { if (document.visibilityState === "hidden") pause(); };
        window.addEventListener("pagehide", pause); document.addEventListener("visibilitychange", visibility);
        return () => { window.removeEventListener("pagehide", pause); document.removeEventListener("visibilitychange", visibility); };
    }, [onStatus]);
    const scale = width > 0 ? zoom / 100 : 0;
    const heights = source?.sizes.map(s => s.height * width / s.width * scale + 16) ?? [];
    let offset = 0, current = 0;
    for (let i = 0; i < heights.length; i++) { if (offset <= scroll) current = i; offset += heights[i]; }
    const visible = heights.map((_, i) => i).filter(i => Math.abs(i - current) <= 1);
    const token = `${width}:${zoom}`;
    const complete = useCallback((index: number, ready: boolean) => setPainted(old => {
        const key = `${index}:${token}`; if (old.has(key) === ready) return old;
        const next = new Set(old); if (ready) next.add(key); else next.delete(key); return next;
    }), [token]);
    const ready = !!source && width > 0 && stylesReady && !failed && !suspended && visible.every(i => painted.has(`${i}:${token}`));
    useEffect(() => { onStatus(ready); }, [ready, onStatus]);
    return <div ref={root} data-private-pdf title={title} role="region" aria-label={title} tabIndex={0} dir="ltr"
        aria-busy={!ready && !failed} className="v9-signing-pdf w-full h-[55vh] min-h-[300px] lg:h-[70vh] rounded-md border bg-muted overflow-auto"
        style={{ touchAction: "pan-x pan-y", overscrollBehavior: "contain" }}
        onScroll={e => { const top = e.currentTarget.scrollTop; let end = 0, next = 0; for (let i = 0; i < heights.length; i++) { if (end <= top) next = i; end += heights[i]; } if (next !== current) onStatus(false); setScroll(top); }}>
        <link rel="stylesheet" href={assetBase + "text-layer.css"} onLoad={() => setStylesReady(true)} onError={fail}/>
        {failed ? <p role="alert" className="p-4">{error}</p> : suspended ? <p role="status" className="p-4">{loading}</p> : <>
            {!ready && <p role="status" className="p-2 sticky top-0 z-10 bg-background">{loading}</p>}
            {source && width > 0 && source.sizes.map((size, index) => {
                const pageWidth = width * scale, pageHeight = size.height * pageWidth / size.width;
                return <div key={index} data-pdf-page={index + 1} role="group" aria-label={`${title} · ${index + 1} / ${source.sizes.length}`}
                    style={{ width: Math.max(width, pageWidth) + 24, height: pageHeight + 16, padding: "8px 12px", marginInline: "auto" }}>
                    {visible.includes(index) && <PrivatePdfPage key={`${index}:${token}`} doc={source.doc} index={index} width={pageWidth} onReady={complete} onFailure={fail}/>}
                </div>;
            })}
        </>}
    </div>;
}
function PrivatePdfPage({ doc, index, width, onReady, onFailure }: { doc: PDFDocumentProxy; index: number; width: number; onReady(index: number, ready: boolean): void; onFailure(): void }) {
    const canvas = useRef<HTMLCanvasElement>(null), layer = useRef<HTMLDivElement>(null);
    useEffect(() => {
        let cancelled = false, drawing: RenderTask | undefined, text: TextLayer | undefined;
        let page: Awaited<ReturnType<PDFDocumentProxy["getPage"]>> | undefined;
        const surface = canvas.current!, container = layer.current!;
        onReady(index, false);
        const job = (async () => {
            page = await doc.getPage(index + 1); if (cancelled) return;
            const original = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: width / original.width });
            // At most three mounted pages, <=4M pixels each even on HiDPI/zoom.
            const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (viewport.width * viewport.height)));
            surface.width = Math.ceil(viewport.width * density); surface.height = Math.ceil(viewport.height * density);
            surface.style.width = `${viewport.width}px`; surface.style.height = `${viewport.height}px`;
            container.parentElement!.style.width = `${viewport.width}px`; container.parentElement!.style.height = `${viewport.height}px`;
            container.style.setProperty("--total-scale-factor", String(viewport.scale * page.userUnit));
            drawing = page.render({ canvas: surface, viewport, transform: [density, 0, 0, density, 0, 0], background: "#ffffff" });
            await drawing.promise; if (cancelled) return;
            const content = await page.getTextContent(); if (cancelled) return;
            text = new TextLayer({ textContentSource: content, container, viewport }); await text.render();
            if (!cancelled) onReady(index, true);
        })();
        void job.catch(() => { if (!cancelled) onFailure(); });
        return () => {
            cancelled = true; onReady(index, false); drawing?.cancel(); text?.cancel(); container.replaceChildren(); surface.width = surface.height = 0;
            void job.catch(() => {}).finally(() => page?.cleanup());
        };
    }, [doc, index, width, onReady, onFailure]);
    return <div className="relative bg-white" data-pdf-surface><canvas ref={canvas} aria-hidden="true"/><div ref={layer} className="textLayer" dir="ltr" translate="no"/></div>;
}
function Review({ manifest, pdf, sha256, client, page, legal, support, initialSigning, onContinuation }: {
    manifest: SigningManifest;
    pdf: Blob;
    sha256: string;
    client: SigningClient;
    page: SigningPageFrame;
    legal: ReactNode;
    support: ReactNode;
    initialSigning: boolean;
    onContinuation: () => void;
}) {
    const { t } = signingI18n(useI18n());
    const [resumeDigest] = useState(initialSigning ? sha256 : undefined);
    const [view] = useState<SigningManifest>(manifest), [privateDocument, setPrivateDocument] = useState<{ pdf: Blob; sha256: string; url: string } | null>(null), [draft, setDraft] = useState(emptySigningDraft), [busy, setBusy] = useState(false), [failure, setFailure] = useState(false), [handover, setHandover] = useState<string | null>(null), [proof, setProof] = useState<FinalizedProof | null>(null), [zoom, setZoom] = useState(100);
    const document = privateDocument?.pdf === pdf && privateDocument.sha256 === sha256 ? privateDocument.url : null;
    const [pdfReady, setPdfReady] = useState(false), [pdfError, setPdfError] = useState(false);
    const pdfFailure = useCallback(() => { setPdfReady(false); setPdfError(true); setDraft(emptySigningDraft()); }, []);
    const finalizing = useRef(false);
    const lock = useRef(false), alive = useRef(true), controller = useRef(new AbortController()), reviewId = useId();
    useEffect(() => { alive.current = true; setPdfReady(false); setPdfError(false); setDraft(emptySigningDraft()); let cancelled = false; const ownedController = new AbortController(); controller.current = ownedController; let url: string | null = null; void verifyPrivatePdf(pdf, sha256).then(ok => { if (cancelled || !alive.current)
        return; if (!ok) {
        setFailure(true);
        return;
    } url = URL.createObjectURL(pdf); setPrivateDocument({ pdf, sha256, url }); }); const withdraw = () => { cancelled = true; alive.current = false; ownedController.abort(); if (url) { URL.revokeObjectURL(url); url = null; } setPrivateDocument(null); setPdfReady(false); setDraft(emptySigningDraft()); };
    const visibility = () => { if (window.document.visibilityState === "hidden") withdraw(); };
    window.addEventListener("pagehide", withdraw); window.document.addEventListener("visibilitychange", visibility);
    return () => { window.removeEventListener("pagehide", withdraw); window.document.removeEventListener("visibilitychange", visibility); cancelled = true; alive.current = false; ownedController.abort(); if (url) URL.revokeObjectURL(url); }; }, [pdf, sha256]);
    // Every focus/resume forces a fresh server read and private review via the route.
    const groups = view.slots.filter((s, i, a) => a.findIndex(x => captureKey(x) === captureKey(s)) === i);
    const person = view.signers.find(p => p.id === view.activeSignerId)!;
    async function run(work: () => Promise<void>) { if (lock.current)
        return; lock.current = true; setBusy(true); try {
        await work();
        if (alive.current) setFailure(false);
    }
    catch {
        if (alive.current)
            setFailure(true);
    }
    finally {
        lock.current = false;
        if (alive.current)
            setBusy(false);
    } }
    async function refresh() { if (finalizing.current) { const original = await client.finalize(controller.current.signal); if (alive.current) setProof(original); return; } await client.retryPending(controller.current.signal); const next = await client.load(controller.current.signal); if (!alive.current)
        return; if (next.status === "signed") {
        setProof(next.proof);
        return;
    } setDraft(emptySigningDraft()); window.dispatchEvent(new Event("signing-context-changed")); }
    const statusPage = (content: ReactNode) => <SigningPageLayout {...page}>
      <h1 className="v9-signing-heading">{t("signing_title")}</h1>
      {content}
    </SigningPageLayout>;
    if (proof)
        return statusPage(<section><h2>{t("status_success_title")}</h2><FinalizedContractDownload client={client} proof={proof}/></section>);
    if (failure) return statusPage(<div role="alert"><p>{t("signing_failed")}</p><Button disabled={busy} onClick={() => void run(refresh)}>{t("signing_retry")}</Button></div>);
    if (!document) return statusPage(<p role="status">{t("signing_loading")}</p>);
    const roles = <div className="v9-signing-roles">{view.signers.map(p => <Button key={p.id} disabled={busy} variant="outline" className="v9-survey-card-choice" onClick={() => setHandover(p.id)}>{p.displayName} · {p.roles.map(r => t(`signing_${r}`)).join(" / ")}</Button>)}</div>;
    const multipleSigners = view.signers.length > 1;
    const accountHolder = groups.length ? groups.every(group => group.role === "account_holder") : !person.roles.includes("customer");
    const handoverShown = !!handover || !!view.requiresHandover;
    const headingText = handoverShown ? t("signing_takeOver") : t(accountHolder ? "signing_account_holder" : "signing_contract_holder");
    const takeover = handoverShown && <section role="status" className="v9-signing-handover"><p>{t("signing_handover")}</p>{roles}<Button className="v9-signing-action" disabled={busy} onClick={() => void run(async () => { await client.handover(handover ?? view.activeSignerId, controller.current.signal); window.dispatchEvent(new Event("signing-context-changed")); })}>{t("signing_takeOver")}</Button>{support}</section>;
    return <SigningReviewLayout page={{ ...page, footer: legal }} busy={busy} ready={pdfReady}
      blocked={pdfError} initialSigning={handoverShown || resumeDigest === sha256} headingText={headingText}
      guideHelp={<details className="v9-signing-guide-help">
        <summary>{t("signing_support")}</summary>
        <p>{t("signing_original")}</p>
        <p>{t("signing_captureHelp")}</p>
        {support}
      </details>}
      notice={<>
        {pdfError && takeover}
        {view.effectMode === "TEST_ONLY" && <p className="v9-signing-test-notice">DEMO / TEST_ONLY</p>}
        {pdfError && <div className="v9-signing-pdf-error">
          <p>{t("signing_pdfProblem")}</p>
          <a href={document} target="_blank" rel="noopener noreferrer" className="underline">{t("signing_openPdf")}</a>
          {support}
        </div>}
      </>}
      tools={<div className="v9-signing-document-tools flex items-center"><Button variant="outline" disabled={zoom === 50} aria-label={t("signing_zoomOut")} onClick={() => { setPdfReady(false); setZoom(v => Math.max(50, v - 25)); }}>−</Button><output>{zoom}%</output><Button variant="outline" disabled={zoom === 200} aria-label={t("signing_zoomIn")} onClick={() => { setPdfReady(false); setZoom(v => Math.min(200, v + 25)); }}>+</Button></div>}
      pdf={<VerifiedPrivatePdfView pdf={pdf} sha256={sha256} zoom={zoom} title={t("signing_document")} loading={t("signing_loading")} error={t("signing_failed")} onStatus={setPdfReady} onFailure={pdfFailure}/>}
      details={handoverShown ? takeover : <>
     {multipleSigners && <h2 className="text-base font-semibold">{person.displayName}</h2>}
     {multipleSigners && roles}
     <label htmlFor={reviewId} className="v9-survey-consent"><input id={reviewId} type="checkbox" disabled={busy || !pdfReady || pdfError} checked={draft.reviewed[person.id] === true} onChange={e => setDraft(d => ({ ...d, reviewed: { [person.id]: e.target.checked } }))}/>{t("signing_review")}</label>
     <fieldset className="v9-signing-declarations" disabled={busy}><legend className="sr-only">{t("signing_declarations")}</legend>{view.confirmations.map(d => <label key={d.key} className="v9-survey-consent"><input type="checkbox" checked={draft.confirmations[d.key] === true} onChange={e => setDraft(old => ({ ...old, confirmations: { ...old.confirmations, [d.key]: e.target.checked } }))}/><span dir="auto" translate="no" className="min-w-0 break-words">{d.text}<small className="block">{t(d.required ? "signing_required" : "signing_optional")}</small></span></label>)}</fieldset>
     {groups.map(g => <fieldset key={captureKey(g)} className="space-y-3 min-w-0" disabled={busy}><legend className={groups.length > 1 ? undefined : "sr-only"}>{t("signing_signature")} · {t(`signing_${g.role}`)}</legend><SignaturePad disabled={busy} label={`${t("signing_signature")} · ${person.displayName} · ${t(`signing_${g.role}`)}`} strokes={draft.strokes[captureKey(g)] ?? []} onChange={v => setDraft(d => changeDrawing(view, d, captureKey(g), v))}/></fieldset>)}
     {groups.length > 0 && <Button className="v9-survey-action w-full" disabled={busy || !pdfReady || pdfError || !participantComplete(view, draft, person.id) || failure} onClick={() => void run(async () => {
                    for (const g of groups) {
                        const next = await client.capture({ slotIds: view.slots.filter(s => captureKey(s) === captureKey(g)).map(s => s.id), drawing: { width: 600, height: 200, strokes: draft.strokes[captureKey(g)] }, reviewedPdfSha256: sha256, reviewed: true, confirmations: draft.confirmations }, controller.current.signal);
                        if (next.status === "signed") {
                            setProof(next.proof);
                            return;
                        }
                        if (alive.current && g === groups.at(-1)) {
                            const confirmed = parseSigningManifest(next.manifest);
                            if (confirmed?.sessionId === view.sessionId &&
                                (confirmed.activeSignerId !== view.activeSignerId || confirmed.requiresHandover)) onContinuation();
                        }
                    }
                    window.dispatchEvent(new Event("signing-context-changed"));
                })}>{t("signing_open_guide")}</Button>}
     {groups.length === 0 && <Button className="v9-survey-action w-full" disabled={busy || !pdfReady || pdfError || failure} onClick={() => void run(async () => { finalizing.current = true;
                                    const p = await client.finalize(controller.current.signal); if (alive.current)
            setProof(p); })}>{t("signing_title")}</Button>}
    </>}/>;
}
