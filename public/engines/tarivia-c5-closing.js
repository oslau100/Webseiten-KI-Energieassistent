/* Closing display shell derived from the pinned tarivia engine. */
(() => {
  const config = window.SURVEY_CONFIG;
  const query = new URLSearchParams(location.search);
  const state = { uuid: String(query.get("uuid") || "").trim(), locationId: config?.locationId, language: "de" };
  const safeString = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

  const resolveClosingTheme = () => {
    const kundenData = window.KUNDEN_DATA || {};
    const designCfg = kundenData.design_config || {};
    const designSurvey = designCfg.survey || {};
    const closingDesign = kundenData.closing_survey_design || {};
    const settingsSurvey = kundenData.setting_survey_design || {};

    const pick = (...vals) => {
      for (const v of vals) {
        const s = safeString(v);
        if (s) return s;
      }
      return "";
    };

    const primaryColor =
      pick(
        designCfg.brand?.primary_color,
        designSurvey.primary_color,
        designSurvey.choice_card?.selected_border_color,
        closingDesign.primary_color,
        closingDesign.start_button?.bg_color,
        settingsSurvey.primary_color
      ) || "#42f77a";

    const textColor = pick(closingDesign.text_color, designCfg.brand?.text_color) || "#334155";
    const primaryButtonBg =
      pick(
        designSurvey.start_button?.bg_color,
        designSurvey.submit_button?.bg_color,
        closingDesign.start_button?.bg_color,
        closingDesign.submit_button?.bg_color,
        primaryColor
      ) || primaryColor;
    const primaryButtonText =
      pick(
        designSurvey.start_button?.text_color,
        designSurvey.submit_button?.text_color,
        closingDesign.start_button?.text_color,
        closingDesign.submit_button?.text_color
      ) || "#ffffff";

    return { primaryColor, textColor, primaryButtonBg, primaryButtonText };
  };

  const applyClosingTheme = () => {
    const theme = resolveClosingTheme();
    const root = document.documentElement;
    root.style.setProperty("--closing-primary", theme.primaryColor);
    root.style.setProperty("--closing-primary-soft", `${theme.primaryColor}1f`);
    root.style.setProperty("--closing-primary-text", theme.primaryButtonText || theme.textColor || "#334155");
    root.style.setProperty("--btn-bg", theme.primaryButtonBg);
    root.style.setProperty("--btn-text", theme.primaryButtonText);
    root.style.setProperty("--text-color", theme.textColor);
  };

  const languageConfig = window.KUNDEN_DATA?.setting_language_config || {};
  const resolveLanguage = () => {
    const configured = languageConfig.available_languages || languageConfig.active_languages;
    const available = Array.isArray(configured) && configured.length ? configured : Object.keys(errors);
    return [query.get("lang"), state.orderRow?.language, languageConfig.default_language]
      .map(value => safeString(value).toLowerCase()).find(value => available.includes(value)) || "de";
  };
  const errors = {
      de: "Fehler beim Laden. Bitte versuche es erneut.",
      en: "Loading failed. Please try again.",
      tr: "Yükleme başarısız. Lütfen tekrar deneyin.",
      ru: "Ошибка загрузки. Повторите попытку.",
      ar: "فشل التحميل. حاول مرة أخرى.",
      it: "Caricamento non riuscito. Riprova.",
      zh: "加载失败，请重试。",
      hi: "लोड नहीं हुआ। कृपया फिर से प्रयास करें।",
      es: "Error al cargar. Inténtalo de nuevo.",
      fr: "Échec du chargement. Veuillez réessayer.",
      nl: "Laden mislukt. Probeer opnieuw.",
      pl: "Nie udało się załadować. Spróbuj ponownie.",

  };

  const init = async () => {
    applyClosingTheme();
    const mount = document.getElementById("survey-app");
    try {
      if (!window.C3Order?.pilot || window.C3Order.locationId !== state.locationId ||
        !window.C5ClosingDraft || !state.uuid) throw new Error("Auftrag nicht verfügbar.");
      state.orderRow = await window.C3Order.read("closing-view", state.uuid);
      state.language = resolveLanguage();
      const manifest = await window.C3Order.manifest(state.uuid);
      window.C5ClosingDraft.render(mount, state.uuid, manifest, state.language);
    } catch {
      mount.setAttribute("role", "alert");
      mount.textContent = errors[state.language] || errors.de;
    }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
