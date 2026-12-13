function shouldRetrySettingProxy(response, data, attempt) {
  if (attempt !== 0) return false;
  if (data?.ok === false) return data?.error_code === "technical_error";
  return response.status >= 500 || response.status === 408 || response.status === 429;
}

const SETTING_MARKETING_CONSENT_DE = "Ja, ich möchte von {firma} im Rahmen meiner Tarifprüfung und -beratung zu passenden Strom- oder Gastarifen informiert werden und hierzu per E-Mail und gegebenenfalls telefonisch kontaktiert werden. Die Einwilligung ist freiwillig und jederzeit widerrufbar.";
const SETTING_PRIVACY_LABELS = {"de":"Datenschutzerklärung","en":"Privacy Policy","tr":"Gizlilik Politikası","ru":"Политике конфиденциальности","ar":"سياسة الخصوصية","it":"Informativa sulla privacy","zh":"隐私政策","hi":"गोपनीयता नीति","es":"Política de privacidad","fr":"Politique de confidentialité","nl":"Privacybeleid","pl":"Polityce prywatności"};
const SETTING_PRIVACY_INFORMATION = {"de":"Weitere Informationen zum Datenschutz findest du in der {privacy_policy}.","en":"You can find further information about data protection in the {privacy_policy}.","tr":"Veri koruma hakkında daha fazla bilgiyi {privacy_policy}'nda bulabilirsin.","ru":"Дополнительную информацию о защите данных можно найти в {privacy_policy}.","ar":"يمكنك العثور على مزيد من المعلومات حول حماية البيانات في {privacy_policy}.","it":"Ulteriori informazioni sulla protezione dei dati sono disponibili nell'{privacy_policy}.","zh":"有关数据保护的更多信息，请参阅{privacy_policy}。","hi":"डेटा सुरक्षा के बारे में अधिक जानकारी {privacy_policy} में उपलब्ध है।","es":"Encontrarás más información sobre la protección de datos en la {privacy_policy}.","fr":"Tu trouveras de plus amples informations sur la protection des données dans la {privacy_policy}.","nl":"Meer informatie over gegevensbescherming vind je in het {privacy_policy}.","pl":"Więcej informacji na temat ochrony danych znajdziesz w {privacy_policy}."};
function settingPrivacyLabel(language = "de") { return SETTING_PRIVACY_LABELS[language] || SETTING_PRIVACY_LABELS.de; }
function settingPrivacyInformation(language = "de") {
  const template = SETTING_PRIVACY_INFORMATION[language] || SETTING_PRIVACY_INFORMATION.de;
  const parts = template.split("{privacy_policy}");
  return { before: parts[0], after: parts[1] };
}
function normalizeHttpUrl(value) {
  try {
    const parsed = new URL(String(value || "").trim());
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.href : "";
  } catch (_) { return ""; }
}
function settingMarketingDisclosure(config, language = "de") {
  const configured = config?.setting_consent_text;
  let template = typeof configured === "string" ? configured : configured?.[language] || configured?.de || "";
  if (!template || /<a\b|Ich stimme der Datenschutzerklärung zu/i.test(template)) template = SETTING_MARKETING_CONSENT_DE;
  return String(template).replaceAll("{firma}", String(config?.firma || ""));
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { shouldRetrySettingProxy, normalizeHttpUrl, settingMarketingDisclosure, settingPrivacyLabel, settingPrivacyInformation, SETTING_MARKETING_CONSENT_DE, SETTING_PRIVACY_LABELS, SETTING_PRIVACY_INFORMATION };
}

(async function () {
  if (!window.C3Order?.pilot || window.C3Order.locationId !== window.SURVEY_CONFIG?.locationId) return;
  const state = {
    currentStep: "lang_select",
    history: [],
    answers: {},
    language: "de",
    isSubmitting: false,
    providerQueryCache: new Map(),
    providerLabelByCanonical: new Map(),
    sessionId: null,
    existingUuid: "",
    existingSubmissionId: "",
  };

  // -------------------------
  // Utils
  // -------------------------
  const t = (obj) => {
    if (!obj) return "";
    if (typeof obj === "string") return obj;
    return obj[state.language] || obj["de"] || Object.values(obj)[0] || "";
  };

  const design = () =>
    (window.KUNDEN_DATA && window.KUNDEN_DATA.setting_survey_design) || {};
  const serviceCfg = () =>
    (window.KUNDEN_DATA && window.KUNDEN_DATA.service_config) || {};
  const urlCfg = () =>
    (window.KUNDEN_DATA && window.KUNDEN_DATA.url_config) || {};
  const phoneCfg = () =>
    (window.KUNDEN_DATA && window.KUNDEN_DATA.phone_config) || {};

  const escapeHtml = (str) =>
    String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");

  const cryptoRandomId = () => {
    try {
      return crypto.getRandomValues(new Uint32Array(4)).join("-");
    } catch {
      return String(Math.random()).slice(2) + "-" + Date.now();
    }
  };

  const newSubmissionId = () => "sub_" + cryptoRandomId();
  function navigateTop(url) {
    if (!url) return;
    try {
      if (window.top && window.top !== window) {
        window.top.location.href = url;
        return;
      }
    } catch (_) {}
    window.location.href = url;
  }

  // -------------------------
  // Active languages (from setting_language_config)
  // -------------------------
  const getActiveLanguages = () => {
    const cfg = window.KUNDEN_DATA?.setting_language_config || {};
    const arr = cfg.active_languages;
    if (Array.isArray(arr) && arr.length) return arr.map(String);
    return null; // fallback to lang_select.options
  };

  // -------------------------
  // UI labels (12 languages)
  // -------------------------
  const UI = {
    next: {
      de: "Weiter",
      en: "Next",
      tr: "Devam",
      ru: "Далее",
      ar: "التالي",
      it: "Avanti",
      zh: "下一步",
      hi: "आगे",
      es: "Siguiente",
      fr: "Suivant",
      nl: "Volgende",
      pl: "Dalej",
    },
    back: {
      de: "Zurück",
      en: "Back",
      tr: "Geri",
      ru: "Назад",
      ar: "رجوع",
      it: "Indietro",
      zh: "返回",
      hi: "वापस",
      es: "Atrás",
      fr: "Retour",
      nl: "Terug",
      pl: "Wstecz",
    },
    submit: {
      de: "Tarif suchen",
      en: "Search tariff",
      tr: "Tarife ara",
      ru: "Найти тариф",
      ar: "ابحث عن التعرفة",
      it: "Cerca tariffa",
      zh: "搜索费率",
      hi: "टैरिफ़ खोजें",
      es: "Buscar tarifa",
      fr: "Rechercher un tarif",
      nl: "Tarief zoeken",
      pl: "Szukaj taryfy",
    },

    required: {
      de: "Bitte mach eine Angabe, damit wir weitermachen können.",
      en: "Please enter a value so we can continue.",
      tr: "Devam edebilmemiz için lütfen bir değer girin.",
      ru: "Пожалуйста, укажите значение, чтобы продолжить.",
      ar: "يرجى إدخال قيمة للمتابعة.",
      it: "Inserisci un valore per continuare.",
      zh: "请输入内容以继续。",
      hi: "आगे बढ़ने के लिए कृपया मान दर्ज करें।",
      es: "Introduce un valor para continuar.",
      fr: "Veuillez saisir une valeur pour continuer.",
      nl: "Vul een waarde in om door te gaan.",
      pl: "Wpisz wartość, aby kontynuować.",
    },

    invalid: {
      de: "Bitte prüfe deine Eingabe.",
      en: "Please check your input.",
      tr: "Lütfen girdini kontrol et.",
      ru: "Проверьте введённые данные.",
      ar: "يرجى التحقق من الإدخال.",
      it: "Controlla l’inserimento.",
      zh: "请检查你的输入。",
      hi: "कृपया अपनी प्रविष्टि जाँचें।",
      es: "Revisa tu entrada.",
      fr: "Veuillez vérifier votre saisie.",
      nl: "Controleer je invoer.",
      pl: "Sprawdź wpisaną wartość.",
    },

    apiDown: {
      de: "Ort nicht automatisch gefunden – bitte kurz manuell eintragen.",
      en: "Couldn't load the city automatically — please type it in.",
      tr: "Şehir otomatik bulunamadı — lütfen manuel yazın.",
      ru: "Город не удалось загрузить автоматически — введите вручную.",
      ar: "تعذر العثور على المدينة تلقائيًا — أدخلها يدويًا.",
      it: "Impossibile trovare la città automaticamente — inseriscila manualmente.",
      zh: "无法自动获取城市—请手动输入。",
      hi: "शहर स्वतः नहीं मिला — कृपया मैन्युअली दर्ज करें।",
      es: "No se pudo cargar la ciudad automáticamente — escríbela manualmente.",
      fr: "Impossible de trouver la ville automatiquement — saisissez-la manuellement.",
      nl: "Stad niet automatisch gevonden — typ handmatig.",
      pl: "Nie udało się pobrać miasta automatycznie — wpisz ręcznie.",
    },

    emailDomain: {
      de: "Die E-Mail-Domain wirkt ungültig (keine MX-Einträge). Bitte prüfe die Adresse.",
      en: "This email domain seems invalid (no MX records). Please check the address.",
      tr: "E-posta alan adı geçersiz görünüyor (MX kaydı yok). Lütfen kontrol edin.",
      ru: "Домен e-mail недействителен (нет MX-записей). Проверьте адрес.",
      ar: "يبدو نطاق البريد غير صالح (لا توجد سجلات MX). يرجى التحقق من العنوان.",
      it: "Il dominio email sembra non valido (nessun record MX). Controlla l’indirizzo.",
      zh: "邮箱域名似乎无效（没有 MX 记录）。请检查地址。",
      hi: "ईमेल डोमेन अमान्य लगता है (MX रिकॉर्ड नहीं)। कृपया जाँचें।",
      es: "El dominio del email parece inválido (sin registros MX). Revisa la dirección.",
      fr: "Le domaine e-mail semble invalide (pas d’enregistrements MX). Vérifiez l’adresse.",
      nl: "Het e-maildomein lijkt ongeldig (geen MX-records). Controleer het adres.",
      pl: "Domena e-mail wygląda na nieprawidłową (brak rekordów MX). Sprawdź adres.",
    },

    // NOTE: UI.searchError text intentionally removed (per request)

    privacy: {
      de: "Deine Angaben werden verschlüsselt übertragen.",
      en: "Your details are transmitted in encrypted form.",
      tr: "Bilgilerin şifreli olarak iletilir.",
      ru: "Ваши данные передаются в зашифрованном виде.",
      ar: "يتم نقل بياناتك بصورة مشفّرة.",
      it: "I tuoi dati vengono trasmessi in forma cifrata.",
      zh: "你的信息会加密传输。",
      hi: "आपकी जानकारी एन्क्रिप्टेड रूप में भेजी जाती है।",
      es: "Tus datos se transmiten de forma cifrada.",
      fr: "Vos données sont transmises sous forme chiffrée.",
      nl: "Je gegevens worden versleuteld verzonden.",
      pl: "Twoje dane są przesyłane w formie zaszyfrowanej.",
    },

    noLogic: {
      de: "Keine Survey-Logik gefunden.",
      en: "No survey logic found.",
      tr: "Anket mantığı bulunamadı.",
      ru: "Логика опроса не найдена.",
      ar: "لم يتم العثور على منطق الاستبيان.",
      it: "Logica del sondaggio non trovata.",
      zh: "未找到问卷逻辑。",
      hi: "सर्वे लॉजिक नहीं मिला।",
      es: "No se encontró la lógica de la encuesta.",
      fr: "Aucune logique de sondage trouvée.",
      nl: "Geen survey-logica gevonden.",
      pl: "Nie znaleziono logiki ankiety.",
    },

    // Loading steps (slower, “AI-native” rhythm)
    loadingSteps: {
      de: [
        "KI-Suche läuft",
        "Verbrauchsdaten werden eingeordnet",
        "Anbieter in deiner Region werden geprüft",
        "Tarifbedingungen werden verglichen",
        "Mögliche Zusatzkosten werden erkannt",
        "Beste Optionen werden priorisiert",
        "Ergebnis wird vorbereitet",
      ],
      en: [
        "AI search is running",
        "Understanding your usage",
        "Checking providers in your region",
        "Comparing tariff conditions",
        "Detecting potential extra costs",
        "Prioritizing the best options",
        "Preparing your result",
      ],
      tr: [
        "Yapay zekâ araması sürüyor",
        "Tüketiminiz analiz ediliyor",
        "Bölgenizdeki sağlayıcılar kontrol ediliyor",
        "Tarife koşulları karşılaştırılıyor",
        "Olası ek maliyetler tespit ediliyor",
        "En iyi seçenekler önceliklendiriliyor",
        "Sonuç hazırlanıyor",
      ],
      ru: [
        "Идёт поиск ИИ",
        "Анализируем ваш расход",
        "Проверяем поставщиков в регионе",
        "Сравниваем условия тарифов",
        "Выявляем возможные доп. расходы",
        "Выбираем лучшие варианты",
        "Готовим результат",
      ],
      ar: [
        "جاري البحث بالذكاء الاصطناعي",
        "تحليل استهلاكك",
        "التحقق من المزوّدين في منطقتك",
        "مقارنة شروط التعرفات",
        "اكتشاف التكاليف الإضافية المحتملة",
        "ترتيب أفضل الخيارات",
        "تجهيز النتيجة",
      ],
      it: [
        "Ricerca AI in corso",
        "Analisi dei consumi",
        "Verifica fornitori nella tua zona",
        "Confronto condizioni tariffarie",
        "Rilevamento costi extra",
        "Priorità alle migliori opzioni",
        "Preparazione risultato",
      ],
      zh: [
        "AI 正在搜索",
        "正在理解你的用量",
        "检查你所在地区的供应商",
        "对比费率条件",
        "识别潜在附加费用",
        "优先排序最佳方案",
        "正在生成结果",
      ],
      hi: [
        "AI खोज चल रही है",
        "आपके उपयोग का विश्लेषण",
        "आपके क्षेत्र के प्रदाताओं की जाँच",
        "टैरिफ़ शर्तों की तुलना",
        "संभावित अतिरिक्त खर्च पहचानना",
        "सबसे अच्छे विकल्प प्राथमिकता",
        "परिणाम तैयार हो रहा है",
      ],
      es: [
        "Búsqueda con IA en curso",
        "Analizando tu consumo",
        "Revisando proveedores en tu zona",
        "Comparando condiciones",
        "Detectando costes extra",
        "Priorizando las mejores opciones",
        "Preparando el resultado",
      ],
      fr: [
        "Recherche IA en cours",
        "Analyse de votre consommation",
        "Vérification des fournisseurs locaux",
        "Comparaison des conditions",
        "Détection des frais supplémentaires",
        "Priorisation des meilleures options",
        "Préparation du résultat",
      ],
      nl: [
        "AI-zoekopdracht loopt",
        "Je verbruik wordt geanalyseerd",
        "Aanbieders in jouw regio controleren",
        "Tariefvoorwaarden vergelijken",
        "Mogelijke extra kosten detecteren",
        "Beste opties prioriteren",
        "Resultaat voorbereiden",
      ],
      pl: [
        "Trwa wyszukiwanie AI",
        "Analiza zużycia",
        "Sprawdzanie dostawców w regionie",
        "Porównywanie warunków taryf",
        "Wykrywanie możliwych dopłat",
        "Priorytetyzacja najlepszych opcji",
        "Przygotowanie wyniku",
      ],
    },
  };

  const ui = (key) => {
    const d = design();
    const labels = d.ui_labels || {};
    if (labels[key]) return t(labels[key]);
    const obj = UI[key] || {};
    return obj[state.language] || obj.de || key;
  };

  // -------------------------
  // Language meta (12)
  // -------------------------
  const langMeta = () => ({
    de: { label: "Deutsch", flag: "https://flagcdn.com/w160/de.png" },
    en: { label: "English", flag: "https://flagcdn.com/w160/gb.png" },
    tr: { label: "Türkçe", flag: "https://flagcdn.com/w160/tr.png" },
    ru: { label: "Русский", flag: "https://flagcdn.com/w160/ru.png" },
    ar: { label: "العربية", flag: "https://flagcdn.com/w160/sa.png" },
    it: { label: "Italiano", flag: "https://flagcdn.com/w160/it.png" },
    zh: { label: "中文", flag: "https://flagcdn.com/w160/cn.png" },
    hi: { label: "हिन्दी", flag: "https://flagcdn.com/w160/in.png" },
    es: { label: "Español", flag: "https://flagcdn.com/w160/es.png" },
    fr: { label: "Français", flag: "https://flagcdn.com/w160/fr.png" },
    nl: { label: "Nederlands", flag: "https://flagcdn.com/w160/nl.png" },
    pl: { label: "Polski", flag: "https://flagcdn.com/w160/pl.png" },
  });

  // -------------------------
  // Logic (JSONB)
  // -------------------------
  const getLogic = () =>
    Array.isArray(window.KUNDEN_DATA?.setting_survey_logic)
      ? window.KUNDEN_DATA.setting_survey_logic
      : [];

  const stepById = (id) => getLogic().find((s) => String(s.id) === String(id));

  const normalizeLanguageCode = (value) => String(value || "").trim().toLowerCase();

  const isInitialLanguageStep = (step) =>
    !!step && (step.type === "language_selector" || String(step.id) === "lang_select");

  const getLanguageOptions = (step) => {
    if (!step || !Array.isArray(step.options)) return [];
    return step.options
      .map((option) => {
        if (typeof option === "string") return option;
        if (!option || typeof option !== "object") return "";
        return option.value ?? option.id ?? "";
      })
      .map(normalizeLanguageCode)
      .filter(Boolean);
  };

  const getValidLanguagesForStep = (step) => {
    const cfgActive = getActiveLanguages();
    const configured = Array.isArray(cfgActive)
      ? cfgActive.map(normalizeLanguageCode).filter(Boolean)
      : [];
    const options = getLanguageOptions(step);
    const supported = new Set(Object.keys(langMeta()).map(normalizeLanguageCode));
    const source = configured.length ? configured : options;
    const languages = (source.length ? source : Array.from(supported)).filter((lang) =>
      supported.has(lang)
    );
    return new Set(languages);
  };

  // -------------------------
  // Payload mapping (answers_by_internal_name_de)
  // -------------------------
  const sanitizeKey = (k) => String(k || "").trim();

  const normalizeAnswerForPayload = (val) => {
    if (val == null) return null;
    if (typeof val === "object" && !Array.isArray(val)) return val;
    return val;
  };

  const buildAnswersByInternalNameDe = () => {
    const out = {};
    const logic = getLogic();

    for (const step of logic) {
      const key = sanitizeKey(step.internal_name_de);
      if (!key) continue;

      const raw = state.answers?.[step.id];
      if (raw === undefined) continue;

      out[key] = normalizeAnswerForPayload(raw);
    }

    return out;
  };

  // -------------------------
  // Units (unchanged)
  // -------------------------
  const unitLabel = (unitKey, value) => {
    const n = Number(value);
    const isOne = Number.isFinite(n) && Math.abs(n - 1) < 1e-9;

    if (unitKey === "days") {
      const forms = {
        de: { one: "Tag", other: "Tage" },
        en: { one: "day", other: "days" },
        tr: { one: "Gün", other: "Gün" },
        ru: { one: "день", other: "дней" },
        ar: { one: "يوم", other: "أيام" },
        it: { one: "giorno", other: "giorni" },
        zh: { one: "天", other: "天" },
        hi: { one: "दिन", other: "दिन" },
        es: { one: "día", other: "días" },
        fr: { one: "jour", other: "jours" },
        nl: { one: "dag", other: "dagen" },
        pl: { one: "dzień", other: "dni" },
      };
      const f = forms[state.language] || forms.de;
      return isOne ? f.one : f.other;
    }

    if (unitKey === "people") {
      const forms = {
        de: { one: "Person", other: "Personen" },
        en: { one: "Person", other: "People" },
        tr: { one: "Kişi", other: "Kişi" },
        ru: { one: "человек", other: "человек" },
        ar: { one: "شخص", other: "أشخاص" },
        it: { one: "persona", other: "persone" },
        zh: { one: "人", other: "人" },
        hi: { one: "व्यक्ति", other: "लोग" },
        es: { one: "persona", other: "personas" },
        fr: { one: "personne", other: "personnes" },
        nl: { one: "persoon", other: "personen" },
        pl: { one: "osoba", other: "osób" },
      };
      const f = forms[state.language] || forms.de;
      return isOne ? f.one : f.other;
    }

    return "";
  };

  const getInputMeta = (step) => {
    const subtype = step.subtype || "text";

    const phRaw = t(step.placeholder || "");
    let placeholder = phRaw;

    let unit = "";
    if (typeof step.unit === "string") unit = step.unit;
    else if (step.unit && typeof step.unit === "object") unit = t(step.unit);

    if (!unit && subtype === "number" && phRaw && phRaw.length <= 8) {
      unit = phRaw;
      placeholder = "";
    }

    if (subtype === "currency") {
      unit = "€";
      placeholder = "";
    }

    if (subtype === "number") {
      const q = t(step.question || "").toLowerCase();
      if (!unit && q.includes("kwh")) unit = "kWh";
    }

    let unitKey = "";
    const unitNorm = String(unit || "").trim().toLowerCase();
    if (unitNorm) {
      const dayTokens = [
        "tag",
        "tage",
        "day",
        "days",
        "gün",
        "день",
        "дней",
        "дня",
        "يوم",
        "أيام",
        "giorno",
        "giorni",
        "día",
        "días",
        "jour",
        "jours",
        "dag",
        "dagen",
        "dzień",
        "dni",
        "天",
        "दिन",
      ];
      const peopleTokens = [
        "person",
        "personen",
        "people",
        "kişi",
        "kisi",
        "человек",
        "люди",
        "شخص",
        "أشخاص",
        "persona",
        "persone",
        "personas",
        "personne",
        "personnes",
        "persoon",
        "osoba",
        "osób",
        "人",
      ];
      if (dayTokens.includes(unitNorm)) unitKey = "days";
      if (peopleTokens.includes(unitNorm)) unitKey = "people";
    }

    return {
      subtype,
      placeholder,
      unit,
      unitKey,
      min: step.min ?? null,
      max: step.max ?? null,
    };
  };

  const displayUnit = (meta, value) => {
    if (!meta?.unit) return "";
    const label = meta.unitKey ? unitLabel(meta.unitKey, value) : "";
    return label || meta.unit;
  };

  // -------------------------
  // Currency UX (unchanged)
  // -------------------------
  const normalizeCurrencyInput = (raw) => {
    let s = String(raw || "").replace(/[^\d,\.]/g, "").replace(/\./g, ",");
    const firstComma = s.indexOf(",");
    if (firstComma !== -1) {
      s = s.slice(0, firstComma + 1) + s.slice(firstComma + 1).replace(/,/g, "");
      const left = s.slice(0, firstComma);
      const right = s.slice(firstComma + 1).slice(0, 2);
      s = left + "," + right;
    }
    return s;
  };

  const currencyDisplayToCents = (display) => {
    const s = String(display || "").trim();
    if (!s) return null;
    const norm = s.replace(/\./g, "").replace(",", ".");
    const n = Number(norm);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100);
  };

  const centsToFormatted = (cents) => {
    if (cents == null || !Number.isFinite(cents)) return "";
    const euro = cents / 100;
    return euro.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };

  const normalizeProviderSearchText = (value) => {
    return String(value || "")
      .toLowerCase()
      .trim()
      .replace(/ä/g, "ae")
      .replace(/ö/g, "oe")
      .replace(/ü/g, "ue")
      .replace(/ß/g, "ss")
      .replace(/[._]/g, " ")
      .replace(/[-/]/g, " ")
      .replace(/\s+/g, " ");
  };

  // -------------------------
  // Provider search
  // -------------------------
  const queryProviders = async (term) => {
    const q = String(term || "").trim().toLowerCase();
    if (q.length < 1) return [];
    if (state.providerQueryCache.has(q)) return state.providerQueryCache.get(q);

    const mapProvider = (x) => {
      const name = String(x?.name || "").trim();
      const display_name = String(x?.display_name || "").trim();
      const aliases = Array.isArray(x?.aliases) ? x.aliases.filter(Boolean).map(String) : [];
      const search_text = String(x?.search_text || "").trim();
      const search_compact = String(x?.search_compact || "").trim();
      if (!name) return null;
      return {
        label: display_name || name,
        value: name,
        name,
        display_name: display_name || null,
        aliases,
        search_text,
        search_compact,
      };
    };

    try {
      const client = supabase.createClient(
        window.SURVEY_CONFIG.supabaseUrl,
        window.SURVEY_CONFIG.supabaseKey
      );
      const compactProviderSearchText = (value) =>
        normalizeProviderSearchText(value).replace(/[^a-z0-9]/g, "");
      const sanitizeVariant = (value) =>
        String(value || "")
          .replace(/[%_,]/g, "")
          .trim();
      const staticOtherProvider = {
        label: "Anderer Anbieter",
        value: "Anderer Anbieter",
        name: "Anderer Anbieter",
        display_name: null,
        aliases: [],
        search_text: "",
        search_compact: "",
      };
      const getOtherProvider = async (seedProviders = []) => {
        let fallbackProvider = (seedProviders || []).find((p) => p.value === "Anderer Anbieter") || null;
        if (!fallbackProvider) {
          const otherResult = await client
            .from("anbieter")
            .select("name, display_name, aliases, search_text, search_compact")
            .eq("name", "Anderer Anbieter")
            .maybeSingle();
          if (otherResult?.error) {
            console.warn("Provider fallback fetch failed, using static fallback", otherResult.error);
          }
          fallbackProvider = mapProvider(otherResult?.data) || staticOtherProvider;
        }
        return fallbackProvider;
      };

      if (q.length === 1) {
        const onlyOther = [await getOtherProvider()];
        onlyOther.forEach((p) => {
          if (p?.value && p?.label) state.providerLabelByCanonical.set(String(p.value), String(p.label));
        });
        state.providerQueryCache.set(q, onlyOther);
        return onlyOther;
      }

      const rawInput = sanitizeVariant(q);
      const normalizedInput = sanitizeVariant(normalizeProviderSearchText(rawInput));
      const compactInput = sanitizeVariant(compactProviderSearchText(rawInput));
      const normalizedNoSeparators = sanitizeVariant(normalizedInput.replace(/[^a-z0-9]/g, ""));
      const variants = Array.from(
        new Set(
          [
            rawInput,
            normalizedInput,
            sanitizeVariant(normalizedInput.replace(/\s+/g, "-")),
            sanitizeVariant(normalizedInput.replace(/-/g, " ")),
            normalizedNoSeparators,
            compactInput,
          ].filter(Boolean)
        )
      );

      const exactPrefixOr = variants.length
        ? variants
            .flatMap((v) => {
              const pattern = `${v}%`;
              return [`display_name.ilike.${pattern}`, `name.ilike.${pattern}`];
            })
            .join(",")
        : "";
      const searchTextOr = variants.length
        ? variants
            .flatMap((v) => {
              const pattern = `%${v}%`;
              return [`search_text.ilike.${pattern}`];
            })
            .join(",")
        : "";
      const searchCompactOr = compactInput ? `search_compact.ilike.%${compactInput}%` : "";

      const [exactPrefixResult, searchCompactPrefixResult, searchTextResult, searchCompactResult, aliasResult] = await Promise.all([
        exactPrefixOr
          ? client
              .from("anbieter")
              .select("name, display_name, aliases, search_text, search_compact")
              .or(exactPrefixOr)
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
        compactInput
          ? client
              .from("anbieter")
              .select("name, display_name, aliases, search_text, search_compact")
              .ilike("search_compact", `${compactInput}%`)
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
        searchTextOr
          ? client
              .from("anbieter")
              .select("name, display_name, aliases, search_text, search_compact")
              .or(searchTextOr)
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
        searchCompactOr
          ? client
              .from("anbieter")
              .select("name, display_name, aliases, search_text, search_compact")
              .or(searchCompactOr)
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
        variants.length
          ? client
              .from("anbieter")
              .select("name, display_name, aliases, search_text, search_compact")
              .or(variants.map((v) => `aliases::text.ilike.%${v}%`).join(","))
              .limit(50)
          : Promise.resolve({ data: [], error: null }),
      ]);

      if (exactPrefixResult?.error) {
        console.warn("Provider exact/prefix search failed, continuing with other results", exactPrefixResult.error);
      }
      if (searchTextResult?.error) {
        console.warn("Provider search_text query failed, continuing with other results", searchTextResult.error);
      }
      if (searchCompactPrefixResult?.error) {
        console.warn("Provider search_compact prefix query failed, continuing with other results", searchCompactPrefixResult.error);
      }
      if (searchCompactResult?.error) {
        console.warn("Provider search_compact query failed, continuing with other results", searchCompactResult.error);
      }
      if (aliasResult?.error) {
        console.warn("Provider alias search failed, continuing with base results", aliasResult.error);
      }
      const exactPrefixData = exactPrefixResult?.error ? [] : exactPrefixResult?.data || [];
      const searchCompactPrefixData = searchCompactPrefixResult?.error ? [] : searchCompactPrefixResult?.data || [];
      const searchTextData = searchTextResult?.error ? [] : searchTextResult?.data || [];
      const searchCompactData = searchCompactResult?.error ? [] : searchCompactResult?.data || [];
      const aliasData = aliasResult?.error ? [] : aliasResult?.data || [];

      const dedup = new Map();
      [...(exactPrefixData || []), ...(searchCompactPrefixData || []), ...(searchTextData || []), ...(searchCompactData || []), ...aliasData]
        .map(mapProvider)
        .filter(Boolean)
        .forEach((provider) => {
          dedup.set(provider.value, provider);
        });

      const normalizedVariants = Array.from(
        new Set(
          [normalizedInput, ...variants.map((v) => sanitizeVariant(normalizeProviderSearchText(v)))].filter(Boolean)
        )
      );
      const compactVariants = Array.from(
        new Set([compactInput, ...variants.map((v) => sanitizeVariant(compactProviderSearchText(v)))].filter(Boolean))
      );
      const aliasMatches = (provider, fnNormalized, fnCompact) =>
        (provider.aliases || []).some((alias) => {
          const normalizedAlias = sanitizeVariant(normalizeProviderSearchText(alias));
          const compactAlias = sanitizeVariant(compactProviderSearchText(alias));
          return (
            normalizedVariants.some((input) => fnNormalized(normalizedAlias, input)) ||
            compactVariants.some((input) => fnCompact(compactAlias, input))
          );
        });
      const fieldMatches = (provider, fnNormalized, fnCompact) => {
        const fields = [provider.label, provider.display_name, provider.name].filter(Boolean);
        return fields.some((field) => {
          const normalizedField = sanitizeVariant(normalizeProviderSearchText(field));
          const compactField = sanitizeVariant(compactProviderSearchText(field));
          return (
            normalizedVariants.some((input) => fnNormalized(normalizedField, input)) ||
            compactVariants.some((input) => fnCompact(compactField, input))
          );
        });
      };
      const rankProvider = (provider) => {
        const providerSearchText = sanitizeVariant(normalizeProviderSearchText(provider.search_text || ""));
        const providerSearchCompact = sanitizeVariant(compactProviderSearchText(provider.search_compact || ""));
        if (fieldMatches(provider, (field, input) => field === input, () => false)) return 0;
        if (fieldMatches(provider, () => false, (field, input) => field === input)) return 1;
        if (aliasMatches(provider, (field, input) => field === input, () => false)) return 2;
        if (aliasMatches(provider, () => false, (field, input) => field === input)) return 3;
        if (fieldMatches(provider, (field, input) => field.startsWith(input), () => false)) return 4;
        if (fieldMatches(provider, () => false, (field, input) => field.startsWith(input))) return 5;
        if (aliasMatches(provider, (field, input) => field.startsWith(input), () => false)) return 6;
        if (aliasMatches(provider, () => false, (field, input) => field.startsWith(input))) return 7;
        if (normalizedInput && providerSearchText.startsWith(normalizedInput)) return 8;
        if (compactInput && providerSearchCompact.startsWith(compactInput)) return 9;
        if (compactInput && providerSearchCompact.includes(compactInput)) return 10;
        if (normalizedInput && providerSearchText.includes(normalizedInput)) return 11;
        return 99;
      };

      const out = Array.from(dedup.values()).sort((a, b) => {
        const rankDiff = rankProvider(a) - rankProvider(b);
        if (rankDiff !== 0) return rankDiff;
        return String(a.label || "").localeCompare(String(b.label || ""), "de");
      });

      const fallbackProvider = await getOtherProvider(out);

      const normalProviders = out.filter((p) => p.value !== "Anderer Anbieter").slice(0, 11);
      const limited = [...normalProviders, fallbackProvider].filter(
        (provider, idx, arr) => arr.findIndex((p) => p.value === provider.value) === idx
      );
      limited.forEach((p) => {
        if (p?.value && p?.label) state.providerLabelByCanonical.set(String(p.value), String(p.label));
      });
      state.providerQueryCache.set(q, limited);
      return limited;
    } catch (error) {
      console.warn("Provider search failed, returning fallback provider", error);
      const fallback = {
        label: "Anderer Anbieter",
        value: "Anderer Anbieter",
        name: "Anderer Anbieter",
        display_name: null,
        aliases: [],
        search_text: "",
        search_compact: "",
      };
      state.providerLabelByCanonical.set(String(fallback.value), String(fallback.label));
      const fallbackOnly = [fallback];
      state.providerQueryCache.set(q, fallbackOnly);
      return fallbackOnly;
    }
  };

  // ZIP -> City helper (unchanged)
  const fetchCitiesByZip = async (zip) => {
    const z = String(zip || "").trim();
    if (!/^\d{5}$/.test(z)) return [];
    try {
      const zipApiBase =
        String(serviceCfg().zip_api_base || "https://api.zippopotam.us/de").replace(/\/+$/, "");
      const res = await fetch(`${zipApiBase}/${encodeURIComponent(z)}`);
      if (!res.ok) throw new Error("zip api fail");
      const data = await res.json();
      const places = data.places || [];
      const cities = places.map((p) => p["place name"]).filter(Boolean);
      return Array.from(new Set(cities)).sort((a, b) => a.localeCompare(b));
    } catch {
      return [];
    }
  };

  // Email MX check (unchanged)
  const hasMxRecords = async (domain) => {
    try {
      const mxApiBase = String(serviceCfg().mx_api_base || "https://dns.google/resolve").trim();
      const resp = await fetch(
        `${mxApiBase}?name=${encodeURIComponent(domain)}&type=MX`
      );
      if (!resp.ok) return true;
      const data = await resp.json();
      return Array.isArray(data.Answer) && data.Answer.length > 0;
    } catch {
      return true;
    }
  };

  // -------------------------
  // UI helpers
  // -------------------------
  const showError = (msg) => {
    const el = document.getElementById("survey-error");
    if (!el) return;
    if (!msg) {
      el.textContent = "";
      el.classList.add("hidden-v");
      return;
    }
    el.textContent = msg;
    el.classList.remove("hidden-v");
  };

  // -------------------------
  // Submit loading screen (AI-native: soft fade + ellipsis pulse, slower)
  // -------------------------
  const getLoadingSteps = () => {
    const steps = UI.loadingSteps?.[state.language] || UI.loadingSteps?.de || [];
    return Array.isArray(steps) && steps.length ? steps : ["KI-Suche läuft"];
  };

  const showSubmitLoadingScreen = () => {
    const primary =
      getComputedStyle(document.documentElement)
        .getPropertyValue("--primary-color")
        ?.trim() || "#00ff9d";

    const overlay = document.createElement("div");
    overlay.id = "tb-submit-loading";
    overlay.innerHTML = `
      <div class="tb-loading-simple">
        <div class="modern-spinner"></div>
        <div class="status-text" id="status-step">${escapeHtml(getLoadingSteps()[0])}</div>
      </div>
      <style>
        #tb-submit-loading{
          position:fixed; inset:0; z-index:99999;
          background: rgba(255,255,255,0.96);
          display:flex; align-items:center; justify-content:center;
          padding:24px;
        }
        .tb-loading-simple{
          width:100%;
          max-width:520px;
          display:flex;
          flex-direction:column;
          align-items:center;
          justify-content:center;
        }
        .modern-spinner {
          width: 48px;
          height: 48px;
          margin: 32px auto;
          border: 6px solid #eee;
          border-top: 6px solid ${escapeHtml(primary)};
          border-radius: 50%;
          animation: modern-spin 1.35s linear infinite; /* slower & calmer */
          display: block;
          will-change: transform;
        }
        @keyframes modern-spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }

        .status-text {
          text-align: center;
          font-size: 18px;
          color: #111111;
          font-family: 'Poppins', system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
          margin-top: 16px;
          min-height: 30px;
          font-weight: 600;
          letter-spacing: 0.2px;
          line-height: 1.35;
          transition: opacity 260ms ease, transform 260ms ease;
          opacity: 1;
          transform: translateY(0px);
        }
        .status-text.is-fading {
          opacity: 0;
          transform: translateY(2px);
        }
      </style>
    `;

    document.body.appendChild(overlay);

    const statusEl = overlay.querySelector("#status-step");
    const steps = getLoadingSteps();

    // “ChatGPT-like” thinking: calm ellipsis pulse appended to same text node (no extra elements).
    let ellipsisTimer = null;
    let ellipsisCount = 0;
    let currentBase = steps[0] || "";
    const applyText = (base) => {
      currentBase = String(base || "");
      ellipsisCount = 0;
      if (statusEl) statusEl.textContent = currentBase;
    };

    const startEllipsis = () => {
      if (!statusEl) return;
      if (ellipsisTimer) clearInterval(ellipsisTimer);
      ellipsisTimer = setInterval(() => {
        ellipsisCount = (ellipsisCount + 1) % 4; // 0..3
        const dots = ellipsisCount === 0 ? "" : ".".repeat(ellipsisCount);
        statusEl.textContent = currentBase + dots;
      }, 520); // calm pulse
    };

    const stopEllipsis = () => {
      if (ellipsisTimer) clearInterval(ellipsisTimer);
      ellipsisTimer = null;
    };

    const fadeTo = async (nextText) => {
      if (!statusEl) return;
      statusEl.classList.add("is-fading");
      await new Promise((r) => setTimeout(r, 260));
      applyText(nextText);
      statusEl.classList.remove("is-fading");
    };

    applyText(steps[0] || "");
    startEllipsis();

    // Slower step cadence (AI-native)
    const stepMs = (idx) => {
      if (idx === 0) return 2600;
      if (idx === 1) return 3000;
      if (idx === 2) return 3200;
      if (idx === 3) return 3400;
      if (idx === 4) return 3400;
      if (idx === 5) return 3200;
      return 3000;
    };

    const animationPromise = (async () => {
      for (let i = 0; i < steps.length; i++) {
        if (i > 0) await fadeTo(steps[i]);
        await new Promise((r) => setTimeout(r, stepMs(i)));
      }
      // keep last text calmly pulsing until promise resolves (but we still end here)
      stopEllipsis();
      if (statusEl) statusEl.textContent = currentBase + "...";
    })();

    const setStatus = (msg) => {
      // keep API, but don't show any "Ups/Oops" message anymore (per request)
      stopEllipsis();
      if (statusEl) statusEl.textContent = String(msg || "");
    };

    return { overlay, animationPromise, setStatus };
  };

  // -------------------------
  // Footer render
  // -------------------------
  const renderFooter = (step) => {
    if (step.type === "language_selector") return "";
    const isInput = [
      "text_input",
      "provider_search",
      "select",
      "address_input",
      "multiple_choice",
      "contact_form",
    ].includes(step.type);
    if (!isInput) return "";

    const isFinal = step.next === "END";
    const label = isFinal ? ui("submit") : ui("next");

    return `
      <button id="survey-primary-btn" class="btn-start-action">${escapeHtml(label)}</button>
      ${
        step.type === "contact_form"
          ? `<div class="privacy-note"><span class="privacy-note-content"><span class="privacy-lock" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false"><rect width="16" height="11" x="4" y="11" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg></span><span class="privacy-note-text">${escapeHtml(
              ui("privacy")
            )}</span></span></div>`
          : ``
      }
    `;
  };

  // -------------------------
  // Render content
  // -------------------------
  const renderContent = (step) => {
    if (step.type === "language_selector") {
      const meta = langMeta();
      const cfgActive = getActiveLanguages();
      const activeSet = cfgActive
        ? new Set(cfgActive)
        : new Set(
            Array.isArray(step.options) ? step.options.map((o) => String(o.value)) : []
          );
      const order = ["de", "en", "tr", "ru", "ar", "it", "zh", "hi", "es", "fr", "nl", "pl"];

      return `
        <div class="language-grid">
          ${order
            .map((k) => {
              const m = meta[k];
              const isActive = activeSet.has(k);
              return `
              <div class="lang-card ${!isActive ? "lang-disabled" : ""} ${
                state.language === k ? "selected-border" : ""
              }"
                   data-lang="${k}" ${!isActive ? 'aria-disabled="true"' : ""}>
                ${!isActive ? `<span class="lang-soon-badge" aria-hidden="true"></span>` : ``}
                <img src="${escapeHtml(m.flag)}" class="flag-icon" />
                <div class="lang-label">${escapeHtml(m.label)}</div>
              </div>
            `;
            })
            .join("")}
        </div>
      `;
    }

    if (step.type === "single_choice") {
      const options = Array.isArray(step.options) ? step.options : [];
      const selectedVal =
        state.answers[step.id] != null ? String(state.answers[step.id]) : null;

      return options
        .map((opt) => {
          const isSel = selectedVal !== null && String(opt.value) === selectedVal;
          return `
          <div class="animated-card ${isSel ? "selected-border" : ""}"
               data-next="${escapeHtml(opt.next || step.next || "")}"
               data-val="${escapeHtml(opt.value)}">
            <span>${escapeHtml(t(opt.label))}</span>
            <svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>
          </div>
        `;
        })
        .join("");
    }

    if (step.type === "multiple_choice") {
      const options = Array.isArray(step.options) ? step.options : [];
      const prev = state.answers[step.id] || [];
      const set = new Set(Array.isArray(prev) ? prev.map(String) : []);
      return options
        .map((opt) => {
          const selected = set.has(String(opt.value));
          return `
          <div class="animated-card multi-choice-card ${selected ? "selected-border" : ""}"
               data-multi="1" data-val="${escapeHtml(opt.value)}">
            <span>${escapeHtml(t(opt.label))}</span>
          </div>
        `;
        })
        .join("");
    }

    if (step.type === "select") {
      const options = Array.isArray(step.options) ? step.options : [];
      const prev = state.answers[step.id] || "";
      return `
        <div class="input-container">
          <select id="select-input" class="modern-input select-left">
            <option value="">${escapeHtml(t(step.placeholder || ""))}</option>
            ${options
              .map(
                (opt) => `
              <option value="${escapeHtml(opt.value)}" ${
                  String(prev) === String(opt.value) ? "selected" : ""
                }>
                ${escapeHtml(t(opt.label))}
              </option>
            `
              )
              .join("")}
          </select>
        </div>
      `;
    }

    if (step.type === "address_input") {
      const prev = state.answers[step.id] || {};
      const zipLabel = t(step.fields?.find((f) => f.id === "zip")?.label) || "PLZ";
      const cityLabel = t(step.fields?.find((f) => f.id === "city")?.label) || "Stadt";

      return `
        <div class="input-container address-stack">
          <input id="addr-zip" class="modern-input" placeholder="${escapeHtml(
            zipLabel
          )}" value="${escapeHtml(
        prev.zip || ""
      )}" inputmode="numeric" autocomplete="postal-code" />

          <div id="addr-city-suggest-wrap" class="hidden-v address-suggest-wrap">
            <input id="addr-city-display" class="modern-input" placeholder="${escapeHtml(
              cityLabel
            )}" value="${escapeHtml(prev.city || "")}" autocomplete="off" />
            <div id="addr-city-suggestions" class="suggestions-box hidden-v"></div>
          </div>

          <input id="addr-city" class="modern-input" placeholder="${escapeHtml(
            cityLabel
          )}" value="${escapeHtml(prev.city || "")}" autocomplete="address-level2" />
        </div>
      `;
    }

    if (step.type === "text_input" || step.type === "provider_search") {
      const meta = getInputMeta(step);
      const prev = state.answers[step.id];
      const prevVal =
        meta.subtype === "currency" && prev && typeof prev === "object" && prev.display
          ? prev.display
          : prev != null
          ? String(prev)
          : "";

      const ph = meta.unit ? "" : meta.placeholder || "";

      return `
        <div class="input-container">
          <input
            id="survey-input"
            class="modern-input ${meta.unit ? "has-unit" : ""} ${
        step.type === "provider_search" ? "text-left" : ""
      }"
            placeholder="${escapeHtml(ph)}"
            value="${escapeHtml(prevVal)}"
            inputmode="${escapeHtml(meta.subtype === "number" ? "numeric" : "text")}"
            autocomplete="off"
          />
          ${
            meta.unit
              ? `<span id="unit-badge" class="unit-badge-black">${escapeHtml(
                  displayUnit(meta, meta.subtype === "currency" ? 0 : Number(prevVal) || 0)
                )}</span>`
              : ""
          }
          ${
            step.type === "provider_search"
              ? `<div id="provider-suggestions" class="suggestions-box hidden-v"></div>`
              : ""
          }
        </div>
      `;
    }

    if (step.type === "contact_form") {
      const prev = state.answers[step.id] || {};
      const privacyUrl = normalizeHttpUrl(urlCfg().privacy_url) || normalizeHttpUrl(window.KUNDEN_DATA?.datenschutz_url);
      const consentText = settingMarketingDisclosure(window.KUNDEN_DATA, state.language);
      const privacyInformation = settingPrivacyInformation(state.language);

      const fallbackSalutations = [
        {
          value: "herr",
          label: {
            de: "Herr",
            en: "Mr",
            tr: "Bay",
            ru: "Г-н",
            ar: "السيد",
            it: "Sig.",
            zh: "先生",
            hi: "श्री",
            es: "Sr.",
            fr: "M.",
            nl: "Dhr.",
            pl: "Pan",
          },
        },
        {
          value: "frau",
          label: {
            de: "Frau",
            en: "Ms",
            tr: "Bayan",
            ru: "Г-жа",
            ar: "السيدة",
            it: "Sig.ra",
            zh: "女士",
            hi: "श्रीमती",
            es: "Sra.",
            fr: "Mme",
            nl: "Mevr.",
            pl: "Pani",
          },
        },
        {
          value: "divers",
          label: {
            de: "Divers",
            en: "Other",
            tr: "Diğer",
            ru: "Другое",
            ar: "آخر",
            it: "Altro",
            zh: "其他",
            hi: "अन्य",
            es: "Otro",
            fr: "Autre",
            nl: "Anders",
            pl: "Inne",
          },
        },
      ];

      const salField = step.fields?.find((f) => f.id === "salutation");
      const salLabel = t(salField?.label) || (state.language === "de" ? "Anrede" : "Salutation");
      const salOptions =
        salField?.options && salField.options.length ? salField.options : fallbackSalutations;

      const firstLabel = t(step.fields?.find((f) => f.id === "first")?.label) || "Vorname";
      const lastLabel = t(step.fields?.find((f) => f.id === "last")?.label) || "Nachname";
      const emailLabel = t(step.fields?.find((f) => f.id === "email")?.label) || "E-Mail";
      const phoneLabel = t(step.fields?.find((f) => f.id === "phone")?.label) || "Telefon";

      return `
        <div class="contact-form">
          <select id="c-salutation" class="modern-input select-left">
            <option value="">${escapeHtml(salLabel)}</option>
            ${salOptions
              .map(
                (o) => `
              <option value="${escapeHtml(o.value)}" ${
                  String(prev.salutation || "") === String(o.value) ? "selected" : ""
                }>${escapeHtml(t(o.label))}</option>
            `
              )
              .join("")}
          </select>

          <input id="c-first" class="modern-input text-left" placeholder="${escapeHtml(
            firstLabel
          )}" value="${escapeHtml(prev.first || "")}" autocomplete="given-name" />
          <input id="c-last" class="modern-input text-left" placeholder="${escapeHtml(
            lastLabel
          )}" value="${escapeHtml(prev.last || "")}" autocomplete="family-name" />
          <input id="c-email" class="modern-input text-left" placeholder="${escapeHtml(
            emailLabel
          )}" value="${escapeHtml(prev.email || "")}" inputmode="email" autocomplete="email" />

          <div class="phone-wrap">
            <div class="phone-prefix">
              <img class="phone-flag-img" src="${escapeHtml(String(phoneCfg().flag_url || "https://flagcdn.com/w40/de.png"))}" />
              <span class="phone-code">${escapeHtml(String(phoneCfg().dial_prefix || "+49"))}</span>
            </div>
            <input id="c-phone" class="modern-input phone-input text-left" placeholder="${escapeHtml(
              phoneLabel
            )}" value="${escapeHtml(prev.phone_local || "")}" />
          </div>

          <div class="consent-row">
            <input id="c-consent" type="checkbox" ${prev.marketing_consent ? "checked" : ""} />
            <div class="consent-text">
              <label for="c-consent" class="consent-copy">${escapeHtml(consentText)}</label>
              ${privacyUrl ? `<span class="privacy-info">${escapeHtml(privacyInformation.before)}<a class="privacy-policy-link" href="${escapeHtml(privacyUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(settingPrivacyLabel(state.language))}</a>${escapeHtml(privacyInformation.after)}</span>` : ""}
            </div>
          </div>
        </div>
      `;
    }

    return "";
  };

  // -------------------------
  // Validation (only required fields adjusted)
  // -------------------------
  const validate = (step, raw) => {
    if (step.type === "text_input" || step.type === "provider_search") {
      const meta = getInputMeta(step);

      if (meta.subtype === "currency") {
        const s = String(raw || "").trim();
        if (!s) return { ok: false, msg: ui("required") };

        const cents = currencyDisplayToCents(s);
        if (cents == null) return { ok: false, msg: ui("invalid") };

        return { ok: true, value: { cents, display: centsToFormatted(cents) } };
      }

      if (meta.subtype === "number") {
        const digits = String(raw || "").replace(/[^\d]/g, "");
        if (!digits) return { ok: false, msg: ui("required") };
        const n = Number(digits);
        if (!Number.isFinite(n)) return { ok: false, msg: ui("invalid") };
        if (meta.min != null && n < meta.min) return { ok: false, msg: ui("invalid") };
        if (meta.max != null && n > meta.max) return { ok: false, msg: ui("invalid") };
        return { ok: true, value: n };
      }

      const s = String(raw || "").trim();
      if (!s) return { ok: false, msg: ui("required") };
      return { ok: true, value: s };
    }

    if (step.type === "select") {
      const s = String(raw || "").trim();
      if (!s) return { ok: false, msg: ui("required") };
      return { ok: true, value: s };
    }

    if (step.type === "multiple_choice") {
      const arr = Array.isArray(raw) ? raw : [];
      if (!arr.length) return { ok: false, msg: ui("required") };
      return { ok: true, value: arr };
    }

    if (step.type === "address_input") {
      const zip = String(raw?.zip || "").replace(/[^\d]/g, "");
      const city = String(raw?.city || "").trim();
      if (!/^\d{5}$/.test(zip) || !city) return { ok: false, msg: ui("required") };
      return { ok: true, value: { zip, city } };
    }

    if (step.type === "contact_form") {
      const v = raw || {};
      const salutation = String(v.salutation || "").trim();
      const email = String(v.email || "").trim();
      const first = String(v.first || "").trim();
      const last = String(v.last || "").trim();
      const phone = String(v.phone_local || "").trim();

      if (!salutation || !email || !first || !last || !phone) return { ok: false, msg: ui("required") };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, msg: ui("invalid") };
      return { ok: true, value: v };
    }

    return { ok: true, value: raw };
  };

  // -------------------------
  // Behaviors (unchanged)
  // -------------------------
  const attachTextInputBehavior = (step) => {
    const input = document.getElementById("survey-input");
    if (!input) return;

    const meta = getInputMeta(step);
    const prev = state.answers[step.id];

    if (prev != null) {
      if (meta.subtype === "currency" && typeof prev === "object" && prev.display) input.value = prev.display;
      else if (step.type === "provider_search") {
        const canonical = String(prev);
        const cachedLabel = state.providerLabelByCanonical.get(canonical);
        input.value = cachedLabel || canonical;
        if (!cachedLabel) {
          (async () => {
            try {
              const client = supabase.createClient(
                window.SURVEY_CONFIG.supabaseUrl,
                window.SURVEY_CONFIG.supabaseKey
              );
              const { data, error } = await client
                .from("anbieter")
                .select("name, display_name")
                .eq("name", canonical)
                .maybeSingle();
              if (error) return;
              const label = String(data?.display_name || data?.name || "").trim();
              if (!label) return;
              state.providerLabelByCanonical.set(canonical, label);
              if (state.currentStep === step.id && document.getElementById("survey-input") === input) {
                input.value = label;
              }
            } catch {}
          })();
        }
      } else input.value = String(prev);
    }

    if (meta.subtype === "currency") {
      input.addEventListener("input", () => {
        const pos = input.selectionStart || 0;
        const before = input.value;

        const normalized = normalizeCurrencyInput(before);
        input.value = normalized;

        const delta = normalized.length - before.length;
        const nextPos = Math.max(0, pos + delta);
        try {
          input.setSelectionRange(nextPos, nextPos);
        } catch {}

        const cents = currencyDisplayToCents(normalized);
        if (cents != null) state.answers[step.id] = { cents, display: normalized };
        else state.answers[step.id] = normalized;
      });

      input.addEventListener("blur", () => {
        const normalized = normalizeCurrencyInput(input.value);
        const cents = currencyDisplayToCents(normalized);
        if (cents != null) {
          const formatted = centsToFormatted(cents);
          input.value = formatted;
          state.answers[step.id] = { cents, display: formatted };
        } else {
          input.value = normalized;
        }
      });

      return;
    }

    if (meta.subtype === "number") {
      input.setAttribute("inputmode", "numeric");

      const badge = document.getElementById("unit-badge");
      const updateBadge = (rawDigits) => {
        if (!badge || !meta.unit) return;
        const n = rawDigits ? Number(rawDigits) : 0;
        badge.textContent = displayUnit(meta, n);
      };

      const initDigits = String(input.value || "").replace(/[^\d]/g, "");
      updateBadge(initDigits);

      input.addEventListener("input", () => {
        const raw = String(input.value || "").replace(/[^\d]/g, "");
        if (!raw) {
          input.value = "";
          updateBadge("");
          return;
        }
        input.value = new Intl.NumberFormat("de-DE").format(Number(raw));
        updateBadge(raw);
      });

      return;
    }
  };

  const attachProviderSearch = (stepId) => {
    const input = document.getElementById("survey-input");
    const box = document.getElementById("provider-suggestions");
    if (!input || !box) return;

    let lastTerm = "";
    const hide = () => box.classList.add("hidden-v");
    const show = () => box.classList.remove("hidden-v");

    input.addEventListener("input", async () => {
      const term = String(input.value || "").trim();
      lastTerm = term;
      if (term.length < 2) {
        box.innerHTML = "";
        hide();
        return;
      }

      const list = await queryProviders(term);
      if (String(input.value || "").trim() !== lastTerm) return;

      if (!list.length) {
        box.innerHTML = "";
        hide();
        return;
      }

      box.innerHTML = list
        .map((item) => {
          const label = typeof item === "string" ? item : item?.label || item?.name || "";
          const value = typeof item === "string" ? item : item?.value || item?.name || "";
          return `<div class="suggestion-item" data-value="${escapeHtml(value)}">${escapeHtml(
            label
          )}</div>`;
        })
        .join("");
      show();

      Array.from(box.querySelectorAll(".suggestion-item")).forEach((el) => {
        el.addEventListener("click", () => {
          const value = el.getAttribute("data-value") || "";
          const found = list.find((item) =>
            typeof item === "string" ? item === value : (item?.value || item?.name || "") === value
          );
          const label =
            typeof found === "string" ? found : found?.label || found?.value || found?.name || value;
          if (value && label) state.providerLabelByCanonical.set(String(value), String(label));
          input.value = label;
          state.answers[String(stepId)] = value;
          hide();
        });
      });
    });

    document.addEventListener("click", (e) => {
      if (!box.contains(e.target) && e.target !== input) hide();
    });
  };

  const attachAddressBehavior = async (step) => {
    const zipInput = document.getElementById("addr-zip");
    const suggestWrap = document.getElementById("addr-city-suggest-wrap");
    const cityDisplay = document.getElementById("addr-city-display");
    const suggBox = document.getElementById("addr-city-suggestions");
    const cityInput = document.getElementById("addr-city");

    if (!zipInput || !suggestWrap || !cityDisplay || !suggBox || !cityInput) return;

    const hideSuggestions = () => suggBox.classList.add("hidden-v");
    const showSuggestions = () => suggBox.classList.remove("hidden-v");

    const setCityMode = (mode) => {
      if (mode === "suggest") {
        suggestWrap.classList.remove("hidden-v");
        cityInput.classList.add("hidden-v");
      } else {
        suggestWrap.classList.add("hidden-v");
        cityInput.classList.remove("hidden-v");
      }
    };

    let lastCities = [];
    let addressRequestSequence = 0;
    let lastRequestedZip = String((state.answers[step.id] || {}).zip || "");

    const fillSuggestions = (cities) => {
      suggBox.innerHTML = cities
        .map((c) => `<div class="suggestion-item" data-city="${escapeHtml(c)}">${escapeHtml(c)}</div>`)
        .join("");

      Array.from(suggBox.querySelectorAll(".suggestion-item")).forEach((el) => {
        el.addEventListener("click", () => {
          const city = el.getAttribute("data-city") || "";
          cityDisplay.value = city;
          const prev = state.answers[step.id] || {};
          state.answers[step.id] = { ...prev, city };
          hideSuggestions();
        });
      });
    };

    const update = async () => {
      const zip = String(zipInput.value || "").replace(/[^\d]/g, "").slice(0, 5);
      zipInput.value = zip;

      const prev = state.answers[step.id] || {};
      const zipChanged = zip !== lastRequestedZip;
      lastRequestedZip = zip;
      state.answers[step.id] = { ...prev, zip, ...(zipChanged ? { city: "" } : {}) };
      if (zipChanged) { cityDisplay.value = ""; cityInput.value = ""; lastCities = []; }

      if (zip.length !== 5) {
        setCityMode("input");
        return;
      }

      const requestSequence = ++addressRequestSequence;
      const cities = await fetchCitiesByZip(zip);
      if (requestSequence !== addressRequestSequence || String(zipInput.value || "") !== zip) return;
      if (!cities.length) {
        setCityMode("input");
        cityInput.value = "";
        showError(ui("apiDown"));
        return;
      }

      showError("");
      setCityMode("suggest");
      lastCities = cities;

      if (cities.length === 1) {
        cityDisplay.value = cities[0];
        state.answers[step.id] = { ...state.answers[step.id], city: cities[0] };
        hideSuggestions();
        return;
      }

      fillSuggestions(cities);

      if (prev.city && cities.includes(prev.city)) {
        cityDisplay.value = prev.city;
      } else {
        cityDisplay.value = "";
        state.answers[step.id] = { ...state.answers[step.id], city: "" };
      }

      hideSuggestions();
    };

    zipInput.addEventListener("input", update);

    cityDisplay.addEventListener("focus", () => {
      if (lastCities.length > 1) showSuggestions();
    });
    cityDisplay.addEventListener("click", () => {
      if (lastCities.length > 1) showSuggestions();
    });

    cityDisplay.addEventListener("input", () => {
      const term = String(cityDisplay.value || "").trim().toLowerCase();
      if (!term) {
        fillSuggestions(lastCities);
        showSuggestions();
        return;
      }
      const filtered = lastCities.filter((c) => c.toLowerCase().includes(term));
      fillSuggestions(filtered.length ? filtered : lastCities);
      showSuggestions();
    });

    cityInput.addEventListener("input", () => {
      const prev = state.answers[step.id] || {};
      state.answers[step.id] = { ...prev, city: cityInput.value };
    });

    document.addEventListener("click", (e) => {
      if (!suggestWrap.contains(e.target)) hideSuggestions();
    });

    await update();
  };

  const attachContactForm = (step) => {
    const sal = document.getElementById("c-salutation");
    const first = document.getElementById("c-first");
    const last = document.getElementById("c-last");
    const email = document.getElementById("c-email");
    const phone = document.getElementById("c-phone");
    const consent = document.getElementById("c-consent");

    const persist = () => {
      state.answers[step.id] = {
        salutation: sal ? sal.value : "",
        first: first ? first.value : "",
        last: last ? last.value : "",
        email: email ? email.value : "",
        phone_local: phone ? phone.value : "",
        marketing_consent: consent ? !!consent.checked : false,
        consent: consent ? !!consent.checked : false,
      };
    };

    [sal, first, last, email, phone, consent].forEach((el) => {
      if (!el) return;
      el.addEventListener("input", persist);
      el.addEventListener("change", persist);
    });

    persist();
  };

  // -------------------------
  // Navigation
  // -------------------------
  window.surveyBack = function () {
    if (!state.history.length) return;
    const prev = state.history.pop();
    state.currentStep = prev;
    render();
  };

  const goNext = async () => {
    const step = stepById(state.currentStep);
    if (!step) return;

    if (step.type === "single_choice" || step.type === "language_selector") return;

    let raw = null;

    if (step.type === "text_input")
      raw = document.getElementById("survey-input")?.value || "";
    if (step.type === "provider_search")
      raw =
        state.answers[step.id] ||
        document.getElementById("survey-input")?.value ||
        "";
    if (step.type === "select") raw = document.getElementById("select-input")?.value || "";

    if (step.type === "multiple_choice")
      raw = Array.isArray(state.answers[step.id]) ? state.answers[step.id] : [];

    if (step.type === "address_input") {
      const zip = document.getElementById("addr-zip")?.value || "";
      const suggestVisible =
        document.getElementById("addr-city-suggest-wrap") &&
        !document.getElementById("addr-city-suggest-wrap").classList.contains("hidden-v");
      const city = suggestVisible
        ? document.getElementById("addr-city-display")?.value || ""
        : document.getElementById("addr-city")?.value || "";
      raw = { zip, city };
    }

    if (step.type === "contact_form") raw = state.answers[step.id] || {};

    const v = validate(step, raw);
    if (!v.ok) {
      showError(v.msg || ui("invalid"));
      return;
    }

    showError("");
    state.answers[step.id] = v.value;

    if (step.type === "contact_form") {
      const domain = String(v.value.email || "").split("@")[1] || "";
      if (domain) {
        const hasMx = await hasMxRecords(domain);
        if (!hasMx) {
          console.warn("[setting-survey] email domain has no MX records:", domain);
        }
      }
    }

    if (step.next === "END") {
      await submitAndRedirect();
      return;
    }

    state.history.push(state.currentStep);
    state.currentStep = step.next;
    render();
  };

  // -------------------------
  // Submit
  // -------------------------
  const submitAndRedirect = async () => {
    if (state.isSubmitting) return;
    state.isSubmitting = true;

    const loading = showSubmitLoadingScreen();
    const submission_id = state.existingSubmissionId || newSubmissionId();

    const payload = {
      meta: {
        submission_id,
        session_id: state.sessionId,
        ts: new Date().toISOString(),
        language: state.language,
        location_id: window.SURVEY_CONFIG.locationId,
        client_id: window.KUNDEN_DATA?.client_id ?? null,
        uuid: state.existingUuid || null,
      },
      answers_by_internal_name_de: buildAnswersByInternalNameDe(),
      answers_raw: state.answers,
    };

    try {
      if (state.existingUuid) throw new Error("Auftrag nicht verfügbar.");
      const [, redirect] = await Promise.all([loading.animationPromise, window.C3Order.create(payload)]);
      navigateTop(redirect);
    } catch {
      const configured = urlCfg().error_redirect_url;
      if (configured && !state.existingUuid) {
        const errorUrl = new URL(configured, location.origin);
        if (errorUrl.origin === location.origin && ["/fehler", "/fehler/"].includes(errorUrl.pathname)) {
          navigateTop(errorUrl.href);
          return;
        }
      }
      loading.setStatus("");
      loading.overlay.remove();
      showPilotUnavailable();
    }
  };

  // -------------------------
  // Render
  // -------------------------
  const render = () => {
    const step = stepById(state.currentStep);
    const container = document.getElementById("survey-app");
    if (!step || !container) return;

    container.innerHTML = `
      <div class="survey-card-container">
        <button onclick="window.surveyBack()" class="btn-back ${state.history.length ? "" : "hidden-v"}">
          <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24"><path d="M15 19l-7-7 7-7"/></svg>
          ${escapeHtml(ui("back"))}
        </button>

        <div class="avatar-wrapper">
          <img src="${escapeHtml(window.SURVEY_CONFIG.avatarUrl || "")}" class="avatar-img" />
          <div class="status-dot"></div>
        </div>

        <h2 class="survey-question">${escapeHtml(t(step.question))}</h2>

        <div style="width:100%">
          ${renderContent(step)}
          <div id="survey-error" class="hidden-v" style="margin-top:10px; font-size:0.9rem; text-align:center; color:#ef4444; font-weight:700;"></div>
        </div>

        ${renderFooter(step)}
      </div>
    `;

    const styleHook = document.createElement("style");
    styleHook.textContent = `
      .address-stack{ display:flex; flex-direction:column; gap:12px; width:100%; }
      .address-suggest-wrap{ position:relative; width:100%; }
      #addr-city.hidden-v{ display:none !important; }
    `;
    container.appendChild(styleHook);

    if (step.type === "language_selector") {
      const cfgActive = getActiveLanguages();
      const activeSet = cfgActive
        ? new Set(cfgActive)
        : new Set(Array.isArray(step.options) ? step.options.map((o) => String(o.value)) : []);
      Array.from(container.querySelectorAll(".lang-card")).forEach((card) => {
        const lang = card.getAttribute("data-lang");
        card.addEventListener("click", () => {
          if (!activeSet.has(lang)) return;
          state.language = lang;
          state.answers[step.id] = lang;
          state.history.push(state.currentStep);
          state.currentStep = step.next;
          render();
        });
      });
    }

    if (step.type === "single_choice") {
      Array.from(container.querySelectorAll(".animated-card")).forEach((card) => {
        card.addEventListener("click", () => {
          const next = card.getAttribute("data-next") || step.next;
          const val = card.getAttribute("data-val") || "";
          state.answers[step.id] = val;
          state.history.push(state.currentStep);
          state.currentStep = next;
          render();
        });
      });
    }

    if (step.type === "multiple_choice") {
      const current = Array.isArray(state.answers[step.id]) ? state.answers[step.id].map(String) : [];
      const set = new Set(current);

      Array.from(container.querySelectorAll('.animated-card[data-multi="1"]')).forEach((card) => {
        card.addEventListener("click", () => {
          const val = String(card.getAttribute("data-val") || "");
          if (!val) return;

          if (set.has(val)) set.delete(val);
          else set.add(val);

          state.answers[step.id] = Array.from(set);

          if (set.has(val)) card.classList.add("selected-border");
          else card.classList.remove("selected-border");
        });
      });
    }

    if (step.type === "select") {
      const sel = document.getElementById("select-input");
      if (sel) sel.addEventListener("change", () => (state.answers[step.id] = sel.value));
    }

    if (step.type === "text_input") attachTextInputBehavior(step);
    if (step.type === "provider_search") {
      attachTextInputBehavior(step);
      attachProviderSearch(step.id);
    }

    if (step.type === "address_input") attachAddressBehavior(step);
    if (step.type === "contact_form") attachContactForm(step);

    const btn = document.getElementById("survey-primary-btn");
    if (btn) btn.addEventListener("click", goNext);
  };


  const showPilotUnavailable = () => {
    const mount = document.getElementById("survey-app");
    mount.textContent = "Auftrag nicht verfügbar.";
    mount.setAttribute("role", "alert");
  };

  const loadExistingByUuid = uuid => window.C3Order.read("setting-prefill", uuid);

  const applyBestEffortPrefill = (row, logic) => {
    if (!row || typeof row !== "object") return;
    const sourceAnswers = row.answers && typeof row.answers === "object" ? row.answers : {};
    const answersRaw = sourceAnswers.answers_raw && typeof sourceAnswers.answers_raw === "object" ? sourceAnswers.answers_raw : {};
    state.answers = { ...answersRaw, ...state.answers };
    const steps = Array.isArray(logic) ? logic : [];
    const normalizeText = (value) =>
      String(value || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    const stringifyText = (value) => {
      if (value == null) return "";
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
      if (Array.isArray(value)) return value.map((item) => stringifyText(item)).filter(Boolean).join(" ");
      if (typeof value === "object") {
        const translated = t(value);
        if (translated && typeof translated === "string") return translated;
      }
      return "";
    };
    const stepText = (step) =>
      normalizeText(
        [
          step?.id,
          step?.internal_name,
          step?.label,
          step?.title,
          step?.question,
          step?.placeholder,
          step?.description,
        ]
          .map((v) => stringifyText(v))
          .filter(Boolean)
          .join(" ")
      );
    const optionText = (option) =>
      normalizeText(
        [
          typeof option === "string" ? option : "",
          option?.value,
          option?.id,
          option?.label,
          option?.text,
          option?.title,
        ]
          .map((v) => stringifyText(v))
          .filter(Boolean)
          .join(" ")
      );
    const getOptionValue = (option) => {
      if (typeof option === "string") return option;
      if (!option || typeof option !== "object") return undefined;
      if (option.value != null && String(option.value).trim() !== "") return option.value;
      if (option.id != null && String(option.id).trim() !== "") return option.id;
      return undefined;
    };
    const isAnswerEmpty = (value) => {
      if (value == null) return true;
      if (typeof value === "string") return value.trim() === "";
      if (Array.isArray(value)) return value.length === 0;
      if (typeof value === "object") {
        const values = Object.values(value);
        if (!values.length) return true;
        return values.every((item) => isAnswerEmpty(item));
      }
      return false;
    };
    const setIfEmpty = (step, value) => {
      if (!step || !step.id || value === undefined) return false;
      if (!isAnswerEmpty(state.answers[step.id])) return false;
      state.answers[step.id] = value;
      return true;
    };
    const hasAny = (step, needles) => {
      const hay = stepText(step);
      return needles.some((needle) => hay.includes(normalizeText(needle)));
    };
    const findStep = (predicate) => steps.find((step) => step && step.id && predicate(step));
    const findMatchingOption = (step, desiredAliases) => {
      if (!step || !Array.isArray(step.options) || !step.options.length) return null;
      const aliases = desiredAliases.map((alias) => normalizeText(alias)).filter(Boolean);
      return step.options.find((option) => {
        const txt = optionText(option);
        return aliases.some((alias) => txt.includes(alias));
      }) || null;
    };
    const findContextStepByKeywords = (keywords, aliases) => {
      const candidates = steps.filter(
        (step) =>
          step &&
          step.id &&
          Array.isArray(step.options) &&
          step.options.length &&
          (hasAny(step, keywords) || step.options.some((opt) => keywords.some((k) => optionText(opt).includes(normalizeText(k)))))
      );
      const matched = candidates
        .map((step) => ({ step, option: findMatchingOption(step, aliases) }))
        .filter((entry) => entry.option && getOptionValue(entry.option) !== undefined);
      if (matched.length === 1) return matched[0];
      return null;
    };

    const addressStep = findStep((step) => step.type === "address_input");
    if (addressStep) {
      const current = state.answers[addressStep.id] && typeof state.answers[addressStep.id] === "object" ? state.answers[addressStep.id] : {};
      const next = { ...current };
      if (!next.zip && row.plz) next.zip = String(row.plz);
      if (!next.city && row.stadt) next.city = String(row.stadt);
      if (Object.keys(next).length) state.answers[addressStep.id] = next;
    }

    const contactStep = findStep((step) => step.type === "contact_form");
    if (contactStep) {
      const current = state.answers[contactStep.id] && typeof state.answers[contactStep.id] === "object" ? state.answers[contactStep.id] : {};
      const next = { ...current };
      if (!next.salutation && row.anrede) next.salutation = String(row.anrede);
      if (!next.first && row.vorname) next.first = String(row.vorname);
      if (!next.last && row.nachname) next.last = String(row.nachname);
      if (!next.email && row.email) next.email = String(row.email);
      if (!next.phone_local && row.phone) next.phone_local = String(row.phone);
      if (Object.keys(next).length) state.answers[contactStep.id] = next;
    }

    const providerStep = findStep(
      (step) =>
        step.type === "provider_search" ||
        ((step.type === "text_input" || step.type === "select") &&
          hasAny(step, ["anbieter", "provider", "versorger"]))
    );
    if (providerStep && row.provider_current) {
      const cur = state.answers[providerStep.id];
      const empty = cur == null || String(cur).trim() === "";
      if (empty) state.answers[providerStep.id] = String(row.provider_current);
    }

    const usageStep = findStep(
      (step) => step.type === "text_input" && hasAny(step, ["verbrauch", "jahresverbrauch", "kwh"])
    );
    if (usageStep && row.verbrauch != null) {
      const cur = state.answers[usageStep.id];
      const empty = cur == null || String(cur).trim() === "";
      if (empty) state.answers[usageStep.id] = String(row.verbrauch);
    }

    const monthlyStep = findStep(
      (step) =>
        step.type === "text_input" &&
        hasAny(step, ["monatskosten", "abschlag", "monthly", "current", "aktuell"])
    );
    if (monthlyStep && row.monthly_current != null) {
      const cur = state.answers[monthlyStep.id];
      const empty =
        cur == null ||
        (typeof cur === "string" && cur.trim() === "") ||
        (typeof cur === "object" && !cur.display && !cur.cents);
      if (empty) {
        const num = Number(row.monthly_current);
        if (Number.isFinite(num)) {
          state.answers[monthlyStep.id] = { cents: Math.round(num * 100), display: String(row.monthly_current) };
        } else {
          state.answers[monthlyStep.id] = String(row.monthly_current);
        }
      }
    }

    const prioritiesStep = findStep(
      (step) =>
        step.type === "multiple_choice" &&
        hasAny(step, ["priorit", "wichtig", "ziele", "fokus", "optimierung"])
    );
    if (prioritiesStep && Array.isArray(row.priorities) && row.priorities.length) {
      const cur = state.answers[prioritiesStep.id];
      const empty = !Array.isArray(cur) || !cur.length;
      if (empty) state.answers[prioritiesStep.id] = row.priorities.slice();
    }

    const caseStepKeywords = ["case", "fall", "situation", "usecase", "anliegen", "neueinzug", "einzug", "umzug", "anbieterwechsel", "wechsel"];
    const caseMoveInAliases = ["neueinzug", "einzug", "umzug", "movein", "move_in", "newmove", "new_move", "relocation"];
    const caseSwitchAliases = ["anbieterwechsel", "wechsel", "providerchange", "provider_change", "supplierchange", "supplier_change", "changeprovider", "change_provider", "existingcontract", "existing_contract", "currentcontract", "current_contract"];
    const normalizedCaseType = normalizeText(row.case_type);
    const isCaseMoveIn = caseMoveInAliases.some((alias) => normalizedCaseType.includes(normalizeText(alias)));
    const isCaseSwitch = caseSwitchAliases.some((alias) => normalizedCaseType.includes(normalizeText(alias)));
    if (normalizedCaseType && (isCaseMoveIn || isCaseSwitch)) {
      const chosenAliases = isCaseSwitch ? caseSwitchAliases : caseMoveInAliases;
      const match = findContextStepByKeywords(caseStepKeywords, chosenAliases);
      if (match) setIfEmpty(match.step, getOptionValue(match.option));
    } else if (!normalizedCaseType && (row.provider_current != null || row.monthly_current != null)) {
      const match = findContextStepByKeywords(caseStepKeywords, caseSwitchAliases);
      if (match) setIfEmpty(match.step, getOptionValue(match.option));
    }

    const energyKeywords = ["energy", "energie", "energietyp", "strom", "gas"];
    const electricityAliases = ["strom", "electricity", "electric", "power"];
    const gasAliases = ["gas"];
    const normalizedEnergyType = normalizeText(row.energy_type);
    if (normalizedEnergyType) {
      const energyAliases = gasAliases.some((a) => normalizedEnergyType.includes(normalizeText(a))) ? gasAliases : electricityAliases;
      const match = findContextStepByKeywords(energyKeywords, energyAliases);
      if (match) setIfEmpty(match.step, getOptionValue(match.option));
    }

    const customerKeywords = ["customer", "kunde", "kundentyp", "kundenart", "privat", "gewerbe", "business"];
    const privateAliases = ["privat", "private", "b2c", "household", "haushalt", "residential"];
    const businessAliases = ["gewerbe", "business", "b2b", "commercial", "firma", "company"];
    const normalizedCustomerType = normalizeText(row.customer_type);
    if (normalizedCustomerType) {
      const customerAliases = businessAliases.some((a) => normalizedCustomerType.includes(normalizeText(a))) ? businessAliases : privateAliases;
      const match = findContextStepByKeywords(customerKeywords, customerAliases);
      if (match) setIfEmpty(match.step, getOptionValue(match.option));
    }
  };

  // -------------------------
  // Init
  // -------------------------
  const init = async () => {
    state.sessionId = cryptoRandomId();

    const logic = getLogic();
    if (!logic.length) {
      document.getElementById("survey-app").innerHTML =
        "<div style='text-align:center;color:#ef4444;font-weight:800;'>" +
        escapeHtml(ui("noLogic")) +
        "</div>";
      return;
    }

    const cfg = window.KUNDEN_DATA?.setting_language_config || {};
    if (cfg.default_language) state.language = String(cfg.default_language);

    const firstStep = logic[0];
    const languageStep = isInitialLanguageStep(firstStep) ? firstStep : null;

    const qp = new URLSearchParams(window.location.search);
    const incomingLang = normalizeLanguageCode(qp.get("lang"));
    const validIncomingLang =
      incomingLang && languageStep && getValidLanguagesForStep(languageStep).has(incomingLang)
        ? incomingLang
        : "";
    const incomingUuid = String(qp.get("uuid") || "").trim();
    if (validIncomingLang) state.language = validIncomingLang;
    if (incomingUuid) {
      state.existingUuid = incomingUuid;
      const existing = await loadExistingByUuid(incomingUuid);
      if (existing) {
        state.existingSubmissionId = String(existing.submission_id || "");
        applyBestEffortPrefill(existing, logic);
      }
    }

    state.currentStep = String(firstStep.id);
    if (validIncomingLang && languageStep) {
      state.answers[languageStep.id] = validIncomingLang;
      state.currentStep = String(languageStep.next);
    }
    render();
  };

  const start = () => { void init().catch(showPilotUnavailable); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
