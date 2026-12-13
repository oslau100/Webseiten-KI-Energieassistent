import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { I18nProvider, LANGUAGES } from "@/lib/i18n";
import { WebsiteConfigProvider } from "@/lib/websiteConfig";
import { FinalizedContractDownload } from "./FinalizedContractDownload";
import { fixtureHash } from "@/test/signingFixtures";
import type { SigningClient } from "@/lib/customerJourney";
import type { FinalizedProof } from "@/lib/signing/contract";
import { signingTranslations } from "@/lib/signing/i18n";
import AuftragEingegangen from "@/pages/AuftragEingegangen";
const proof = (): FinalizedProof => ({ state: 'SIGNED', finalized: true, downloadAvailable: true, sha256: fixtureHash, effectMode: 'TEST_ONLY' });
function Wrapper({ children, lang = 'de' }: {
    children: React.ReactNode;
    lang?: string;
}) { return <MemoryRouter initialEntries={[`/auftrag-eingegangen?lang=${lang}&receiptId=fake`]}><WebsiteConfigProvider><I18nProvider>{children}</I18nProvider></WebsiteConfigProvider></MemoryRouter>; }
beforeEach(() => { vi.stubEnv('VITE_LOCATION_ID', ''); vi.stubEnv('VITE_SUPABASE_ANON_KEY', ''); vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', ''); vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('no external calls')); Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:test-only') }); Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() }); vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { }); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function client(download = vi.fn(async () => ({ proof: proof(), pdf: new Blob(['TEST_ONLY'], { type: 'application/pdf' }) }))) { return { port: { download } as unknown as SigningClient, download }; }
describe('original finalized private stream control', () => {
    it.each(LANGUAGES.map(l => l.code))('preserves %s and RTL, reauthorizing on every explicit download', async (lang) => { const c = client(); const { container } = render(<Wrapper lang={lang}><FinalizedContractDownload client={c.port} proof={proof()}/></Wrapper>); const button = await screen.findByRole('button', { name: signingTranslations[lang].signing_download }); expect(c.download).not.toHaveBeenCalled(); fireEvent.click(button); fireEvent.click(button); await screen.findByText(signingTranslations[lang].signing_download_started); expect(c.download).toHaveBeenCalledTimes(1); expect(container.querySelector('[translate="no"]')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr'); fireEvent.click(button); await waitFor(() => expect(c.download).toHaveBeenCalledTimes(2)); });
    it('is inert without actual finalized proof; a thank-you route is not success', async () => { const c = client(); const { unmount } = render(<Wrapper><FinalizedContractDownload client={c.port}/></Wrapper>); expect(screen.queryByRole('button')).toBeNull(); expect(c.download).not.toHaveBeenCalled(); unmount(); render(<Wrapper><AuftragEingegangen /></Wrapper>); expect(screen.queryByRole('button', { name: 'Unterschriebenen Vertrag herunterladen' })).toBeNull(); });
    it('does not release a changed proof and allows a real retry after network failure', async () => { const c = client(vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ proof: { ...proof(), sha256: 'b'.repeat(64) }, pdf: new Blob(['TEST_ONLY']) }).mockResolvedValue({ proof: proof(), pdf: new Blob(['TEST_ONLY']) })); render(<Wrapper><FinalizedContractDownload client={c.port} proof={proof()}/></Wrapper>); const button = screen.getByRole('button'); fireEvent.click(button); await screen.findByRole('alert'); expect(URL.createObjectURL).not.toHaveBeenCalled(); fireEvent.click(button); await waitFor(() => expect(c.download).toHaveBeenCalledTimes(2)); expect(URL.createObjectURL).not.toHaveBeenCalled(); fireEvent.click(button); await screen.findByText('Der Download wurde gestartet.'); expect(URL.createObjectURL).toHaveBeenCalledTimes(1); });
    it('aborts unmounted download and never creates a stale Blob URL', async () => { let resolve!: (x: any) => void; const c = client(vi.fn(() => new Promise(r => { resolve = r; })) as any); const { unmount } = render(<Wrapper><FinalizedContractDownload client={c.port} proof={proof()}/></Wrapper>); fireEvent.click(screen.getByRole('button')); const signal = (vi.mocked(c.download).mock.calls as unknown as [
        AbortSignal
    ][])[0][0]; unmount(); expect(signal.aborted).toBe(true); await act(async () => resolve({ proof: proof(), pdf: new Blob(['TEST_ONLY']) })); expect(URL.createObjectURL).not.toHaveBeenCalled(); });
});
