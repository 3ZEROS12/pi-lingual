import type { HudLabels } from "./types.js";

export interface LanguageInfo {
  code: string;
  englishName: string;
  nativeName: string;
  spokenHint: string;
  writtenHint: string;
}

export const SUPPORTED_LANG_CODES: readonly string[] = [
  "en",
  "zh",
  "tw",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "ru",
];

const LATIN_SPOKEN = "natural, conversational phrasing for standups, Slack, and pair programming";
const LATIN_WRITTEN = "precise technical prose for PRs, RFCs, and documentation";
const CJK_SPOKEN = "natural, conversational phrasing for team chat and quick syncs";
const CJK_WRITTEN = "clear, structured technical prose for reviews and documentation";

export const LANGUAGES: Record<string, LanguageInfo> = {
  en: {
    code: "en",
    englishName: "English",
    nativeName: "English",
    spokenHint: LATIN_SPOKEN,
    writtenHint: LATIN_WRITTEN,
  },
  zh: {
    code: "zh",
    englishName: "Chinese (Simplified)",
    nativeName: "Zhongwen",
    spokenHint: CJK_SPOKEN,
    writtenHint: CJK_WRITTEN,
  },
  tw: {
    code: "tw",
    englishName: "Chinese (Traditional)",
    nativeName: "Zhongwen (Traditional)",
    spokenHint: CJK_SPOKEN,
    writtenHint: CJK_WRITTEN,
  },
  ja: {
    code: "ja",
    englishName: "Japanese",
    nativeName: "Nihongo",
    spokenHint: "natural, polite-register phrasing for team chat and meetings",
    writtenHint: "polished business prose for reports and documentation",
  },
  ko: {
    code: "ko",
    englishName: "Korean",
    nativeName: "Hangugeo",
    spokenHint: "natural, speech-level-appropriate phrasing for team chat",
    writtenHint: "clear, professional prose for reports and reviews",
  },
  es: {
    code: "es",
    englishName: "Spanish",
    nativeName: "Espanol",
    spokenHint: LATIN_SPOKEN,
    writtenHint: LATIN_WRITTEN,
  },
  fr: {
    code: "fr",
    englishName: "French",
    nativeName: "Francais",
    spokenHint: LATIN_SPOKEN,
    writtenHint: LATIN_WRITTEN,
  },
  de: {
    code: "de",
    englishName: "German",
    nativeName: "Deutsch",
    spokenHint: LATIN_SPOKEN,
    writtenHint: LATIN_WRITTEN,
  },
  ru: {
    code: "ru",
    englishName: "Russian",
    nativeName: "Russkiy",
    spokenHint: LATIN_SPOKEN,
    writtenHint: LATIN_WRITTEN,
  },
};

const LANG_ALIASES: Record<string, string> = {
  cn: "zh",
  chinese: "zh",
  mandarin: "zh",
  "zh-cn": "zh",
  "zh-hans": "zh",
  traditional: "tw",
  "zh-tw": "tw",
  "zh-hant": "tw",
  jp: "ja",
  japanese: "ja",
  kr: "ko",
  korean: "ko",
  eng: "en",
  english: "en",
  spanish: "es",
  espanol: "es",
  french: "fr",
  francais: "fr",
  german: "de",
  deutsch: "de",
  russian: "ru",
  russkiy: "ru",
};

export function normalizeLangCode(raw?: string): string {
  const cleaned = (raw || "").trim().toLowerCase().replace(/_/g, "-");
  if (!cleaned) return "en";
  if (LANGUAGES[cleaned]) return cleaned;
  if (LANG_ALIASES[cleaned]) return LANG_ALIASES[cleaned];
  const base = cleaned.split("-")[0];
  if (LANGUAGES[base]) return base;
  return LANG_ALIASES[base] || base;
}

export function resolveLanguageName(code?: string): string {
  const norm = normalizeLangCode(code);
  return LANGUAGES[norm]?.englishName || norm.toUpperCase();
}

export function getHudLabels(sourceLang?: string, targetLang?: string): HudLabels {
  const source = normalizeLangCode(sourceLang);
  const target = normalizeLangCode(targetLang || (source === "en" ? "ja" : "en"));
  return {
    hudTitle: `${source} ⇄ ${target}`,
    spoken: "Spoken",
    written: "Written",
    vocab: "Vocab",
    original: "Original",
    loading: "Translating...",
  };
}

export function formatLanguageList(): string {
  return SUPPORTED_LANG_CODES.map((code) => `${code} (${LANGUAGES[code].englishName})`).join(" · ");
}
