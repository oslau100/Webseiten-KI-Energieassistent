import type { SigningManifest, BrandKey, SignatureStroke } from '@/lib/signing/contract';
import type { WebsiteConfig } from '@/lib/websiteConfig';
export const fixtureHash = 'a'.repeat(64);
export const fixtureSession = '10000000-0000-4000-8000-000000000001';
export const fixtureCustomer = '10000000-0000-4000-8000-000000000002';
export const fixtureHolder = '10000000-0000-4000-8000-000000000003';
export const fixtureDrawing: SignatureStroke[] = [[{ x: .1, y: .2, t: 0 }, { x: .2, y: .6, t: 40 }, { x: .7, y: .3, t: 100 }]];
export const fixturePdfText = '%PDF-1.4\n% TEST_ONLY synthetic original, no personal information\n%%EOF\n';
export function signingFixture(_brand: BrandKey = 'demo'): SigningManifest {
    return { sessionId: fixtureSession, state: 'ACTIVE', revision: 2, effectMode: 'TEST_ONLY', activeSignerId: fixtureCustomer,
        signers: [{ id: fixtureCustomer, displayName: 'TEST PERSON A', roles: ['customer'], completedSlots: [] }, { id: fixtureHolder, displayName: 'TEST PERSON B', roles: ['account_holder'], completedSlots: [] }],
        slots: [{ id: 'signature.contract', participantId: fixtureCustomer, role: 'customer', artifactReuse: 'same_participant' }, { id: 'signature.price', participantId: fixtureCustomer, role: 'customer', artifactReuse: 'same_participant' }],
        confirmations: [{ key: 'confirmation.terms', purpose: 'CONTRACT', required: true, text: 'TEST_ONLY · not an approved legal declaration', textHash: fixtureHash }] };
}
export function signingBrandFixture(key: BrandKey): WebsiteConfig {
    return { content: { brand: { name: { tarivia: 'Tarivia', oecher: 'Öcher Strom', demo: 'DEMO', ehiogie: 'Ehiogie' }[key], contact_email: 'support@example.test' }, legal: { ready: true } }, design: { colors: { primary: '#2563eb', background: '#ffffff', text: '#0f172a' }, assets: { logo_header: '/synthetic-logo.svg' } }, layout: {} };
}
/** Isolated TEST_ONLY DTO simulator. Never imported by a public route. This
 * supplies no DB/provider/real PDF/CRM/production acceptance evidence. */
export function signingHarness(sha256: string) {
    let manifest = signingFixture(), state = 'ACTIVE', revision = 2, active = fixtureCustomer;
    const completed = new Map([[fixtureCustomer, [] as string[]], [fixtureHolder, [] as string[]]]), calls: {
        route: string;
        body: Record<string, any>;
        init: RequestInit;
    }[] = [];
    const ledger = new Map<string, {
        input: string;
        response: Response;
    }>(), lose = new Set<string>();
    const reply = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });
    const stateReply = () => ({ state, revision, effectMode: 'TEST_ONLY', completedSlots: [...completed.values()].flat() });
    const proof = () => ({ state: 'SIGNED', finalized: true, downloadAvailable: true, sha256, effectMode: 'TEST_ONLY' });
    const keys: Record<string, string[]> = {
        'signing/state': ['sessionId'], 'signing/participants': ['sessionId'],
        'signing/activate': ['sessionId', 'commandId', 'expectedRevision'], 'signing/ready': ['sessionId', 'commandId', 'expectedRevision'], 'signing/claim': ['sessionId', 'commandId', 'expectedRevision'],
        'signing/review': ['sessionId', 'commandId'], 'signing/reconcile': ['sessionId'],
        'signing/confirm-handover': ['sessionId', 'signerId', 'commandId', 'expectedRevision'],
        'signing/capture': ['sessionId', 'commandId', 'expectedRevision', 'drawing', 'slotIds', 'reviewedPdfSha256', 'reviewed', 'confirmations'],
        'signing/finalized-status': ['sessionId'], 'signing/download': ['sessionId'],
        'signing/open': ['snapshotId', 'snapshotFingerprint', 'commandId']
    };
    const transport: typeof fetch = async (input, init) => {
        const route = String(input).replace(/^\/api\/order\/journey-(closing|signing)-/, '$1/'), body = JSON.parse(init?.body as string), request = JSON.stringify(body);
        calls.push({ route, body, init: init! });
        if (!keys[route] || Object.keys(body).sort().join(',') !== [...keys[route]].sort().join(','))
            return reply({ error: 'INVALID_INPUT' }, 400);
        if (body.sessionId !== undefined && body.sessionId !== fixtureSession)
            return reply({ error: 'UNAUTHORIZED' }, 401);
        if (body.commandId && ledger.has(body.commandId)) {
            const old = ledger.get(body.commandId)!;
            return old.input === request ? old.response.clone() : reply({ error: 'REPLAY_CONFLICT' }, 409);
        }
        if (body.expectedRevision !== undefined && body.expectedRevision !== revision)
            return reply({ error: 'STALE' }, 409);
        let response: Response;
        if (route === 'signing/state')
            response = reply(state === 'SIGNED' ? proof() : stateReply());
        else if (route === 'signing/participants') {
            const base = signingFixture();
            base.activeSignerId = active;
            base.revision = revision;
            base.state = state;
            base.signers = base.signers.map(p => ({ ...p, completedSlots: completed.get(p.id)! }));
            base.slots = state !== 'ACTIVE' ? [] : active === fixtureCustomer ? base.slots.filter(s => !completed.get(active)!.includes(s.id)) : completed.get(active)!.length ? [] : [{ id: 'signature.sepa', participantId: active, role: 'account_holder', artifactReuse: 'forbidden' }];
            if (active === fixtureHolder)
                base.confirmations = [{ key: 'confirmation.sepa', purpose: 'SEPA', required: true, text: 'TEST_ONLY · mandate example, not a provider approval', textHash: fixtureHash }];
            manifest = base;
            const { sessionId: _, ...projected } = base;
            response = reply(projected);
        }
        else if (route === 'signing/open')
            response = reply({ sessionId: fixtureSession, state, revision, effectMode: 'TEST_ONLY' });
        else if (route === 'signing/review' || route === 'signing/download')
            response = new Response(new Blob([fixturePdfText], { type: 'application/pdf' }), { headers: { 'content-type': 'application/pdf', 'etag': `"${sha256}"`, 'cache-control': 'private, no-store' } });
        else if (route === 'signing/confirm-handover') {
            if (!completed.has(body.signerId))
                return reply({}, 401);
            active = body.signerId;
            revision++;
            response = reply({ ...stateReply(), activeSignerId: active });
        }
        else if (route === 'signing/capture') {
            if (!body.reviewed || body.reviewedPdfSha256 !== sha256 || !body.slotIds.length || body.slotIds.some((id: string) => !manifest.slots.some(s => s.id === id)) || manifest.confirmations.some(d => d.required && body.confirmations[d.key] !== true))
                return reply({}, 422);
            completed.get(active)!.push(...body.slotIds);
            revision++;
            response = reply(stateReply());
        }
        else if (route === 'signing/ready') {
            if (completed.get(fixtureHolder)!.length !== 1 || completed.get(fixtureCustomer)!.length !== 2)
                return reply({}, 422);
            state = 'READY_TO_FINALIZE';
            revision++;
            response = reply(stateReply());
        }
        else if (route === 'signing/claim') {
            state = 'FINALIZING';
            revision++;
            response = reply({ ...stateReply(), claimId: '10000000-0000-4000-8000-000000000004' });
        }
        else if (route === 'signing/reconcile') {
            if (state !== 'FINALIZING' && state !== 'SIGNED')
                return reply({}, 409);
            state = 'SIGNED';
            response = reply(proof());
        }
        else if (route === 'signing/finalized-status')
            response = state === 'SIGNED' ? reply(proof()) : reply({}, 401);
        else {
            state = 'ACTIVE';
            revision++;
            response = reply(stateReply());
        }
        if (body.commandId)
            ledger.set(body.commandId, { input: request, response: response.clone() });
        if (lose.delete(route))
            throw Error('TEST_ONLY applied response lost');
        return response;
    };
    return { transport, calls, lose, completed, get manifest() { return manifest; }, get state() { return state; } };
}
