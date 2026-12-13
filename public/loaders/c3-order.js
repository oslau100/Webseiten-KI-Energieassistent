(() => {
  const pilot = location.origin === "https://app.oecher-strom.de";
  const locationId = "uuDEvEGcyd3mMiKWKH4Z";
  const unavailable = () => new Error("Auftrag nicht verfügbar.");
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const views = new Set(["offer", "setting-prefill", "closing-view"]);
  let exchange = null;
  const protectedOffers = new WeakMap();
  const attemptedPreparations = new Set();

  async function post(operation, body) {
    return fetch("/api/order/" + operation, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json", "x-customer-flow-request": "1" },
      body: JSON.stringify(body),
    });
  }

  async function create(payload) {
    if (!pilot || payload?.meta?.uuid || payload?.meta?.location_id !== locationId || !navigator.locks) throw unavailable();
    const key = "c5-setting-attempted";
    return navigator.locks.request("c5-order-create", async () => {
      if (sessionStorage.getItem(key)) throw unavailable();
      const bootstrap = await post("original-bootstrap", {});
      if (!bootstrap.ok || (await bootstrap.json()).status !== "active") throw unavailable();
      sessionStorage.setItem(key, "1");
      const response = await post("original-setting", payload);
      if (!response.ok) throw unavailable();
      const result = await response.json();
      if (result?.ok !== true || result.location_id !== locationId || !uuidPattern.test(result.uuid)) throw unavailable();
      const url = new URL(result.redirect_url, location.origin);
      if (url.origin !== location.origin || !["/tarif", "/tarif/"].includes(url.pathname) ||
        url.username || url.password || url.hash || url.searchParams.get("uuid") !== result.uuid ||
        url.searchParams.get("c3") !== "1") throw unavailable();
      url.searchParams.set("c6", "1");
      return url.href;
    });
  }

  async function exchangeOnce(uuid) {
    if (exchange?.uuid === uuid) return exchange.result;
    // Keep an attempted locator across reloads. A lost Exchange ACK must
    // never trigger automatic replay. Store no credential or customer data.
    const key = "c3-exchange:" + uuid;
    if (sessionStorage.getItem(key)) throw unavailable();
    sessionStorage.setItem(key, "attempted");
    const result = post("original-exchange", { uuid }).then(response => {
      if (!response.ok) throw unavailable();
    });
    exchange = { uuid, result };
    return result;
  }

  async function read(view, locator) {
    if (!pilot || !views.has(view) || !uuidPattern.test(locator || "")) throw unavailable();
    const uuid = locator.toLowerCase();
    let response = await post(view, { uuid });
    if (response.status === 404) {
      await exchangeOnce(uuid);
      response = await post(view, { uuid });
    }
    if (!response.ok) throw unavailable();
    const row = await response.json();
    if (row?.uuid !== uuid) throw unavailable();
    if (view === "offer" && row.location_id === locationId) protectedOffers.set(row, uuid);
    return row;
  }

  function prepareRenderedOffer(row) {
    const uuid = protectedOffers.get(row);
    if (!uuid || attemptedPreparations.has(uuid) || attemptedPreparations.size >= 16) return;
    attemptedPreparations.add(uuid);
    void post("journey-closing-prepare", { uuid }).catch(() => {});
  }

  async function manifest(uuid) {
    if (!pilot || !uuidPattern.test(uuid || "")) throw unavailable();
    const response = await post("closing-manifest", { uuid });
    if (!response.ok) throw unavailable();
    return response.json();
  }

  async function save(uuid, command) {
    if (!pilot || !uuidPattern.test(uuid || "")) throw unavailable();
    const response = await post("closing-answers", { ...command, uuid });
    if (!response.ok) throw unavailable();
    return response.json();
  }

  function continueUrl(value) {
    if (!pilot) return value;
    const url = new URL(value, location.origin);
    if (url.origin !== location.origin) throw unavailable();
    url.searchParams.set("c3", "1");
    if (url.pathname === "/auftrag" || url.pathname === "/auftrag/" || url.pathname === "/start") {
      url.searchParams.set("c6", "1");
    }
    return url.href;
  }

  window.C3Order = Object.freeze({ pilot, locationId, create, read, manifest, save, continueUrl, prepareRenderedOffer });
})();
