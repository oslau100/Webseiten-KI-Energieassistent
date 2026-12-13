(() => {
  const namespaces = {
    customer: "Vertragspartner", supply: "Lieferstelle", contact: "Kontakt",
    previous_supplier: "Bisheriger Anbieter", meter: "Zähler", order: "Vertrag",
    payment: "Zahlung", account_holder: "Kontoinhaber", billing: "Rechnung",
  };
  const labels = {
    first_name:"Vorname", last_name:"Nachname", salutation:"Anrede", title:"Titel",
    birth_date:"Geburtsdatum", street:"Straße", house_number:"Hausnummer", postal_code:"PLZ",
    city:"Ort", country:"Land", email:"E-Mail", landline_number:"Festnetznummer", landline_prefix:"Festnetzvorwahl",
    mobile_number:"Mobilnummer", mobile_prefix:"Mobilvorwahl", other_number:"Weitere Nummer", other_prefix:"Weitere Vorwahl",
    customer_number:"Kundennummer", name:"Name", termination_date:"Kündigungsdatum", number:"Zählernummer",
    meter_number:"Zählernummer", malo_id:"Marktlokations-ID", malo:"Marktlokations-ID", previous_provider:"Bisheriger Anbieter",
    desired_start_date:"Wunschlieferbeginn", move_in_date:"Einzugsdatum", asap:"Schnellstmögliche Lieferung",
    self_payment:"Selbstzahlung", iban:"IBAN", bic:"BIC", bank_name:"Bank", bank_code:"Bankleitzahl",
    account_number:"Kontonummer", is_different:"Abweichende Rechnungsanschrift", is_company:"Unternehmen",
    company:"Firmenname", scenario_switch:"Anbieterwechsel", scenario_new_move:"Neueinzug",
  };
  const notice = {
    de: ["Auftragsentwurf", "Entwurf speichern", "Entwurf gespeichert.", "Der Entwurf konnte nicht bestätigt werden. Lade den Auftrag erneut."],
    en: ["Order draft", "Save draft", "Draft saved.", "The draft could not be confirmed. Reload the order."],
  };
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function fieldControl(field) {
    if (Array.isArray(field.options) && field.options.length) {
      const input = element("select");
      input.append(new Option("—", ""));
      field.options.forEach((value, index) => input.append(new Option(String(value ?? "—"), String(index))));
      const selected = field.options.findIndex(value => Object.is(value, field.value));
      input.value = selected === -1 ? "" : String(selected);
      return { input, value: () => input.value === "" ? null : field.options[Number(input.value)] };
    }
    const input = element("input");
    input.type = ["checkbox", "date", "email", "tel"].includes(field.inputType) ? field.inputType : "text";
    input.className = "input-field";
    if (input.type === "checkbox") {
      input.checked = field.value === true;
      return { input, value: () => input.checked };
    }
    if (field.inputType === "iban") input.autocapitalize = "characters";
    input.value = String(field.value ?? "");
    return { input, value: () => input.value.trim() || null };
  }

  function render(mount, uuid, manifest, language, saved = false) {
    if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.fields) || !/^[0-9a-f]{64}$/.test(manifest.fingerprint)) {
      throw new Error("Auftrag nicht verfügbar.");
    }
    const [title, saveLabel, savedLabel, failedLabel] = notice[language] || notice.de;
    const form = element("form", "", "survey-card-container");
    form.append(element("h2", title, "survey-question"));
    const controls = [];
    for (const field of manifest.fields) {
      const [group, key] = field.key.split(".");
      const name = key?.startsWith("holder_") ? key.slice("holder_".length) : key;
      const label = element("label", `${key?.startsWith("holder_") ? "Kontoinhaber" : namespaces[group] || group} · ${labels[name] || field.key}`);
      const control = fieldControl(field);
      control.input.name = field.key;
      control.input.disabled = field.readOnly;
      if (field.required) control.input.setAttribute("aria-required", "true");
      label.append(control.input);
      form.append(label);
      if (!field.readOnly) controls.push({field, ...control, initial:control.value()});
    }
    const status = element("p", saved ? savedLabel : "");
    status.setAttribute("role", "status");
    const button = element("button", saveLabel, "btn-start-action");
    button.type = "submit";
    if (controls.length) form.append(button);
    form.append(status);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (button.disabled) return;
      const fields = Object.fromEntries(controls.map(({field, value, initial}) => [field.key, value(), initial])
        .filter(([, value, initial]) => !Object.is(value, initial))
        .map(([key, value]) => [key, value]));
      if (!Object.keys(fields).length) return;
      button.disabled = true;
      for (const control of controls) control.input.disabled = true;
      try {
        const confirmed = await window.C3Order.save(uuid, {
          commandId: crypto.randomUUID(),
          manifestFingerprint: manifest.fingerprint,
          fields,
          confirmations: {},
        });
        render(mount, uuid, confirmed, language, true);
      } catch {
        status.textContent = failedLabel;
      }
    });
    mount.replaceChildren(form);
  }
  window.C5ClosingDraft = Object.freeze({render});
})();
