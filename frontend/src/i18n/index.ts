// Khởi tạo i18next phía frontend, hỗ trợ tiếng Việt (mặc định) và tiếng Anh.

import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import vi from './locales/vi.json';
import en from './locales/en.json';

export type SupportedLanguage = 'vi' | 'en';
const STORAGE_KEY = 'vit-ai-language';

function getInitialLanguage(): SupportedLanguage {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'vi' || saved === 'en') return saved;
  } catch {
    // Bỏ qua khi trình duyệt chặn truy cập localStorage.
  }
  return 'vi';
}

const initialLanguage = getInitialLanguage();

void i18n.use(initReactI18next).init({
  resources: {
    vi: { translation: vi },
    en: { translation: en },
  },
  lng: initialLanguage,
  fallbackLng: 'vi',
  returnEmptyString: true,
  interpolation: {
    escapeValue: false,
  },
});

if (typeof document !== 'undefined') {
  document.documentElement.lang = initialLanguage;
}

export function setAppLanguage(language: SupportedLanguage): void {
  void i18n.changeLanguage(language);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, language);
  } catch {
    // Bỏ qua nếu không thể lưu tùy chọn ngôn ngữ.
  }
}

export function translateApiError(
  code: string | undefined,
  params: Record<string, unknown> | undefined,
  fallbackDetail?: string,
  fallbackKey?: string,
): string {
  if (code) {
    const key = `errors.${code}`;
    if (i18n.exists(key)) {
      return String(i18n.t(key, params ?? {}));
    }
  }
  if (fallbackDetail) {
    return fallbackDetail;
  }
  if (fallbackKey) {
    return String(i18n.t(fallbackKey));
  }
  return String(i18n.t('errors.VALIDATION_ERROR'));
}

export default i18n;
