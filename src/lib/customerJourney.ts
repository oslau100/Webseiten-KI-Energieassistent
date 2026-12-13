import { parseSigningManifest, parseSigningState, parseFinalizedProof, verifyPrivatePdf, type SigningManifest, type SigningState, type SignatureDrawing, type FinalizedProof } from './signing/contract';
import { parseClosingSigningAck } from './signing/closingAck';
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export class JourneyError extends Error {
    constructor(readonly code: string, readonly status = 0) { super(code); }
}
type Fetch = typeof fetch;
type Pending = {
    route: string;
    serialized: string;
    input: string;
};
/** A same-origin client, never an authority producer. No API/Location overrides,
 * database fallback, bearer URL or browser persistence. Tests inject transport
 * directly; no window flag or public preview can replace it. */
export function createCustomerJourneyClient(transport: Fetch = (input, init) => fetch(input, init)) {
    const pending = new Map<string, Pending>();
    const preparations = new Set<string>();
    const inflight = new Map<string, Promise<Response>>();
    async function send(route: string, serialized: string, signal: AbortSignal) {
        if (!/^(?:signing\/[a-z-]+|setting\/original|recommendation\/(?:offers|select|presented)|closing\/(?:continue|snapshot|manifest|prepare|answers|choices-state|choices))$/.test(route))
            throw new JourneyError('INVALID_ROUTE');
        const response = await transport(`/api/order/journey-${route.replace("/", "-")}`, { method: 'POST', credentials: 'same-origin',
            cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
            headers: { 'content-type': 'application/json', 'x-customer-flow-request': '1' }, body: serialized, signal });
        if (!response.ok)
            throw new JourneyError(response.status === 409 ? 'STALE' : response.status === 401 || response.status === 403 ? 'UNAUTHORIZED' : 'UNAVAILABLE', response.status);
        if (!/(?:^|,)\s*(?:private,\s*)?no-store(?:\s|,|$)/i.test(response.headers.get('cache-control') ?? ''))
            throw new JourneyError('UNSAFE_RESPONSE');
        return response;
    }
    async function read(route: string, body: object, signal: AbortSignal) {
        return send(route, JSON.stringify(body), signal);
    }
    async function command(route: string, body: object, key: string, signal: AbortSignal) {
        // Stable bytes and UUID across lost responses. A changed intent cannot
        // overwrite an unresolved command or silently reuse its identifier.
        const input = JSON.stringify(body), prior = pending.get(key);
        if (prior && (prior.route !== route || prior.input !== input))
            throw new JourneyError('PENDING_COMMAND');
        const item = prior ?? { route, input, serialized: JSON.stringify({ ...body, commandId: crypto.randomUUID() }) };
        pending.set(key, item);
        const previous = inflight.get(key);
        if (previous)
            return (await previous).clone();
        const promise = send(item.route, item.serialized, signal);
        inflight.set(key, promise);
        try {
            const response = await promise;
            pending.delete(key);
            return response.clone();
        }
        catch (error) {
            // A definite rejection needs a fresh authorized read. Network/5xx/abort
            // retain the exact command because the server may have committed it.
            if (error instanceof JourneyError && error.status >= 400 && error.status < 500)
                pending.delete(key);
            throw error;
        }
        finally {
            inflight.delete(key);
        }
    }
    async function retryPending(signal: AbortSignal, sessionId?: string) {
        const replies: {
            route: string;
            response: Response;
        }[] = [];
        for (const [key, item] of pending)
            if (!sessionId || JSON.parse(item.input).sessionId === sessionId)
                replies.push({ route: item.route, response: await command(item.route, JSON.parse(item.input), key, signal) });
        return replies;
    }
    function prepareAfterManifest(recommendationId: string, fingerprint: string, signal: AbortSignal) {
        if (!uuid(recommendationId) || !/^[a-f0-9]{64}$/.test(fingerprint) || signal.aborted)
            return;
        const key = recommendationId + ':' + fingerprint;
        if (preparations.has(key) || preparations.size >= 16)
            return;
        preparations.add(key);
        void read('closing/prepare', {}, signal).catch(() => {});
    }
    return { read, command, retryPending, prepareAfterManifest, hasPending: () => pending.size > 0 };
}
export type JourneyClient = ReturnType<typeof createCustomerJourneyClient>;
export const customerJourneyClient = createCustomerJourneyClient();
export function createSigningClient(sessionId: string, client: JourneyClient = customerJourneyClient) {
    if (!uuid(sessionId))
        throw new JourneyError('INVALID_SESSION');
    let current: SigningManifest | null = null;
    const json = async (r: Response) => {
        if (!(r.headers.get('content-type') ?? '').startsWith('application/json'))
            throw new JourneyError('INVALID_RESPONSE');
        return r.json();
    };
    async function state(signal: AbortSignal): Promise<SigningState | FinalizedProof> {
        const raw = await json(await client.read('signing/state', { sessionId }, signal));
        const proof = parseFinalizedProof(raw);
        if (proof)
            return proof;
        const result = parseSigningState(raw);
        if (!result)
            throw new JourneyError('INVALID_RESPONSE');
        return result;
    }
    async function advance(route: string, revision: number, signal: AbortSignal) {
        const result = parseSigningState(await json(await client.command(route, { sessionId, expectedRevision: revision }, `${sessionId}:${route}`, signal)));
        if (!result)
            throw new JourneyError('INVALID_RESPONSE');
        return result;
    }
    async function load(signal: AbortSignal) {
        await retryPending(signal);
        const s = await state(signal);
        if (s.state === 'CREATED' && 'revision' in s)
            await advance('signing/activate', s.revision, signal);
        if (s.state === 'SIGNED')
            return { status: 'signed' as const, proof: await finalized(signal) };
        const value = parseSigningManifest({ sessionId, ...await json(await client.read('signing/participants', { sessionId }, signal)) });
        if (!value)
            throw new JourneyError('INVALID_RESPONSE');
        current = value;
        return { status: 'session' as const, manifest: value };
    }
    async function loadAfterCapture(result: SigningState, signal: AbortSignal) {
        if (result.state !== 'ACTIVE')
            return load(signal);
        await retryPending(signal);
        const value = parseSigningManifest({ sessionId, ...await json(await client.read('signing/participants', { sessionId }, signal)) });
        if (!value)
            throw new JourneyError('INVALID_RESPONSE');
        if (value.state !== result.state || value.revision !== result.revision || value.effectMode !== result.effectMode)
            return load(signal);
        current = value;
        return { status: 'session' as const, manifest: value };
    }
    async function handover(signerId: string, signal: AbortSignal) {
        if (!current || !current.signers.some(p => p.id === signerId))
            throw new JourneyError('INVALID_SIGNER');
        await json(await client.command('signing/confirm-handover', { sessionId, signerId, expectedRevision: current.revision }, `${sessionId}:handover`, signal));
        // The response is no permission to retain the old person's PDF/drawing.
        current = null;
        return load(signal);
    }
    async function review(signal: AbortSignal) {
        if (!current || current.requiresHandover || current.state !== 'ACTIVE')
            throw new JourneyError('REVIEW_NOT_READY');
        const r = await client.command('signing/review', { sessionId }, `${sessionId}:review:${current.revision}:${current.activeSignerId}`, signal);
        const sha256 = (r.headers.get('etag') ?? '').replace(/^"([a-f0-9]{64})"$/, '$1');
        const pdf = await r.blob();
        if (!await verifyPrivatePdf(pdf, sha256))
            throw new JourneyError('INVALID_PDF');
        return { pdf, sha256, signerId: current.activeSignerId, revision: current.revision };
    }
    async function capture(input: {
        slotIds: string[];
        drawing: SignatureDrawing;
        reviewedPdfSha256: string;
        reviewed: true;
        confirmations: Record<string, boolean>;
    }, signal: AbortSignal) {
        if (!current || current.requiresHandover || current.state !== 'ACTIVE')
            throw new JourneyError('CAPTURE_NOT_READY');
        const own = input.slotIds.map(id => current!.slots.find(s => s.id === id));
        if (!own.length || own.some(s => !s) || new Set(input.slotIds).size !== input.slotIds.length ||
            own.length > 1 && own.some(s => s!.artifactReuse !== 'same_participant'))
            throw new JourneyError('INVALID_SLOTS');
        const result = parseSigningState(await json(await client.command('signing/capture', { sessionId, expectedRevision: current.revision, ...input }, `${sessionId}:capture`, signal)));
        if (!result)
            throw new JourneyError('INVALID_RESPONSE');
        return loadAfterCapture(result, signal);
    }
    async function finalized(signal: AbortSignal): Promise<FinalizedProof> {
        const result = parseFinalizedProof(await json(await client.read('signing/finalized-status', { sessionId }, signal)));
        if (!result)
            throw new JourneyError('UNCONFIRMED_FINALIZATION');
        return result;
    }
    async function download(signal: AbortSignal) {
        const proof = await finalized(signal);
        const r = await client.read('signing/download', { sessionId }, signal), pdf = await r.blob();
        if (r.headers.get('etag') !== `"${proof.sha256}"` || !await verifyPrivatePdf(pdf, proof.sha256))
            throw new JourneyError('INVALID_PDF');
        // Recheck original proof after reading bytes, including current authorization.
        const after = await finalized(signal);
        if (after.sha256 !== proof.sha256 || after.effectMode !== proof.effectMode)
            throw new JourneyError('CHANGED_PROOF');
        return { proof: after, pdf };
    }
    async function finalize(signal: AbortSignal) {
        await retryPending(signal);
        let s = await state(signal);
        if (s.state === 'SIGNED')
            return finalized(signal);
        if (s.state === 'ACTIVE' && 'revision' in s)
            s = await advance('signing/ready', s.revision, signal);
        if (s.state === 'READY_TO_FINALIZE' && 'revision' in s)
            s = await advance('signing/claim', s.revision, signal);
        if (s.state !== 'FINALIZING')
            throw new JourneyError('UNCONFIRMED_FINALIZATION');
        const result = parseFinalizedProof(await json(await client.read('signing/reconcile', { sessionId }, signal)));
        if (!result)
            throw new JourneyError('UNCONFIRMED_FINALIZATION');
        return result;
    }
    async function retryPending(signal: AbortSignal) {
        await client.retryPending(signal, sessionId);
    }
    return { sessionId, load, handover, review, capture, finalize, finalized, download,
        retryPending };
}
export type SigningClient = ReturnType<typeof createSigningClient>;
/** Retain this coordinator while Closing is submitted: an uncertain snapshot
 * or opening response must not create a different command on the next click. */
export function prepareClosingSigning(input: { recommendationVersionId: string; manifestFingerprint: string }, client: JourneyClient = customerJourneyClient) {
    if (!input || Object.keys(input).sort().join(',') !== 'manifestFingerprint,recommendationVersionId' || !uuid(input.recommendationVersionId) || !/^[a-f0-9]{64}$/.test(input.manifestFingerprint)) throw new JourneyError('INVALID_CLOSING_INPUT');
    const body = structuredClone(input);
    let snapshot: unknown;
    return {
        async open(signal: AbortSignal) {
            if (!snapshot) {
                const response = await client.command('closing/snapshot', body, `snapshot:${body.recommendationVersionId}:${body.manifestFingerprint}`, signal);
                snapshot = parseClosingSigningAck(await response.json());
                if (!snapshot) throw new JourneyError('INVALID_CLOSING_ACK');
            }
            return openClosingSnapshot(snapshot, signal, client);
        }
    };
}
/** An ACK contains only actual closing/snapshot fields. No fabricated PDF hash,
 * signing request, expiry or requirement version. Server open issues the session. */
export async function openClosingSnapshot(value: unknown, signal: AbortSignal, client: JourneyClient = customerJourneyClient) {
    const ack = parseClosingSigningAck(value);
    if (!ack)
        throw new JourneyError('INVALID_CLOSING_ACK');
    const r = await client.command('signing/open', { snapshotId: ack.snapshotId, snapshotFingerprint: ack.snapshotFingerprint }, `open:${ack.snapshotId}`, signal);
    const opened = await r.json();
    if (!opened || !uuid(opened.sessionId) || !Number.isSafeInteger(opened.revision) || opened.effectMode !== ack.effectMode || !['CREATED', 'ACTIVE', 'READY_TO_FINALIZE', 'FINALIZING', 'SIGNED'].includes(opened.state))
        throw new JourneyError('INVALID_OPEN');
    return createSigningClient(opened.sessionId, client);
}
