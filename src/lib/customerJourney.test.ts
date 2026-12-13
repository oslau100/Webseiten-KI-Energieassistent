import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import { webcrypto, createHash } from "node:crypto";
import { createCustomerJourneyClient, createSigningClient, openClosingSnapshot, prepareClosingSigning } from "./customerJourney";
import { parseSigningManifest, parseFinalizedProof, verifyPrivatePdf } from "./signing/contract";
import { captureKey } from "./signing/presentation";
import { resolveSigningBrand, signingLocations } from "./signing/brand";
import { signingHarness, signingFixture, signingBrandFixture, fixtureSession, fixtureHolder, fixtureDrawing, fixturePdfText } from "@/test/signingFixtures";
const sha = createHash("sha256").update(fixturePdfText).digest("hex"), signal = () => new AbortController().signal;
beforeEach(() => { vi.stubGlobal("crypto", webcrypto); vi.stubGlobal("Blob", NodeBlob); });
afterEach(() => vi.unstubAllGlobals());
async function captureAll(client: ReturnType<typeof createSigningClient>) { let next = await client.load(signal()); if (next.status !== "session")
    throw Error("missing session"); const review = await client.review(signal()); await client.capture({ slotIds: next.manifest.slots.map(s => s.id), drawing: { width: 600, height: 200, strokes: fixtureDrawing }, reviewedPdfSha256: review.sha256, reviewed: true, confirmations: Object.fromEntries(next.manifest.confirmations.map(d => [d.key, true])) }, signal()); await client.handover(fixtureHolder, signal()); next = await client.load(signal()); if (next.status !== "session")
    throw Error("missing holder"); const holderReview = await client.review(signal()); await client.capture({ slotIds: next.manifest.slots.map(s => s.id), drawing: { width: 600, height: 200, strokes: fixtureDrawing }, reviewedPdfSha256: holderReview.sha256, reviewed: true, confirmations: Object.fromEntries(next.manifest.confirmations.map(d => [d.key, true])) }, signal()); }
describe("real DTO client", () => {
    it("uses the fresh participants readback after capture without an extra signing-state read", async () => {
        const h = signingHarness(sha), c = createSigningClient(fixtureSession, createCustomerJourneyClient(h.transport));
        const next = await c.load(signal());
        if (next.status !== "session") throw Error("missing session");
        const review = await c.review(signal());
        const beforeStateReads = h.calls.filter(call => call.route === "signing/state").length;
        const updated = await c.capture({ slotIds: next.manifest.slots.map(slot => slot.id), drawing: { width: 600, height: 200, strokes: fixtureDrawing }, reviewedPdfSha256: review.sha256, reviewed: true, confirmations: Object.fromEntries(next.manifest.confirmations.map(declaration => [declaration.key, true])) }, signal());
        expect(updated.status).toBe("session");
        expect(updated.manifest.revision).toBe(3);
        expect(h.calls.filter(call => call.route === "signing/state")).toHaveLength(beforeStateReads);
        expect(h.calls.filter(call => call.route === "signing/participants")).toHaveLength(2);
    });
    it("restores the full signing-state read when the participants response differs from capture", async () => {
        const h = signingHarness(sha);
        let captureApplied = false, corruptParticipantsOnce = false;
        const transport: typeof fetch = async (input, init) => {
            const route = String(input).replace(/^\/api\/order\/journey-(closing|signing)-/, "$1/");
            const response = await h.transport(input, init);
            if (route === "signing/capture") captureApplied = true;
            if (route === "signing/participants" && captureApplied && !corruptParticipantsOnce) {
                corruptParticipantsOnce = true;
                const body = await response.json() as Record<string, unknown>;
                return new Response(JSON.stringify({ ...body, revision: Number(body.revision) - 1 }), { status: response.status, headers: response.headers });
            }
            return response;
        };
        const c = createSigningClient(fixtureSession, createCustomerJourneyClient(transport));
        const next = await c.load(signal());
        if (next.status !== "session") throw Error("missing session");
        const review = await c.review(signal());
        const updated = await c.capture({ slotIds: next.manifest.slots.map(slot => slot.id), drawing: { width: 600, height: 200, strokes: fixtureDrawing }, reviewedPdfSha256: review.sha256, reviewed: true, confirmations: Object.fromEntries(next.manifest.confirmations.map(declaration => [declaration.key, true])) }, signal());
        expect(corruptParticipantsOnce).toBe(true);
        expect(updated.status).toBe("session");
        expect(updated.manifest.revision).toBe(3);
        expect(h.calls.filter(call => call.route === "signing/state")).toHaveLength(2);
        expect(h.calls.filter(call => call.route === "signing/participants")).toHaveLength(3);
    });
    it("per-person review and exact capture -> claim/reconcile -> original private download", async () => { const h = signingHarness(sha), c = createSigningClient(fixtureSession, createCustomerJourneyClient(h.transport)); await captureAll(c); expect(h.calls.filter(c => c.route === "signing/state")).toHaveLength(3); expect(h.calls.filter(c => c.route === "signing/participants")).toHaveLength(5); const proof = await c.finalize(signal()); expect(proof.state).toBe("SIGNED"); expect((await c.download(signal())).proof.sha256).toBe(sha); expect(h.calls.filter(c => c.route === "signing/review")).toHaveLength(2); expect(h.calls.every(c => c.init.credentials === "same-origin" && c.init.cache === "no-store" && c.init.redirect === "error")).toBe(true); expect(h.calls.every(c => new Headers(c.init.headers).get("x-customer-flow-request") === "1")).toBe(true); expect(h.calls.every(c => !('snapshotHash' in c.body) && !('participantId' in c.body) && !('receiptId' in c.body))).toBe(true); expect(await c.load(signal())).toMatchObject({ status: "signed" }); });
    it.each(["signing/claim"])("lost applied %s retries byte-identical command and never makes a new claim", async (route) => { const h = signingHarness(sha), c = createSigningClient(fixtureSession, createCustomerJourneyClient(h.transport)); await captureAll(c); h.lose.add(route); await expect(c.finalize(signal())).rejects.toThrow(); expect((await c.finalize(signal())).state).toBe("SIGNED"); const attempts = h.calls.filter(c => c.route === route); expect(attempts).toHaveLength(2); expect(attempts[0].init.body).toBe(attempts[1].init.body); expect(new Set(h.calls.filter(c => c.route === "signing/claim").map(c => c.body.commandId)).size).toBe(1); });
    it("reconciles an original committed completion after the response is lost", async () => {
        const h = signingHarness(sha), transport = createCustomerJourneyClient(h.transport);
        const first = createSigningClient(fixtureSession, transport);
        await captureAll(first);
        h.lose.add("signing/reconcile");
        await expect(first.finalize(signal())).rejects.toThrow();
        const reloaded = createSigningClient(fixtureSession, transport);
        expect((await reloaded.finalize(signal())).state).toBe("SIGNED");
        expect(h.calls.filter(c => c.route === "signing/claim")).toHaveLength(1);
    });
    it("same command cannot be rewritten after a network failure; identical double-click shares one request", async () => { let reject!: (e: Error) => void; const transport = vi.fn(() => new Promise<Response>((_, r) => { reject = r; })); const c = createCustomerJourneyClient(transport), one = c.command('signing/activate', { sessionId: fixtureSession, expectedRevision: 1 }, 'activate', signal()), two = c.command('signing/activate', { sessionId: fixtureSession, expectedRevision: 1 }, 'activate', signal()); reject(Error('offline')); await expect(one).rejects.toThrow('offline'); await expect(two).rejects.toThrow('offline'); expect(transport).toHaveBeenCalledTimes(1); await expect(c.command('signing/activate', { sessionId: fixtureSession, expectedRevision: 2 }, 'activate', signal())).rejects.toThrow('PENDING_COMMAND'); });
    it("stale does not blindly retry and another session cannot recover a pending command", async () => { const transport = vi.fn(async () => new Response('{}', { status: 409 })); const c = createCustomerJourneyClient(transport); await expect(c.command('signing/activate', { sessionId: fixtureSession, expectedRevision: 1 }, 'x', signal())).rejects.toThrow('STALE'); expect(transport).toHaveBeenCalledTimes(1); expect(c.hasPending()).toBe(false); });
    it("does not turn an unsigned receipt or missing proof into success", async () => { const h = signingHarness(sha), c = createSigningClient(fixtureSession, createCustomerJourneyClient(h.transport)); await expect(c.finalized(signal())).rejects.toThrow(); expect(parseFinalizedProof({ state: 'SIGNED', receiptId: 'fake' })).toBeNull(); await expect(c.load(signal())).resolves.toMatchObject({ status: 'session' }); });
    it("rejects foreign-person destinations, completed destinations and invented declaration/slot semantics", () => { for (const change of [(m: any) => m.slots[0].participantId = fixtureHolder, (m: any) => m.slots[0].artifactReuse = 'person', (m: any) => m.slots[0].label = 'invented', (m: any) => m.signers[0].completedSlots = [m.slots[0].id], (m: any) => m.confirmations[0].purpose = 'MARKETING']) {
        const m = signingFixture();
        change(m);
        expect(parseSigningManifest(m)).toBeNull();
    } const m = signingFixture(); expect(captureKey(m.slots[0])).toBe(captureKey(m.slots[1])); m.slots[1].artifactReuse = 'forbidden'; expect(captureKey(m.slots[0])).not.toBe(captureKey(m.slots[1])); });
    it.each(['tarivia', 'oecher', 'demo'] as const)("%s presentation/configuration cannot change API/Location authority", brand => { expect(resolveSigningBrand(brand, signingBrandFixture(brand), signingLocations[brand])?.key).toBe(brand); expect(resolveSigningBrand(brand, signingBrandFixture(brand), 'foreign')).toBeNull(); });
    it("checks exact PDF bytes and hash, rejecting nonPDF/MIME/altered originals", async () => { expect(await verifyPrivatePdf(new Blob([fixturePdfText], { type: 'application/pdf' }), sha)).toBe(true); for (const pdf of [new Blob(['different'], { type: 'application/pdf' }), new Blob([fixturePdfText], { type: 'text/plain' })])
        expect(await verifyPrivatePdf(pdf, sha)).toBe(false); });
    it("opens only a genuine snapshot response through the actual open contract", async () => { const h = signingHarness(sha), client = createCustomerJourneyClient(h.transport); expect((await openClosingSnapshot({ snapshotId: fixtureSession, snapshotFingerprint: sha, effectMode: 'TEST_ONLY' }, signal(), client)).sessionId).toBe(fixtureSession); await expect(openClosingSnapshot({ status: 'ACCEPTED_FOR_SIGNING', signingRequestId: 'fake' }, signal(), client)).rejects.toThrow(); });
});

it('keeps the successful Closing snapshot across a lost opening response, retaining its exact original command',async()=>{const h=signingHarness(sha),calls:string[]=[];const transport:typeof fetch=async(url,init)=>{if(String(url)==='/api/order/journey-closing-snapshot'){calls.push(String(init!.body));return new Response(JSON.stringify({snapshotId:fixtureSession,snapshotFingerprint:sha,effectMode:'TEST_ONLY'}),{headers:{'content-type':'application/json','cache-control':'private, no-store'}});}return h.transport(url,init);};h.lose.add('signing/open');const coordinator=prepareClosingSigning({recommendationVersionId:fixtureSession,manifestFingerprint:sha},createCustomerJourneyClient(transport));await expect(coordinator.open(signal())).rejects.toThrow();expect((await coordinator.open(signal())).sessionId).toBe(fixtureSession);expect(calls).toHaveLength(1);const opening=h.calls.filter(c=>c.route==='signing/open');expect(opening).toHaveLength(2);expect(opening[0].init.body).toBe(opening[1].init.body);});

it('accepts the backend bounded signer display name without treating it as a short selector',()=>{const m=signingFixture();m.signers[0].displayName='A'.repeat(257);expect(parseSigningManifest(m)).not.toBeNull();m.signers[0].displayName+='A';expect(parseSigningManifest(m)).toBeNull();});
