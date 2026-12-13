import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { I18nProvider, LANGUAGES } from "@/lib/i18n";
import { WebsiteConfigProvider } from "@/lib/websiteConfig";
import { SigningShell, VerifiedPrivatePdfView, type SigningPresentation } from "./SigningShell";
import { Blob as NodeBlob } from "node:buffer";
import { resolveSigningBrand, signingLocations } from "@/lib/signing/brand";
import { signingFixture, signingBrandFixture, fixtureHash } from "@/test/signingFixtures";
import * as contract from "@/lib/signing/contract";
import type { SigningClient } from "@/lib/customerJourney";
import Signing from "@/pages/Signing";
import { signingTranslations } from "@/lib/signing/i18n";
const pdfRuntime = vi.hoisted(() => ({ fail: false, delay: false, styleFailure: false, resolves: [] as (() => void)[], observers: [] as (() => void)[], closed: vi.fn(async () => {}), workerClosed: vi.fn(), renders: vi.fn(), calls: vi.fn() }));
vi.mock("pdfjs-dist", () => ({
    PDFWorker: class { static create() { return { destroy: pdfRuntime.workerClosed }; } destroy = pdfRuntime.workerClosed; },
    getDocument: (...args: unknown[]) => {
        pdfRuntime.calls(...args);
        return { destroy: pdfRuntime.closed, promise: Promise.resolve({ numPages: 8, getPage: async (n: number) => ({
            userUnit: 1, cleanup: vi.fn(), getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale, scale }),
            getTextContent: async () => ({ items: [{ str: `PRIVATE PAGE ${n}` }] }),
            render: () => { pdfRuntime.renders(n); return { cancel: vi.fn(), promise: pdfRuntime.fail ? Promise.reject(Error("render failed")) : pdfRuntime.delay ? new Promise<void>(resolve => pdfRuntime.resolves.push(resolve)) : Promise.resolve() }; },
        }) }) };
    },
    TextLayer: class { container: HTMLElement; text: string; constructor(p: { container: HTMLElement; textContentSource: { items: { str: string }[] } }) { this.container = p.container; this.text = p.textContentSource.items[0].str; } render() { this.container.textContent = this.text; return Promise.resolve(); } cancel() {} },
}));
beforeEach(() => {
    Object.assign(pdfRuntime, { fail: false, delay: false, styleFailure: false, resolves: [], observers: [] });
    pdfRuntime.closed.mockClear(); pdfRuntime.workerClosed.mockClear(); pdfRuntime.renders.mockClear(); pdfRuntime.calls.mockClear();
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('Worker', class { terminate = vi.fn(); });
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(600);
    globalThis.ResizeObserver = class {
        constructor(readonly callback: () => void) { pdfRuntime.observers.push(callback); }
        observe() { queueMicrotask(() => { this.callback(); document.querySelectorAll('link[href$="text-layer.css"]').forEach(link => link.dispatchEvent(new Event(pdfRuntime.styleFailure ? 'error' : 'load'))); }); }
        disconnect() {}
        unobserve() {}
    } as unknown as typeof ResizeObserver;
});
afterEach(() => vi.unstubAllGlobals());
// jsdom does not implement the modal top layer or dispatch cancel for Escape.
beforeEach(() => {
    Object.defineProperties(HTMLDialogElement.prototype, {
        showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
        close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
    });
});
const seenDocuments = new WeakSet<HTMLElement>();
async function pdfReady(title = 'Vertragsdokument', continueGuide = true, lang: (typeof LANGUAGES)[number]['code'] = 'de') {
    const pdf = await waitFor(() => {
        const element = screen.getByTitle(title);
        expect(element).toHaveAttribute('aria-busy', 'false');
        return element;
    });
    if (seenDocuments.has(pdf)) return;
    seenDocuments.add(pdf);
    if (continueGuide) {
        fireEvent.click(await screen.findByRole('button', { name: signingTranslations[lang].signing_guide_review }));
        fireEvent.click(screen.getByRole('button', { name: signingTranslations[lang].signing_confirm_and_sign }));
    }
}
const cancelDialog = (dialog: HTMLElement) => fireEvent(dialog, new Event('cancel', { bubbles: true, cancelable: true }));
let verify = vi.spyOn(contract, 'verifyPrivatePdf');
function Wrapper({ children, lang = 'de', query = '' }: {
    children: React.ReactNode;
    lang?: string;
    query?: string;
}) { return <MemoryRouter initialEntries={[`/signing?lang=${lang}${query}`]}><WebsiteConfigProvider><I18nProvider>{children}</I18nProvider></WebsiteConfigProvider></MemoryRouter>; }
function review() { const client = { capture: vi.fn(async () => ({ status: 'session', manifest: signingFixture() })), handover: vi.fn(async () => ({ status: 'session', manifest: signingFixture() })), finalize: vi.fn(async () => { throw Error('unsigned'); }) } as unknown as SigningClient; return { status: 'review' as const, manifest: signingFixture(), pdf: new Blob(['TEST_ONLY'], { type: 'application/pdf' }), sha256: fixtureHash, brand: resolveSigningBrand('demo', signingBrandFixture('demo'), signingLocations.demo)!, client }; }
beforeEach(() => { vi.stubEnv('VITE_LOCATION_ID', ''); vi.stubEnv('VITE_SUPABASE_ANON_KEY', ''); vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', ''); vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('No external network')); verify = vi.spyOn(contract, 'verifyPrivatePdf').mockResolvedValue(true); Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:test-only') }); Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function draw(startTime = 100) { const svg = screen.getByRole('img', { name: /Persönliche Unterschrift/ }) as unknown as SVGSVGElement; vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 200 } as DOMRect); for (const [type, x, time] of [['pointerdown', 20, startTime], ['pointermove', 180, startTime + 40], ['pointerup', 180, startTime + 60]] as const) {
    const e = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 50 });
    Object.defineProperties(e, { pointerId: { value: 1 }, timeStamp: { value: time } });
    fireEvent(svg, e);
} }
describe('existing PR180 layout on actual protocol', () => {
    it('guides review and preserves the same PDF, drawing clock and consent across closing and reopening', async () => {
        const s = review();
        render(<Wrapper><SigningShell state={s}/></Wrapper>);
        expect(screen.queryByRole('dialog')).toBeNull();
        await pdfReady('Vertragsdokument', false);
        const pdf = screen.getByTitle('Vertragsdokument');
        pdf.scrollTop = 73;
        const dialog = await screen.findByRole('dialog', { name: 'Dein Vertrag ist bereit' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(screen.getByRole('heading', { name: 'Dein Vertrag ist bereit' })).toHaveFocus();
        const primary = screen.getByRole('button', { name: 'Vertrag prüfen' });
        expect(dialog).toHaveAccessibleDescription('Nur noch zwei einfache Schritte.');
        expect(within(dialog).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Vertrag prüfen', 'Bestätigen und unterschreiben']);
        expect(screen.queryByRole('combobox')).toBeNull();
        fireEvent.click(primary);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('heading', { name: 'Vertragsdokument' })).toHaveFocus();
        const trigger = screen.getByRole('button', { name: 'Bestätigen & Unterschreiben' });
        expect(trigger.closest('header')).toBeNull();
        expect(document.querySelector('.v9-signing-viewer-header')?.textContent).toBe('−100%+');
        fireEvent.click(trigger);
        expect(screen.getByRole('dialog', { name: 'Vertragsinhaber' })).toBe(dialog);
        const reviewBox = screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.');
        const consentBox = screen.getByLabelText(/TEST_ONLY · not an approved/);
        expect(reviewBox).not.toBeChecked();
        expect(consentBox).not.toBeChecked();
        draw();
        fireEvent.click(reviewBox);
        fireEvent.click(consentBox);
        const pad = screen.getByRole('img', { name: /Persönliche Unterschrift/ });

        cancelDialog(dialog);
        expect(trigger).toHaveFocus();
        expect(dialog).not.toHaveAttribute('open');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByTitle('Vertragsdokument')).toBe(pdf);
        expect(pdf.scrollTop).toBe(73);
        expect(pdfRuntime.calls).toHaveBeenCalledTimes(1);

        const help = screen.getByRole('button', { name: 'Hilfe' });
        fireEvent.click(help);
        expect(screen.getByRole('dialog', { name: 'Dein Vertrag ist bereit' })).toBe(dialog);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Vertrag prüfen' }));
        expect(help).toHaveFocus();
        expect(pdf.scrollTop).toBe(73);
        fireEvent.click(trigger);
        expect(screen.getByRole('dialog', { name: 'Vertragsinhaber' })).toBe(dialog);
        expect(screen.getByRole('img', { name: /Persönliche Unterschrift/ })).toBe(pad);
        expect(reviewBox).toBeChecked();
        expect(consentBox).toBeChecked();
        draw(200);
        expect(pad.querySelectorAll('polyline')).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: 'Dialog schließen' }));
        expect(trigger).toHaveFocus();
        expect(s.client.capture).not.toHaveBeenCalled();
        expect(s.client.handover).not.toHaveBeenCalled();
        expect(s.client.finalize).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: signingTranslations.de.signing_zoomIn }));
        await pdfReady();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByTitle('Vertragsdokument')).toBe(pdf);
    });
    it('does not expose a language picker in loading, error or handover', () => {
        const first = review();
        const { rerender } = render(<Wrapper><SigningShell state={{ status: 'loading' }}/></Wrapper>);
        expect(screen.queryByRole('combobox')).toBeNull();
        rerender(<Wrapper><SigningShell state={{ status: 'unavailable', reason: 'failed' }}/></Wrapper>);
        expect(screen.queryByRole('combobox')).toBeNull();
        first.manifest.requiresHandover = true;
        first.manifest.slots = [];
        rerender(<Wrapper><SigningShell state={{ status: 'handover', manifest: first.manifest, brand: first.brand, client: first.client }}/></Wrapper>);
        expect(screen.getByRole('button', { name: 'Gerät übernehmen' })).toBeEnabled();
        expect(screen.queryByRole('combobox')).toBeNull();
    });
    it.each([
        { key: 'oecher', lang: 'de', origin: 'https://oecher.example.test' },
        { key: 'tarivia', lang: 'ar', origin: 'https://tarivia.example.test' },
    ] as const)('opens both legal paths in a separate tab on the $key website in $lang', async ({ key, lang, origin }) => {
        const state = review();
        state.brand = resolveSigningBrand(key, signingBrandFixture(key), signingLocations[key])!;
        expect(state.brand.key).toBe(key);
        const query = '&sessionId=synthetic&token=synthetic&orderId=synthetic&location_id=foreign';
        render(<Wrapper lang={lang} query={query}><SigningShell state={state}/></Wrapper>);
        await pdfReady(signingTranslations[lang].signing_document, false, lang);
        fireEvent.click(await screen.findByRole('button', { name: signingTranslations[lang].signing_guide_review }));
        const contractPage = new URL(`/signing?lang=${lang}${query}`, origin);
        for (const [label, path] of [
            [signingTranslations[lang].signing_privacy, '/datenschutz'],
            [signingTranslations[lang].signing_imprint, '/impressum'],
        ]) {
            const link = screen.getByRole('link', { name: label });
            const href = `${path}?lang=${lang}`;
            expect(link).toHaveAttribute('href', href);
            expect(link).toHaveAttribute('target', '_blank');
            expect(link).toHaveAttribute('rel', 'noopener noreferrer');
            expect(new URL(link.getAttribute('href')!, contractPage).href).toBe(origin + href);
        }
        expect(state.client.capture).not.toHaveBeenCalled();
        expect(state.client.handover).not.toHaveBeenCalled();
        expect(state.client.finalize).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });
    it('dismisses only the guide on a deliberate backdrop click', async () => {
        render(<Wrapper><SigningShell state={review()}/></Wrapper>);
        await pdfReady('Vertragsdokument', false);
        const dialog = screen.getByRole('dialog');
        vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({ left: 20, right: 180, top: 20, bottom: 180 } as DOMRect);
        const pointer = (kind: string, target: HTMLElement, x: number) => fireEvent(target,
            Object.assign(new MouseEvent(kind, { bubbles: true, button: 0, clientX: x, clientY: 10 }), { pointerId: 1 }));
        pointer('pointerdown', dialog, 60);
        pointer('pointerup', dialog, 5);
        fireEvent.click(dialog, { clientX: 5, clientY: 10 });
        expect(dialog).toHaveAttribute('open');
        fireEvent.click(within(dialog).getByRole('heading', { name: 'Dein Vertrag ist bereit' }));
        expect(dialog).toHaveAttribute('open');
        pointer('pointerdown', dialog, 5);
        pointer('pointerup', dialog, 5);
        fireEvent.click(dialog, { clientX: 5, clientY: 10 });
        expect(dialog).not.toHaveAttribute('open');
        fireEvent.click(screen.getByRole('button', { name: 'Bestätigen & Unterschreiben' }));
        pointer('pointerdown', dialog, 5);
        pointer('pointerup', dialog, 5);
        fireEvent.click(dialog, { clientX: 5, clientY: 10 });
        expect(dialog).toHaveAttribute('open');
    });

    it('reopens the visual dialog only after confirmed capture, explicit takeover and the next verified paint', async () => {
        const first = review();
        const holder = first.manifest.signers[1];
        const waiting = { ...first.manifest, activeSignerId: holder.id, slots: [], requiresHandover: true, revision: 3 };
        const second: SigningPresentation = {
            ...first, pdf: new Blob(['TEST_ONLY'], { type: 'application/pdf' }),
            manifest: { ...waiting, requiresHandover: false, revision: 4,
                slots: [{ id: 'signature.sepa', participantId: holder.id, role: 'account_holder', artifactReuse: 'forbidden' }],
                confirmations: [{ key: 'confirmation.sepa', purpose: 'SEPA', required: true, text: 'Synthetisches SEPA-Mandat', textHash: fixtureHash }],
            },
        };
        let resolve!: (value: Awaited<ReturnType<SigningClient['capture']>>) => void;
        vi.mocked(first.client.capture).mockReturnValueOnce(new Promise(result => { resolve = result; }));
        const { rerender } = render(<Wrapper><SigningShell state={first}/></Wrapper>);
        await pdfReady();
        draw();
        fireEvent.click(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.'));
        fireEvent.click(screen.getByLabelText(first.manifest.confirmations[0].text, { exact: false }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Unterschreiben' }));
        expect(screen.getByRole('dialog', { name: 'Vertragsinhaber' })).toBeInTheDocument();
        expect(first.client.handover).not.toHaveBeenCalled();
        const refreshed = vi.fn();
        window.addEventListener('signing-context-changed', refreshed);
        resolve({ status: 'session', manifest: waiting });
        await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
        rerender(<Wrapper><SigningShell state={{ status: 'loading' }}/></Wrapper>);
        rerender(<Wrapper><SigningShell state={{ status: 'handover', manifest: waiting, brand: first.brand, client: first.client }}/></Wrapper>);
        const takeover = await screen.findByRole('dialog', { name: 'Gerät übernehmen' });
        expect(screen.queryByTitle('Vertragsdokument')).toBeNull();
        expect(screen.queryByRole('img', { name: /Persönliche Unterschrift/ })).toBeNull();
        fireEvent.click(within(takeover).getByRole('button', { name: 'Gerät übernehmen' }));
        await waitFor(() => expect(first.client.handover).toHaveBeenCalledExactlyOnceWith(holder.id, expect.any(AbortSignal)));
        rerender(<Wrapper><SigningShell state={{ status: 'loading' }}/></Wrapper>);
        rerender(<Wrapper><SigningShell state={second}/></Wrapper>);
        const signedAsHolder = await screen.findByRole('dialog', { name: 'Kontoinhaber' });
        expect(within(signedAsHolder).getByLabelText(/Synthetisches SEPA-Mandat/)).not.toBeChecked();
        expect(within(signedAsHolder).getByLabelText('Ich habe das angezeigte Dokument geprüft.')).not.toBeChecked();
        expect(within(signedAsHolder).getByRole('img', { name: /TEST PERSON B/ }).querySelector('polyline')).toBeNull();
        expect(within(signedAsHolder).getByRole('button', { name: 'Unterschreiben' })).toBeDisabled();
        expect(first.client.capture).toHaveBeenCalledTimes(1);
        expect(first.client.finalize).not.toHaveBeenCalled();
        window.removeEventListener('signing-context-changed', refreshed);
    });

    it('does not request continuation after capture fails', async () => {
        const s = review();
        vi.mocked(s.client.capture).mockRejectedValueOnce(new Error('capture rejected'));
        render(<Wrapper><SigningShell state={s}/></Wrapper>);
        await pdfReady();
        draw();
        fireEvent.click(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.'));
        fireEvent.click(screen.getByLabelText(/TEST_ONLY · not an approved/));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Unterschreiben' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Die Sitzung oder das Dokument konnte nicht geladen werden.');
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(s.client.handover).not.toHaveBeenCalled();
        expect(s.client.finalize).not.toHaveBeenCalled();
    });

    it.each(LANGUAGES.map(l => l.code))('preserves %s translations and RTL without translating legal declaration text', async (lang) => { const s = review(); const { container } = render(<Wrapper lang={lang}><SigningShell state={s}/></Wrapper>); await pdfReady(signingTranslations[lang].signing_document, true, lang); expect(container.querySelector('[data-signing-shell]')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr'); expect(screen.getByText(s.manifest.confirmations[0].text)).toHaveAttribute('translate', 'no'); expect(Object.values(signingTranslations[lang]).every(v => typeof v === 'string' && !!v.trim())).toBe(true); expect(screen.queryByText('signing_retry')).not.toBeInTheDocument(); });
    it('same-participant slots share drawing only under exact policy, with separate role-level declarations', async () => { const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady(); expect(screen.getAllByRole('img', { name: /Persönliche Unterschrift/ })).toHaveLength(1); expect(screen.getAllByText(s.manifest.confirmations[0].text)).toHaveLength(1); const button = within(screen.getByRole('dialog')).getByRole('button', { name: 'Unterschreiben' }); expect(button).toBeDisabled(); draw(); fireEvent.click(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')); fireEvent.click(screen.getByLabelText(/TEST_ONLY · not an approved/)); expect(button).toBeEnabled(); fireEvent.click(button); fireEvent.click(button); await waitFor(() => expect(s.client.capture).toHaveBeenCalledTimes(1)); const input = vi.mocked(s.client.capture).mock.calls[0][0]; expect(input.slotIds).toEqual(s.manifest.slots.map(s => s.id)); expect(input).toMatchObject({ reviewed: true, reviewedPdfSha256: fixtureHash, confirmations: { 'confirmation.terms': true } }); expect(input.drawing.strokes[0][0]).toMatchObject({ t: 0 }); expect(screen.queryByText('Dein Auftrag ist eingegangen')).not.toBeInTheDocument(); });
    it('forbidden reuse remains separate drawing surfaces and drawing edits clear active confirmations', async () => { const s = review(); s.manifest.slots[1].artifactReuse = 'forbidden'; render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady(); expect(screen.getAllByRole('img', { name: /Persönliche Unterschrift/ })).toHaveLength(2); fireEvent.click(screen.getByLabelText(/TEST_ONLY · not an approved/)); fireEvent.click(screen.getAllByRole('button', { name: 'Unterschrift löschen' })[0]); expect(screen.getByLabelText(/TEST_ONLY · not an approved/)).not.toBeChecked(); });
    it('explicit takeover never changes people only in local React state or retains their review', async () => { const s = review(); const changed = vi.fn(); window.addEventListener('signing-context-changed', changed); render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady(); fireEvent.click(screen.getByRole('button', { name: /TEST PERSON B/ })); expect(s.client.handover).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole('button', { name: 'Gerät übernehmen' })); await waitFor(() => expect(s.client.handover).toHaveBeenCalledWith(s.manifest.signers[1].id, expect.any(AbortSignal))); expect(changed).toHaveBeenCalledTimes(1); window.removeEventListener('signing-context-changed', changed); });
    it('resume requires takeover before exposing any PDF or signature surface', async () => { const s = review(); s.manifest.requiresHandover = true; s.manifest.slots = []; render(<Wrapper><SigningShell state={{ status: 'handover', manifest: s.manifest, client: s.client, brand: s.brand }}/></Wrapper>); expect(screen.queryByRole('dialog')).toBeNull(); expect(screen.queryByTitle('Vertragsdokument')).toBeNull(); expect(screen.queryByRole('img', { name: /Persönliche Unterschrift/ })).toBeNull(); fireEvent.click(screen.getByRole('button', { name: 'Gerät übernehmen' })); await waitFor(() => expect(s.client.handover).toHaveBeenCalledTimes(1)); });
    it('invalid bytes and forged slot projections do not expose capture', async () => { verify.mockResolvedValue(false); const s = review(); const { unmount } = render(<Wrapper><SigningShell state={s}/></Wrapper>); await screen.findByText('Die Sitzung oder das Dokument konnte nicht geladen werden.'); expect(screen.queryByTitle('Vertragsdokument')).toBeNull(); unmount(); s.manifest.slots[0].participantId = s.manifest.signers[1].id; render(<Wrapper><SigningShell state={s}/></Wrapper>); expect(screen.queryByRole('img', { name: /Persönliche Unterschrift/ })).toBeNull(); });
    it('public route and thank-you selectors cannot manufacture proof or choose another Location', async () => { render(<Wrapper query='&sessionId=10000000-0000-4000-8000-000000000001&location_id=foreign&receiptId=fake'><Signing /></Wrapper>); expect(fetch).not.toHaveBeenCalled(); expect(screen.queryByTitle('Vertragsdokument')).toBeNull(); });
});

it('retries original finalization after an uncertain response and displays success only after confirmed proof',async()=>{const s=review();s.manifest.slots=[];vi.mocked(s.client.finalize).mockRejectedValueOnce(Error('lost claim response')).mockResolvedValueOnce({state:'SIGNED',finalized:true,downloadAvailable:true,sha256:fixtureHash,effectMode:'TEST_ONLY'});render(<Wrapper><SigningShell state={s}/></Wrapper>);await pdfReady();fireEvent.click(screen.getByRole('button',{name:'Vertrag prüfen und unterschreiben'}));await screen.findByRole('alert');expect(s.client.finalize).toHaveBeenCalledTimes(1);fireEvent.click(screen.getByRole('button',{name:'Erneut versuchen'}));await waitFor(()=>expect(s.client.finalize).toHaveBeenCalledTimes(2));await screen.findByRole('button',{name:'Unterschriebenen Vertrag herunterladen'});expect(screen.queryByRole('combobox')).toBeNull();});

describe('private PDF rendering boundary', () => {
    it('does not parse bytes before their SHA is verified', async () => {
        verify.mockResolvedValue(false); const ready = vi.fn(), failed = vi.fn();
        render(<VerifiedPrivatePdfView pdf={new Blob(['corrupt'])} sha256={fixtureHash} zoom={100} title="Private PDF" loading="Loading" error="Unavailable" onStatus={ready} onFailure={failed}/>);
        await waitFor(() => expect(failed).toHaveBeenCalledTimes(1)); expect(pdfRuntime.calls).not.toHaveBeenCalled(); expect(ready).not.toHaveBeenCalledWith(true);
    });
    it('keeps review/capture disabled until canvas AND text rendering finish', async () => {
        pdfRuntime.delay = true; const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>);
        await waitFor(() => expect(pdfRuntime.resolves.length).toBe(2));
        expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Bestätigen & Unterschreiben' })).toBeNull();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByText('Unterschreiben', { selector: 'dialog button' })).toBeDisabled();
        for (const resolve of pdfRuntime.resolves) resolve(); await pdfReady();
        expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeEnabled();
        expect(screen.getByTitle('Vertragsdokument').querySelector('.textLayer')).toHaveTextContent('PRIVATE PAGE 1');
    });
    it.each(['render', 'stylesheet'])('a %s failure blocks signing but preserves the verified original link', async kind => {
        pdfRuntime.fail = kind === 'render'; pdfRuntime.styleFailure = kind === 'stylesheet'; const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>);
        await screen.findByRole('alert'); expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeDisabled();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Bestätigen & Unterschreiben' })).toBeNull();
        expect(screen.getByText('Unterschreiben', { selector: 'dialog button' })).toBeDisabled();
        expect(screen.getByRole('link', { name: 'PDF separat öffnen' })).toHaveAttribute('href', 'blob:test-only'); expect(s.client.capture).not.toHaveBeenCalled();
    });
    it('bounds mounted pages, removes old text, and does not lose readiness on an unchanged resize', async () => {
        const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady(); cancelDialog(screen.getByRole('dialog')); const region = screen.getByTitle('Vertragsdokument');
        expect(region.querySelectorAll('canvas')).toHaveLength(2); fireEvent.scroll(region, { target: { scrollTop: 1700 } }); await pdfReady();
        expect(region.querySelectorAll('canvas').length).toBeLessThanOrEqual(3); expect(region).not.toHaveTextContent('PRIVATE PAGE 1');
        pdfRuntime.observers.forEach(fn => fn()); expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeEnabled();
        fireEvent.scroll(region, { target: { scrollTop: 1705 } }); await pdfReady();
        expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeEnabled();
    });
    it('cancels a late render on unmount and releases private text/worker resources', async () => {
        pdfRuntime.delay = true; const ready = vi.fn(), failed = vi.fn();
        const { unmount } = render(<VerifiedPrivatePdfView pdf={new Blob(['TEST_ONLY'])} sha256={fixtureHash} zoom={100} title="Private PDF" loading="Loading" error="Unavailable" onStatus={ready} onFailure={failed}/>);
        await waitFor(() => expect(pdfRuntime.resolves.length).toBe(2)); const surfaces = [...document.querySelectorAll('canvas')];
        unmount(); pdfRuntime.resolves.forEach(fn => fn()); await waitFor(() => expect(pdfRuntime.workerClosed).toHaveBeenCalled());
        expect(ready).not.toHaveBeenCalledWith(true); expect(failed).not.toHaveBeenCalled(); expect(surfaces.every(c => c.width === 0 && c.height === 0)).toBe(true);
        expect(document.querySelector('.textLayer')).toBeNull();
    });
    it('withdraws private rendering on pagehide and prevents old render completion from enabling review', async () => {
        const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady(); fireEvent(window, new Event('pagehide'));
        await waitFor(() => expect(document.querySelector('canvas')).toBeNull()); expect(screen.queryByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeNull(); expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test-only');
        expect(s.client.capture).not.toHaveBeenCalled(); await waitFor(() => expect(pdfRuntime.workerClosed).toHaveBeenCalled());
    });
    it('never accepts a late paint acknowledgement from a previous private Blob', async () => {
        pdfRuntime.delay = true; const ready = vi.fn(), failed = vi.fn(), props = { sha256: fixtureHash, zoom: 100, title: 'Private PDF', loading: 'Loading', error: 'Unavailable', onStatus: ready, onFailure: failed };
        const { rerender } = render(<VerifiedPrivatePdfView {...props} pdf={new Blob(['OLD'])}/>);
        await waitFor(() => expect(pdfRuntime.resolves.length).toBe(2)); const old = pdfRuntime.resolves.slice();
        rerender(<VerifiedPrivatePdfView {...props} pdf={new Blob(['CURRENT'])}/>); await waitFor(() => expect(pdfRuntime.resolves.length).toBe(4));
        old.forEach(fn => fn()); await Promise.resolve(); expect(ready).not.toHaveBeenCalledWith(true);
        pdfRuntime.resolves.slice(2).forEach(fn => fn()); await waitFor(() => expect(ready).toHaveBeenCalledWith(true)); expect(failed).not.toHaveBeenCalled();
    });
    it('blocks review during a changed-width render and releases resources immediately on render failure', async () => {
        const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady();
        pdfRuntime.fail = true; vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(400); pdfRuntime.observers.forEach(fn => fn());
        await screen.findByRole('alert'); expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeDisabled();
        await waitFor(() => expect(pdfRuntime.closed).toHaveBeenCalled()); await waitFor(() => expect(pdfRuntime.workerClosed).toHaveBeenCalled());
        expect(screen.getByRole('link', { name: 'PDF separat öffnen' })).toHaveAttribute('href', 'blob:test-only'); expect(s.client.capture).not.toHaveBeenCalled();
    });
    it('requires a new paint when returning to an earlier zoom level, without reusing an old acknowledgement', async () => {
        const s = review(); render(<Wrapper><SigningShell state={s}/></Wrapper>); await pdfReady();
        fireEvent.click(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.'));
        cancelDialog(screen.getByRole('dialog'));
        fireEvent.click(screen.getByRole('button', { name: signingTranslations.de.signing_zoomIn })); await pdfReady();
        pdfRuntime.delay = true; fireEvent.click(screen.getByRole('button', { name: signingTranslations.de.signing_zoomOut }));
        await waitFor(() => expect(pdfRuntime.resolves.length).toBe(2)); expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeDisabled();
        pdfRuntime.resolves.forEach(fn => fn()); await pdfReady(); expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeEnabled();
        expect(screen.getByLabelText('Ich habe das angezeigte Dokument geprüft.')).toBeChecked();
    });
});
