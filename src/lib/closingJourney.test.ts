import assert from "node:assert/strict";
import { test } from "vitest";
import { createClosingJourney, parseClosingManifest, type ClosingManifest } from "./closingJourney";

const id = "11111111-2222-4333-8444-555555555555";
const snapshotId = "22222222-2222-4333-8444-555555555555";
const sessionId = "33333333-2222-4333-8444-555555555555";
const signal = () => new AbortController().signal;
const previousNumber = "previous_supplier.customer_number";

function manifest(): ClosingManifest {
  return {
    schemaVersion: 1, effectMode: "TEST_ONLY", fingerprint: "a".repeat(64), recommendationVersionId: id,
    scenario: "supplier_switch", paymentMethod: "SEPA", signerRoles: ["customer", "account_holder"],
    fields: [
      { key: previousNumber, kind: "DATA", required: true, oneOf: null, readOnly: false, inputType: "text", options: null },
      { key: "supply.postal_code", kind: "DATA", required: true, oneOf: null, readOnly: true, inputType: "text", options: null, value: "00001" },
      { key: "customer.salutation", kind: "DATA", required: false, oneOf: null, readOnly: false, inputType: "select", options: [0, "0", false] },
    ],
    confirmations: [
      { key: "confirmation.contract", text: "Synthetische Vertragserklärung", textHash: "c".repeat(64) },
      { key: "confirmation.sepa", text: "Synthetische SEPA-Erklärung", textHash: "d".repeat(64) },
    ],
  };
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });
}

function harness(initial = manifest()) {
  let current = structuredClone(initial);
  const seen: { route: string; bytes: string; init?: RequestInit }[] = [];
  const replies: Partial<Record<string, () => Response>> = {};
  const transport: typeof fetch = async (input, init) => {
    const route = String(input).replace(/^\/api\/order\/journey-(closing|signing)-/, "$1/");
    const bytes = String(init?.body);
    seen.push({ route, bytes, init });
    const override = replies[route];
    if (override) return override();
    const body = JSON.parse(bytes);
    switch (route) {
      case "closing/manifest":
        assert.deepEqual(body, {});
        return json(current);
      case "closing/answers":
        assert.deepEqual(Object.keys(body).sort(), ["commandId", "confirmations", "fields", "manifestFingerprint"]);
        assert.equal(body.manifestFingerprint, current.fingerprint);
        current = {
          ...current, fingerprint: "b".repeat(64),
          fields: current.fields.map(f => Object.prototype.hasOwnProperty.call(body.fields, f.key) ? { ...f, value: body.fields[f.key] } : f),
        };
        return json(current);
      case "closing/continue":
        assert.deepEqual(Object.keys(body).sort(), ["commandId", "confirmations", "fields", "manifestFingerprint"]);
        assert.equal(body.manifestFingerprint, current.fingerprint);
        assert.deepEqual(body.fields, {});
        assert.deepEqual(body.confirmations, {});
        return json({ status: "ACCEPTED", recommendationVersionId: id, effectMode: "TEST_ONLY" });
      case "closing/snapshot":
        assert.deepEqual(Object.keys(body).sort(), ["commandId", "manifestFingerprint", "recommendationVersionId"]);
        assert.equal(body.manifestFingerprint, current.fingerprint);
        assert.equal(body.recommendationVersionId, id);
        return json({ snapshotId, snapshotFingerprint: "e".repeat(64), effectMode: "TEST_ONLY" });
      case "signing/open":
        assert.deepEqual(Object.keys(body).sort(), ["commandId", "snapshotFingerprint", "snapshotId"]);
        assert.equal(body.snapshotId, snapshotId);
        assert.equal(body.snapshotFingerprint, "e".repeat(64));
        return json({ sessionId, state: "CREATED", revision: 1, effectMode: "TEST_ONLY" });
      default:
        throw new Error("Unexpected route");
    }
  };
  return { journey: createClosingJourney(id, transport), seen, replies, replace(next: ClosingManifest) { current = next; } };
}

const edits = () => ({
  fields: { [previousNumber]: "0000123", "customer.salutation": 0 },
  confirmations: { "confirmation.contract": true, "confirmation.sepa": false },
});

test("strict manifest rejects extra schema, mismatched controls, advisor/system fields, ambiguities and invalid options", () => {
  const valid = manifest();
  assert.ok(parseClosingManifest(valid));
  for (const bad of [
    { ...valid, scope: "synthetic" },
    { ...valid, schemaVersion: 2 },
    { ...valid, fingerprint: "not-a-hash" },
    { ...valid, signerRoles: ["unknown"] },
    { ...valid, fields: [valid.fields[0], valid.fields[0]] },
    { ...valid, fields: [{ ...valid.fields[0], key: "advisor.name" }] },
    { ...valid, fields: [{ ...valid.fields[0], key: "order.price_base_gross_eur_year" }] },
    { ...valid, fields: [{ ...valid.fields[0], inputType: "number", value: 123 }] },
    { ...valid, fields: [{ ...valid.fields[0], value: 123 }] },
    { ...valid, fields: [{ ...valid.fields[0], oneOf: "unknown_group" }] },
    { ...valid, fields: [{ ...valid.fields[2], options: [false, false] }] },
    { ...valid, fields: [{ ...valid.fields[2], options: null }] },
    { ...valid, confirmations: [{ ...valid.confirmations[0], accepted: true }] },
  ]) assert.equal(parseClosingManifest(bad), null);
});

test("same-origin save projects only explicit fields and declarations, then opens with the current readback", async () => {
  const h = harness();
  await h.journey.load(signal());
  await assert.rejects(h.journey.open(signal()), /CLOSING_NOT_READY/);
  const saved = await h.journey.save(edits(), signal());
  assert.equal(saved.fields[0].value, "0000123");
  assert.equal(saved.fields[2].value, 0);
  assert.deepEqual(h.seen.map(call => call.route), ["closing/manifest", "closing/answers"]);
  const body = JSON.parse(h.seen[1].bytes);
  assert.deepEqual(body.fields, edits().fields);
  assert.deepEqual(body.confirmations, edits().confirmations);
  assert.equal(await h.journey.open(signal()), sessionId);
  assert.deepEqual(h.seen.map(call => call.route), ["closing/manifest", "closing/answers", "closing/manifest", "closing/continue", "closing/snapshot", "signing/open"]);
  for (const { init } of h.seen) {
    assert.equal(init?.credentials, "same-origin");
    assert.equal(init?.cache, "no-store");
    assert.equal(new Headers(init?.headers).get("content-type"), "application/json");
  }
});

test("readonly inputs, unknown declarations and untyped options are rejected before transport", async () => {
  const h = harness();
  await h.journey.load(signal());
  for (const changes of [
    { fields: { "supply.postal_code": "change" }, confirmations: {} },
    { fields: { "advisor.name": "test" }, confirmations: {} },
    { fields: { "customer.salutation": true }, confirmations: {} },
    { fields: {}, confirmations: { unknown: true } },
  ]) await assert.rejects(h.journey.save(changes, signal()), /INVALID_CLOSING/);
  assert.equal(h.seen.length, 1);
});

test("requiredness comes from the manifest, with no synthetic move-in number or consent", async () => {
  const h = harness();
  await h.journey.load(signal());
  const empty = { fields: {}, confirmations: {} };
  await h.journey.save(empty, signal());
  assert.equal(h.journey.readyToOpen(), false);
  await h.journey.save({ fields: edits().fields, confirmations: {} }, signal());
  assert.equal(h.journey.readyToOpen(), false);
  assert.deepEqual(JSON.parse(h.seen.filter(call => call.route === "closing/answers")[1].bytes).confirmations, {});

  const base = manifest();
  const move = harness({ ...base, scenario: "move_in", fields: base.fields.slice(1), confirmations: [] });
  await move.journey.load(signal());
  await move.journey.save(empty, signal());
  assert.equal(move.journey.readyToOpen(), true);
  assert.deepEqual(JSON.parse(move.seen[1].bytes).fields, {});

  const optional = harness({ ...base, fields: base.fields.map(f => ({ ...f, required: false })), confirmations: [] });
  await optional.journey.load(signal());
  await optional.journey.save(empty, signal());
  assert.equal(optional.journey.readyToOpen(), true);
});

test("lost answer response freezes exact command bytes, rejects changed intent, and retries explicitly", async () => {
  const h = harness();
  await h.journey.load(signal());
  h.replies["closing/answers"] = () => { throw new Error("offline"); };
  await assert.rejects(h.journey.save(edits(), signal()), /offline/);
  assert.equal(h.journey.hasPendingSave(), true);
  await assert.rejects(h.journey.save({ ...edits(), fields: { [previousNumber]: "different" } }, signal()), /CLOSING_IN_PROGRESS/);
  assert.equal(h.seen.length, 2);
  delete h.replies["closing/answers"];
  await h.journey.retrySave(signal());
  assert.equal(h.seen[1].bytes, h.seen[2].bytes);
  assert.equal(h.seen.filter(call => call.route === "closing/manifest").length, 1);
  assert.equal(h.journey.readyToOpen(), true);
});

test("a lost pre-open freshness read retries without resending the confirmed answer command", async () => {
  const h = harness();
  await h.journey.load(signal());
  await h.journey.save(edits(), signal());
  h.replies["closing/manifest"] = () => { throw new Error("fresh read lost"); };
  await assert.rejects(h.journey.open(signal()), /fresh read lost/);
  delete h.replies["closing/manifest"];
  assert.equal(await h.journey.open(signal()), sessionId);
  assert.equal(h.seen.filter(call => call.route === "closing/answers").length, 1);
  assert.deepEqual(h.seen.map(call => call.route), [
    "closing/manifest", "closing/answers", "closing/manifest", "closing/manifest",
    "closing/continue", "closing/snapshot", "signing/open",
  ]);
});

test("a stale command, malformed or mismatched response and stale pre-open readback fail closed", async () => {
  for (const failure of [
    () => json({}, 409),
    () => json({}, 403),
    () => new Response("{}", { headers: { "cache-control": "no-store", "content-type": "text/plain" } }),
    () => json({ ...manifest(), fingerprint: "b".repeat(64) }),
  ]) {
    const h = harness();
    await h.journey.load(signal());
    h.replies["closing/answers"] = failure;
    await assert.rejects(h.journey.save(edits(), signal()));
    assert.equal(h.journey.hasPendingSave(), false);
    await assert.rejects(h.journey.open(signal()), /CLOSING_NOT_READY/);
    assert.equal(h.seen.length, 2);
  }
  const h = harness();
  await h.journey.load(signal());
  const saved = await h.journey.save(edits(), signal());
  h.replace({ ...saved, fingerprint: "f".repeat(64) });
  await assert.rejects(h.journey.open(signal()), /STALE/);
  assert.equal(h.seen.some(call => call.route === "closing/snapshot"), false);
});

test("a lost opening response retains the original coordinator and gives back only the server session ID", async () => {
  const h = harness();
  await h.journey.load(signal());
  await h.journey.save(edits(), signal());
  h.replies["signing/open"] = () => { throw new Error("opening lost"); };
  await assert.rejects(h.journey.open(signal()), /opening lost/);
  assert.equal(h.journey.hasPendingOpen(), true);
  delete h.replies["signing/open"];
  assert.equal(await h.journey.open(signal()), sessionId);
  assert.equal(h.seen.filter(call => call.route === "closing/snapshot").length, 1);
  const opens = h.seen.filter(call => call.route === "signing/open");
  assert.equal(opens.length, 2);
  assert.equal(opens[0].bytes, opens[1].bytes);
});

test("bad context, no-store or snapshot ACK cannot advance to signing", async () => {
  for (const response of [
    () => json({ ...manifest(), recommendationVersionId: snapshotId }),
    () => new Response(JSON.stringify(manifest()), { headers: { "content-type": "application/json" } }),
  ]) {
    const h = harness();
    h.replies["closing/manifest"] = response;
    await assert.rejects(h.journey.load(signal()));
    await assert.rejects(h.journey.open(signal()), /CLOSING_NOT_READY/);
  }
  const h = harness();
  await h.journey.load(signal());
  await h.journey.save(edits(), signal());
  h.replies["closing/snapshot"] = () => json({ fabricated: true });
  await assert.rejects(h.journey.open(signal()), /INVALID_CLOSING_ACK/);
  assert.equal(h.seen.some(call => call.route === "signing/open"), false);
});

test("every authoritative one-of group requires a current value before snapshot", async () => {
  const base = manifest();
  const phoneFields = (["contact.mobile_number", "contact.landline_number"] as const).map(key => ({
    key, kind: "DATA", inputType: "tel", required: true, oneOf: "phone", readOnly: false, options: null,
  } as const));
  const h = harness({ ...base, fields: phoneFields, confirmations: [] });
  await h.journey.load(signal());
  await h.journey.save({ fields: {}, confirmations: {} }, signal());
  assert.equal(h.journey.readyToOpen(), false);
  await h.journey.save({ fields: { "contact.landline_number": "00001" }, confirmations: {} }, signal());
  assert.equal(h.journey.readyToOpen(), true);
});

test("answer response must confirm submitted edits before the save is accepted", async () => {
  const h = harness();
  await h.journey.load(signal());
  h.replies["closing/answers"] = () => json(manifest());
  await assert.rejects(h.journey.save(edits(), signal()), /UNCONFIRMED_CLOSING_SAVE/);
  assert.equal(h.journey.readyToOpen(), false);
  assert.equal(h.journey.hasPendingSave(), false);
  assert.deepEqual(h.seen.map(call => call.route), ["closing/manifest", "closing/answers"]);
});

test("a confirmed manifest may hide an edited field without silently losing the edit", async () => {
  const base = manifest();
  const billingAddress = "billing.street";
  const billingChoice = "billing.is_different";
  const h = harness({
    ...base, confirmations: [], fields: [
      { key: billingChoice, kind: "DATA", inputType: "checkbox", required: false, oneOf: null, readOnly: false, options: null, value: true },
      { key: billingAddress, kind: "DATA", inputType: "text", required: true, oneOf: null, readOnly: false, options: null, value: "Musterweg" },
    ],
  });
  const first = await h.journey.load(signal());
  const hidden = { ...first, fingerprint: "b".repeat(64), fields: [{ ...first.fields[0], value: false }] };
  h.replies["closing/answers"] = () => {
    h.replace(hidden);
    return json(hidden);
  };
  const saved = await h.journey.save({ fields: { [billingChoice]: false, [billingAddress]: "Testweg" }, confirmations: {} }, signal());
  assert.deepEqual(saved, hidden);
  assert.deepEqual(h.journey.unconfirmedFields(), { [billingAddress]: "Testweg" });
  assert.equal(h.journey.readyToOpen(), false);
  assert.equal(h.seen.filter(call => call.route === "closing/answers").length, 1);

  const shown = { ...first, fingerprint: "c".repeat(64) };
  h.replies["closing/answers"] = () => {
    h.replace(shown);
    return json(shown);
  };
  await h.journey.save({ fields: { [billingChoice]: true }, confirmations: {} }, signal());
  assert.deepEqual(h.journey.unconfirmedFields(), { [billingAddress]: "Testweg" });
  h.journey.discardHiddenEdits();
  assert.equal(h.journey.readyToOpen(), false);
  delete h.replies["closing/answers"];
  await h.journey.save({ fields: { [billingAddress]: "Testweg" }, confirmations: {} }, signal());
  assert.deepEqual(h.journey.unconfirmedFields(), {});
  assert.equal(h.journey.readyToOpen(), true);
});
