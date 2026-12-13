import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import { parseFinalizedProof, type FinalizedProof } from "@/lib/signing/contract";
import type { SigningClient } from "@/lib/customerJourney";
/** Uses the actual private status/stream protocol. No fabricated artifact identity or TTL. */
export function FinalizedContractDownload({ client, proof }: {
    client?: SigningClient | null;
    proof?: FinalizedProof | null;
}) {
    const { t, lang } = signingI18n(useI18n()), [state, setState] = useState<"idle" | "busy" | "failed" | "started">("idle");
    const controller = useRef<AbortController | null>(null), urls = useRef(new Set<string>());
    useEffect(() => () => { controller.current?.abort(); controller.current = null; for (const url of urls.current)
        URL.revokeObjectURL(url); urls.current.clear(); }, [client, proof]);
    if (!client || !parseFinalizedProof(proof))
        return null;
    async function download() {
        if (controller.current)
            return;
        const c = new AbortController();
        controller.current = c;
        setState("busy");
        try {
            const result = await client!.download(c.signal);
            if (c.signal.aborted || controller.current !== c)
                return;
            if (result.proof.sha256 !== proof!.sha256 || result.proof.effectMode !== proof!.effectMode)
                throw Error("CHANGED_PROOF");
            const url = URL.createObjectURL(result.pdf);
            urls.current.add(url);
            const a = document.createElement("a");
            a.href = url;
            a.download = "signed-contract.pdf";
            a.hidden = true;
            try {
                document.body.appendChild(a);
                a.click();
            }
            finally {
                a.remove();
            }
            window.setTimeout(() => { if (urls.current.delete(url))
                URL.revokeObjectURL(url); }, 1000);
            setState("started");
        }
        catch {
            if (!c.signal.aborted)
                setState("failed");
        }
        finally {
            if (controller.current === c)
                controller.current = null;
        }
    }
    return <div lang={lang} dir={lang === "ar" ? "rtl" : "ltr"} translate="no" className="space-y-3" aria-busy={state === "busy"}>
  <Button type="button" disabled={state === "busy"} className="h-auto min-h-11 max-w-full whitespace-normal" onClick={() => void download()}>{t(state === "busy" ? "signing_download_busy" : "signing_download")}</Button>
  {state !== "idle" && <p role={state === "failed" ? "alert" : "status"}>{t(state === "busy" ? "signing_download_busy" : state === "failed" ? "signing_download_failed" : "signing_download_started")}</p>}
 </div>;
}
