import type { SigningManifest, SigningSlot, SignatureStroke } from "./contract";
export type SigningDraft = {
    reviewed: Record<string, boolean>;
    confirmations: Record<string, boolean>;
    strokes: Record<string, SignatureStroke[]>;
};
export const emptySigningDraft = (): SigningDraft => ({ reviewed: {}, confirmations: {}, strokes: {} });
export const captureKey = (slot: SigningSlot) => JSON.stringify([slot.participantId, slot.artifactReuse === "same_participant" ? "same_participant" : slot.id]);
export const hasDrawing = (strokes: SignatureStroke[] = []): boolean => strokes.length > 0 && strokes.every(s => s.length >= 2 && s.every(p => [p.x, p.y, p.t].every(Number.isFinite) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && p.t >= 0)) && strokes.some(s => s.some(p => Math.hypot((p.x - s[0].x) * 600, (p.y - s[0].y) * 200) >= 10));
export function participantComplete(m: SigningManifest, d: SigningDraft, p: string) { return p === m.activeSignerId && !m.requiresHandover && d.reviewed[p] === true && m.confirmations.every(c => !c.required || d.confirmations[c.key] === true) && m.slots.every(s => hasDrawing(d.strokes[captureKey(s)])); }
export function changeDrawing(m: SigningManifest, d: SigningDraft, key: string, strokes: SignatureStroke[]): SigningDraft {
    // Declarations are role-level, not an invented slot association. Reconfirm
    // active declarations whenever any drawing for this person changes.
    return { ...d, strokes: { ...d.strokes, [key]: strokes }, confirmations: {} };
}
export const requiredReviewComplete = (m: SigningManifest, d: SigningDraft) => participantComplete(m, d, m.activeSignerId);
