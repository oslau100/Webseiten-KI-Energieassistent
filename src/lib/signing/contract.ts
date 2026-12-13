/** Browser projections validate shape only. Current server authorization is
 * mandatory on every request; identifiers never establish authority. */
export type BrandKey = "tarivia" | "oecher" | "demo" | "ehiogie";
export type SignaturePoint = {
    x: number;
    y: number;
    t: number;
    pressure?: number;
};
export type SignatureStroke = readonly SignaturePoint[];
export type SignatureDrawing = {
    width: number;
    height: number;
    strokes: SignatureStroke[];
};
export type UnavailableReason = "not_wired" | "unauthorized" | "expired" | "superseded" | "invalidated" | "pdf_missing" | "failed" | "already_finalized";
export type SigningState = {
    state: string;
    revision: number;
    effectMode: "LIVE" | "TEST_ONLY";
    completedSlots: string[];
    claimId?: string;
};
export type SigningSlot = {
    id: string;
    participantId: string;
    role: "customer" | "account_holder";
    artifactReuse: "forbidden" | "same_participant";
};
export type SigningManifest = Omit<SigningState, "completedSlots" | "claimId"> & {
    sessionId: string;
    activeSignerId: string;
    requiresHandover?: boolean;
    signers: {
        id: string;
        displayName: string;
        roles: ("customer" | "account_holder")[];
        completedSlots: string[];
    }[];
    confirmations: {
        key: string;
        purpose: "CONTRACT" | "SEPA";
        required: boolean;
        text: string;
        textHash: string;
    }[];
    slots: SigningSlot[];
};
export type FinalizedProof = {
    state: "SIGNED";
    finalized: true;
    downloadAvailable: true;
    sha256: string;
    effectMode: "LIVE" | "TEST_ONLY";
};
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k));
const id = (v: unknown): v is string => typeof v === "string" && v.trim() === v && !!v && v.length <= 200;
const hash = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const mode = (v: unknown) => v === "LIVE" || v === "TEST_ONLY";
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 128 && v.every(id) && new Set(v).size === v.length;
const roles = (v: unknown) => v === "customer" || v === "account_holder";
const states = ["CREATED", "ACTIVE", "READY_TO_FINALIZE", "FINALIZING", "SIGNED", "EXPIRED", "SUPERSEDED", "FAILED", "CANCELLED"];
export function parseSigningState(v: unknown): SigningState | null {
    if (!record(v) || !exact(v, ["state", "revision", "effectMode", "completedSlots", ...(v.claimId === undefined ? [] : ["claimId"])]) ||
        !states.includes(String(v.state)) || !Number.isSafeInteger(v.revision) || Number(v.revision) < 1 || !mode(v.effectMode) || !ids(v.completedSlots) || v.claimId !== undefined && !id(v.claimId))
        return null;
    return v as SigningState;
}
export function parseSigningManifest(v: unknown): SigningManifest | null {
    if (!record(v) || !exact(v, ["sessionId", "state", "revision", "effectMode", "signers", "activeSignerId", "confirmations", "slots", ...(v.requiresHandover === undefined ? [] : ["requiresHandover"])]) ||
        !id(v.sessionId) || !states.includes(String(v.state)) || !Number.isSafeInteger(v.revision) || Number(v.revision) < 1 || !mode(v.effectMode) || !id(v.activeSignerId) ||
        v.requiresHandover !== undefined && typeof v.requiresHandover !== "boolean" ||
        !Array.isArray(v.signers) || !v.signers.length || v.signers.length > 64 || !v.signers.every(p => record(p) && exact(p, ["id", "displayName", "roles", "completedSlots"]) && id(p.id) && typeof p.displayName === "string" && !!p.displayName.trim() && p.displayName.length <= 257 && Array.isArray(p.roles) && p.roles.length > 0 && p.roles.every(roles) && new Set(p.roles).size === p.roles.length && ids(p.completedSlots)) ||
        new Set(v.signers.map(p => p.id)).size !== v.signers.length || !v.signers.some(p => p.id === v.activeSignerId))
        return null;
    const person = v.signers.find(p => p.id === v.activeSignerId);
    if (!Array.isArray(v.slots) || v.slots.length > 64 || !v.slots.every(s => record(s) && exact(s, ["id", "participantId", "role", "artifactReuse"]) && id(s.id) && s.participantId === v.activeSignerId && person.roles.includes(s.role) && !person.completedSlots.includes(s.id) && ["forbidden", "same_participant"].includes(String(s.artifactReuse))) || new Set(v.slots.map(s => s.id)).size !== v.slots.length ||
        (v.requiresHandover || v.state !== "ACTIVE") && v.slots.length > 0 ||
        !Array.isArray(v.confirmations) || v.confirmations.length > 128 || !v.confirmations.every(d => record(d) && exact(d, ["key", "purpose", "required", "text", "textHash"]) && id(d.key) && ["CONTRACT", "SEPA"].includes(String(d.purpose)) && typeof d.required === "boolean" && typeof d.text === "string" && !!d.text.trim() && d.text.length <= 20000 && hash(d.textHash)) || new Set(v.confirmations.map(d => d.key)).size !== v.confirmations.length)
        return null;
    return v as SigningManifest;
}
export function parseFinalizedProof(v: unknown): FinalizedProof | null {
    return record(v) && exact(v, ["state", "finalized", "downloadAvailable", "sha256", "effectMode"]) && v.state === "SIGNED" && v.finalized === true && v.downloadAvailable === true && hash(v.sha256) && mode(v.effectMode) ? v as FinalizedProof : null;
}
export async function verifyPrivatePdf(blob: Blob, sha256: string): Promise<boolean> {
    if (!(blob instanceof Blob) || blob.type !== "application/pdf" || blob.size < 5 || blob.size > 30 * 1024 * 1024 || !hash(sha256))
        return false;
    try {
        const bytes = await blob.arrayBuffer();
        if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-")
            return false;
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("") === sha256;
    }
    catch {
        return false;
    }
}
