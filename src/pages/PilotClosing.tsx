import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ClosingForm } from "@/components/closing/ClosingForm";
import { closingText } from "@/components/closing/closingCopy";
import { parseClosingManifest, type ClosingManifest } from "@/lib/closingJourney";
import { createCustomerJourneyClient, type JourneyClient } from "@/lib/customerJourney";
import { useI18n } from "@/lib/i18n";
import { signingI18n } from "@/lib/signing/i18n";
import { SimpleFooter } from "@/components/SimpleFooter";

export default function PilotClosing({ orderUuid }: { orderUuid: string }) {
  const { lang, t } = signingI18n(useI18n());
  const navigate = useNavigate();
  const [manifest, setManifest] = useState<ClosingManifest>();
  const [failed, setFailed] = useState(false);
  const preparationController = useRef<AbortController | null>(null);
  const transport = useMemo<typeof fetch>(() => (input, init) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const scoped = typeof input === "string" && /^\/api\/order\/journey-(?:closing|setting|recommendation)-/.test(input);
    return fetch(input, scoped ? { ...init, body: JSON.stringify({ ...body, uuid: orderUuid }) } : init);
  }, [orderUuid]);

  const client = useMemo(() => createCustomerJourneyClient(transport), [transport]);

  useEffect(() => {
    const controller = new AbortController();
    preparationController.current = controller;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderUuid)) {
      setFailed(true);
      return;
    }
    void (async () => {
      const response = await client.read("closing/manifest", {}, controller.signal);
      const current = parseClosingManifest(await response.json());
      if (!current) throw Error("Invalid manifest");
      if (!controller.signal.aborted) {
        setManifest(current);
        client.prepareAfterManifest(current.recommendationVersionId, current.fingerprint, controller.signal);
      }
    })().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (preparationController.current === controller) preparationController.current = null;
    };
  }, [orderUuid, client]);

  if (!manifest && failed) return <QuoteEntry client={client} onPresented={value => {
    setManifest(value);
    const signal = preparationController.current?.signal;
    if (signal && !signal.aborted) client.prepareAfterManifest(value.recommendationVersionId, value.fingerprint, signal);
  }} />;

  if (!manifest) {
    return <><main className="container py-8"><p role={failed ? "alert" : "status"}>
      {closingText(lang, failed ? "closing_unauthorized" : "closing_loading", t)}
    </p></main><SimpleFooter /></>;
  }
  return <ClosingForm recommendationVersionId={manifest.recommendationVersionId} transport={transport}
    onSigningSession={sessionId => navigate(`/signing?sessionId=${encodeURIComponent(sessionId)}`, { replace: true })} />;
}

type Offer = {canonicalTariffId: string; tariffId: number; annualCost: number; monthlyPayment: number; quoteFingerprint: string};
type SelectedOffer = Offer & {recommendationVersionId: string; fingerprint: string};

const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const id = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const currency = new Intl.NumberFormat("de-DE", {style: "currency", currency: "EUR"});
function isOffer(value: unknown): value is Offer {
  if (!value || typeof value !== "object") return false;
  const offer = value as Offer;
  return id(offer.canonicalTariffId) && digest(offer.quoteFingerprint) &&
    Number.isSafeInteger(offer.tariffId) && offer.tariffId > 0 &&
    Number.isFinite(offer.annualCost) && offer.annualCost >= 0 &&
    Number.isFinite(offer.monthlyPayment) && offer.monthlyPayment >= 0;
}
function OfferPrice({ offer }: { offer: Offer }) {
  return <>{`Tarif ${offer.tariffId} · ${currency.format(offer.annualCost)} pro Jahr · ${currency.format(offer.monthlyPayment)} pro Abschlag`}</>;
}

function QuoteEntry({client, onPresented}: {client: JourneyClient; onPresented(value: ClosingManifest): void}) {
  const [offers, setOffers] = useState<Offer[]>();
  const [selected, setSelected] = useState<SelectedOffer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState("");
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => controller.abort();
  }, [client]);

  async function run(work: () => Promise<void>) {
    const controller = controllerRef.current;
    if (busy || !controller || controller.signal.aborted) return;
    setBusy(true);
    setError(false);
    try { await work(); }
    catch { if (!controller.signal.aborted) setError(true); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function post(route: string, input: object = {}) {
    const signal = controllerRef.current?.signal;
    if (!signal || signal.aborted) throw Error("Request cancelled");
    return (await client.read(route, input, signal)).json();
  }

  return <><main className="container py-8 space-y-4">
    {!offers && <form className="grid gap-3 max-w-md" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const scenario = fields.get("scenario"), holder = fields.get("holder");
      if (!["supplier_switch", "move_in"].includes(String(scenario)) ||
          !["SEPA", "TRANSFER"].includes(paymentMethod) ||
          paymentMethod === "SEPA" && holder !== "self" && holder !== "other") return;
      void run(async () => {
        const receipt = await post("setting/original");
        const state = await post("closing/choices-state");
        if (receipt.stage !== "SETTING_STORED" || !digest(receipt.settingFingerprint) ||
            receipt.settingFingerprint !== state.settingFingerprint ||
            !Number.isSafeInteger(state.revision) || state.revision < 0) throw Error("Invalid Setting receipt");
        const saved = await post("closing/choices", {expectedRevision: state.revision, settingFingerprint: state.settingFingerprint,
          choices: {scenario, paymentMethod, accountHolderSameAsCustomer: paymentMethod === "TRANSFER" || holder === "self", meterType: null}});
        if (saved.stage !== "CONTEXT_STORED_REQUOTE_REQUIRED" || !digest(saved.fingerprint)) throw Error("Invalid quote choice");
        const result = await post("recommendation/offers");
        if (!Array.isArray(result.offers) || !result.offers.every(isOffer)) throw Error("Invalid offers");
        setOffers(result.offers);
      });
    }}>
      <label className="grid gap-1">Anlass<select name="scenario" required defaultValue="" disabled={busy}>
        <option value="" disabled>Bitte auswählen</option><option value="supplier_switch">Anbieterwechsel</option><option value="move_in">Neueinzug</option>
      </select></label>
      <label className="grid gap-1">Zahlungsart<select required value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)} disabled={busy}>
        <option value="" disabled>Bitte auswählen</option><option value="SEPA">SEPA-Lastschrift</option><option value="TRANSFER">Überweisung</option>
      </select></label>
      {paymentMethod === "SEPA" && <label className="grid gap-1">Kontoinhaber<select name="holder" required defaultValue="" disabled={busy}>
        <option value="" disabled>Bitte auswählen</option><option value="self">Ich selbst</option><option value="other">Andere Person</option>
      </select></label>}
      <button type="submit" className="rounded border px-3 py-2" disabled={busy}>Tarife prüfen</button>
    </form>}
    {offers && !selected && <div className="grid gap-3">
      {offers.length === 0 && <p role="status">Für diese Auswahl ist kein Tarif verfügbar.</p>}
      {offers.map(offer => <button key={offer.canonicalTariffId} className="rounded border px-3 py-2 text-left" disabled={busy} onClick={() => void run(async () => {
        const chosen = await post("recommendation/select", {canonicalTariffId: offer.canonicalTariffId, quoteFingerprint: offer.quoteFingerprint});
        if (!isOffer(chosen) || chosen.canonicalTariffId !== offer.canonicalTariffId || chosen.quoteFingerprint !== offer.quoteFingerprint ||
            !("recommendationVersionId" in chosen) || !id(chosen.recommendationVersionId) ||
            !("fingerprint" in chosen) || !digest(chosen.fingerprint)) throw Error("Invalid selected offer");
        setSelected(chosen as SelectedOffer);
      })}><OfferPrice offer={offer} /> · Auswählen</button>)}
      <button className="justify-self-start underline" disabled={busy} onClick={() => {setOffers(undefined); setError(false);}}>Auswahl ändern</button>
    </div>}
    {selected && <section className="space-y-3">
      <p><OfferPrice offer={selected} /></p>
      <button className="rounded border px-3 py-2" disabled={busy} onClick={() => void run(async () => {
        const input = {recommendationVersionId: selected.recommendationVersionId, fingerprint: selected.fingerprint};
        const ack = await post("recommendation/presented", input);
        if (!["PRESENTED", "ACCEPTED"].includes(ack.status) || ack.recommendationVersionId !== input.recommendationVersionId ||
            ack.fingerprint !== input.fingerprint) throw Error("Invalid presentation receipt");
        const manifest = parseClosingManifest(await post("closing/manifest"));
        if (!manifest || manifest.recommendationVersionId !== input.recommendationVersionId) throw Error("Invalid manifest");
        if (!controllerRef.current?.signal.aborted) onPresented(manifest);
      })}>Tarif gesehen – weiter zu den Vertragsdaten</button>
    </section>}
    {error && <p role="alert">Der Tarif konnte nicht bestätigt werden. Bitte erneut versuchen.</p>}
    {busy && <p role="status">Wird geprüft …</p>}
  </main><SimpleFooter /></>;
}
