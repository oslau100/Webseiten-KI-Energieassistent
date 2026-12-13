/** Exact existing closing/snapshot response, never browser authority. */
export type ClosingSigningAck = {
    snapshotId: string;
    snapshotFingerprint: string;
    effectMode: "LIVE" | "TEST_ONLY";
};
export function parseClosingSigningAck(v: unknown): ClosingSigningAck | null {
    if (!v || typeof v !== "object" || Array.isArray(v))
        return null;
    const r = v as Record<string, unknown>;
    return Object.keys(r).sort().join(",") === "effectMode,snapshotFingerprint,snapshotId" && typeof r.snapshotId === "string" && /^[0-9a-f-]{36}$/i.test(r.snapshotId) && typeof r.snapshotFingerprint === "string" && /^[a-f0-9]{64}$/.test(r.snapshotFingerprint) && ["LIVE", "TEST_ONLY"].includes(String(r.effectMode)) ? r as ClosingSigningAck : null;
}
export const mayRequestSigningSession = (v: unknown): v is ClosingSigningAck => parseClosingSigningAck(v) !== null;
