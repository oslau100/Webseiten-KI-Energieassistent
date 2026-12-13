import { useEffect, useId, useRef, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import "@/components/ui/V1SurveyFields.css";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import { hasDrawing } from "@/lib/signing/presentation";
import type { SignatureStroke, SignaturePoint } from "@/lib/signing/contract";
/** In-memory capture of real events. No historical time reconstruction. */
export function SignaturePad({ strokes, onChange, label, disabled = false }: {
    strokes: SignatureStroke[];
    onChange: (v: SignatureStroke[]) => void;
    label: string;
    disabled?: boolean;
}) {
    const { t } = signingI18n(useI18n()), hint = useId(), origin = useRef<number | null>(null);
    const notify = useRef(onChange);
    notify.current = onChange;
    const pointer = useRef<{
        id: number;
        previous: SignatureStroke[];
        stroke: SignatureStroke;
        box: DOMRect;
        node: SVGSVGElement;
    } | null>(null);
    function cancel() { const a = pointer.current; pointer.current = null; if (a) {
        notify.current(a.previous);
        if (a.node.hasPointerCapture?.(a.id))
            a.node.releasePointerCapture(a.id);
    } }
    useEffect(() => { window.addEventListener("resize", cancel); return () => { window.removeEventListener("resize", cancel); pointer.current = null; }; }, []);
    function point(e: PointerEvent<SVGSVGElement>, box: DOMRect): SignaturePoint | null {
        if (!box.width || !box.height || origin.current === null || !Number.isFinite(e.timeStamp) || e.timeStamp < origin.current)
            return null;
        const active = pointer.current?.stroke, previous = strokes[strokes.length - 1];
        const at = e.timeStamp - origin.current, last = active?.[active.length - 1]?.t ?? previous?.[previous.length - 1]?.t ?? 0;
        if (at < last || at > 3600000)
            return null;
        return { x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)), y: Math.max(0, Math.min(1, (e.clientY - box.top) / box.height)), t: at,
            ...(Number.isFinite(e.pressure) && e.pressure >= 0 && e.pressure <= 1 ? { pressure: e.pressure } : {}) };
    }
    function end(e: PointerEvent<SVGSVGElement>) { const a = pointer.current; if (disabled || !a || a.id !== e.pointerId)
        return; pointer.current = null; if (a.stroke.length < 2)
        onChange(a.previous); if (e.currentTarget.hasPointerCapture?.(e.pointerId))
        e.currentTarget.releasePointerCapture(e.pointerId); }
    function clear() { if (disabled) return; cancel(); origin.current = null; onChange([]); }
    return <div className="space-y-2">
  <div className="v9-survey-signature">
  <Button type="button" disabled={disabled} variant="ghost" className="v9-survey-signature-clear" onClick={clear} aria-label={t("signing_clear")}>{t("signing_clear_short")}</Button>
  <svg viewBox="0 0 600 200" role="img" aria-disabled={disabled} tabIndex={disabled ? -1 : 0} aria-label={label} aria-describedby={hint} className="v9-survey-signature-surface" style={{ maxHeight: 240 }} onKeyDown={e => { if (disabled) return; if (e.key === "Escape") {
        e.preventDefault();
        cancel();
    } if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        clear();
    } }} onPointerDown={e => {
            if (disabled || pointer.current || e.button !== 0 || strokes.length >= 128)
                return;
            const box = e.currentTarget.getBoundingClientRect();
            if (!box.width || !box.height)
                return;
            // Restored vectors have no owned event clock. Require clear; never invent
            // an epoch or elapsed gap for a historical drawing.
            if (origin.current === null) {
                if (strokes.length)
                    return;
                origin.current = e.timeStamp;
            }
            const p = point(e, box);
            if (!p)
                return;
            e.preventDefault();
            pointer.current = { id: e.pointerId, previous: strokes, stroke: [p], box, node: e.currentTarget };
            e.currentTarget.setPointerCapture?.(e.pointerId);
            onChange([...strokes, [p]]);
        }} onPointerMove={e => {
            const a = pointer.current;
            if (disabled || !a || a.id !== e.pointerId)
                return;
            const b = e.currentTarget.getBoundingClientRect();
            if (b.width !== a.box.width || b.height !== a.box.height || b.left !== a.box.left || b.top !== a.box.top) {
                cancel();
                return;
            }
            const p = point(e, b);
            if (!p || a.previous.reduce((n, s) => n + s.length, 0) + a.stroke.length >= 20000) {
                cancel();
                return;
            }
            a.stroke = [...a.stroke, p];
            onChange([...a.previous, a.stroke]);
        }} onPointerUp={end} onPointerCancel={e => { if (pointer.current?.id === e.pointerId)
        cancel(); }} onLostPointerCapture={e => { if (pointer.current?.id === e.pointerId)
        cancel(); }}>
   {strokes.map((s, i) => <polyline key={i} points={s.map(p => `${p.x * 600},${p.y * 200}`).join(" ")} stroke="#111111" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>)}
  </svg>
  </div>
  <p id={hint} className="v9-signing-draw-hint">
    <span className="v9-signing-draw-desktop">{t("signing_draw_mouse")}</span>
    <span className="v9-signing-draw-mobile">{t("signing_draw_touch")}</span>
  </p>
  <span role="status" className="ms-3 text-sm">{hasDrawing(strokes) ? t("signing_captured") : ""}</span>
 </div>;
}
