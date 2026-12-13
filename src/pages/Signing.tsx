import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { SigningShell, type SigningPresentation } from "@/components/signing/SigningShell";
import { createSigningClient, JourneyError } from "@/lib/customerJourney";
import { resolveSigningBrand, signingBrandKey } from "@/lib/signing/brand";
import { useWebsiteConfig } from "@/lib/websiteConfig";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import { Button } from "@/components/ui/button";
/** Session selector is not authority. Only current private server calls can open it. */
export default function Signing() {
    const config = useWebsiteConfig(), location = useLocation(), { t } = signingI18n(useI18n());
    const id = new URLSearchParams(location.search).get("sessionId") ?? "";
    const client = useMemo(() => { try {
        return createSigningClient(id);
    }
    catch {
        return null;
    } }, [id]);
    const [state, setState] = useState<SigningPresentation>({ status: "loading" }), [refresh, setRefresh] = useState(0);
    useEffect(() => { const fn = () => { setState({ status: "loading" }); setRefresh(n => n + 1); }; for (const event of ["focus", "pageshow", "signing-context-changed"])
        window.addEventListener(event, fn); return () => { for (const event of ["focus", "pageshow", "signing-context-changed"])
        window.removeEventListener(event, fn); }; }, []);
    useEffect(() => {
        const controller = new AbortController();
        setState({ status: "loading" });
        if (config.loading)
            return () => controller.abort();
        const locationId = config.tenant.locationId;
        const key = window.location.hostname === "app.oecher-strom.de" && locationId === "uuDEvEGcyd3mMiKWKH4Z" ? signingBrandKey(locationId) : null;
        const brand = key && config.source === "supabase" ? resolveSigningBrand(key, config, locationId) : null;
        if (!client || !brand) {
            setState({ status: "unavailable", reason: "not_wired" });
            return () => controller.abort();
        }
        void (async () => {
            const next = await client.load(controller.signal);
            if (controller.signal.aborted)
                return;
            if (next.status === "signed") {
                setState({ status: "signed", proof: next.proof, client, brand });
                return;
            }
            if (["READY_TO_FINALIZE", "FINALIZING"].includes(next.manifest.state)) {
                const proof = await client.finalize(controller.signal);
                if (!controller.signal.aborted) setState({ status: "signed", proof, client, brand });
                return;
            }
            if (next.manifest.requiresHandover) {
                // No previous person's PDF is supplied. Explicit takeover still uses the
                // actual stage endpoint; route reload then obtains this person's review.
                setState({ status: "handover", manifest: next.manifest, client, brand });
                return;
            }
            const review = await client.review(controller.signal);
            if (!controller.signal.aborted)
                setState({ status: "review", manifest: next.manifest, pdf: review.pdf, sha256: review.sha256, client, brand });
        })().catch(error => { if (!controller.signal.aborted)
            setState({ status: "unavailable", reason: error instanceof JourneyError && error.code === "UNAUTHORIZED" ? "unauthorized" : "failed" }); });
        return () => controller.abort();
    }, [client, config.loading, config.source, config.content, config.design, config.tenant.locationId, refresh]);
    return <><SigningShell state={state}/>{state.status === "unavailable" && client && <div className="container px-4 pb-8"><Button onClick={() => setRefresh(n => n + 1)}>{t("signing_retry")}</Button></div>}</>;
}
