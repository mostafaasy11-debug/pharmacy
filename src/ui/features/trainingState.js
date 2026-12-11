// @ts-check
import { showToast } from '../components/shell.js';
import { revokeBlobUrl } from '../../services/trainingService.js';

/** Shared, in-memory state of the training screens (survives re-renders, not reloads). */
export const trState = {
  category: 'drug',
  mode: 'drug_class',
  batchSize: 10,
  classFilter: '',
  cosmeticBrandFilter: '',
  bookmarksOnly: false,
  flashFlipped: false,
  hardMode: false,
  examMode: false,
  /** @type {any} */
  activeSession: null,
  /** @type {any} */
  lastSummary: null,
  /** @type {any} */
  feedback: null,
  questionStartedAt: 0,
  /** @type {string[]} */
  chips: [],
  locked: false,
  /** @type {string | null} */
  imgUrl: null,
  /** @type {string | null} */
  imgForId: null,
  /** @type {string | null} */
  preloadImgUrl: null,
  /** @type {string | null} */
  preloadImgForId: null,
  imgExpanded: false,
  /** @type {{ loading: boolean, text?: string, error?: string } | null} */
  aiCheck: null
};

export function cleanupTrainingObjectUrls() {
  if (trState.imgUrl) {
    revokeBlobUrl(trState.imgUrl);
    trState.imgUrl = null;
  }
  trState.imgForId = null;
  if (trState.preloadImgUrl) {
    revokeBlobUrl(trState.preloadImgUrl);
    trState.preloadImgUrl = null;
  }
  trState.preloadImgForId = null;
}

/** Read a brand name aloud with the best English voice available (Web Speech API). */
export function speakWord(text) {
  if (typeof speechSynthesis === 'undefined') {
    showToast('النطق الصوتي غير مدعوم في هذا المتصفح.');
    return;
  }
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voices = speechSynthesis.getVoices();
    const enVoice = voices.find((v) => v.lang.toLowerCase().startsWith('en'));
    if (enVoice) u.voice = enVoice;
    u.lang = enVoice ? enVoice.lang : 'en-US';
    u.rate = 0.92;
    speechSynthesis.speak(u);
  } catch {
    showToast('تعذر تشغيل النطق الصوتي على هذا الجهاز.');
  }
}
