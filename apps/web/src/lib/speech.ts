export type VoiceLanguageCode = 'en-IN' | 'hi-IN';

export interface VoiceLanguageOption {
  code: VoiceLanguageCode;
  label: string;
}

export const VOICE_LANGUAGE_OPTIONS: readonly VoiceLanguageOption[] = [
  { code: 'en-IN', label: 'English (India)' },
  { code: 'hi-IN', label: 'हिन्दी (Hindi)' },
];

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

export interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike {
  readonly results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export interface SpeechVoiceLike {
  name: string;
  lang: string;
  default?: boolean;
  localService?: boolean;
}

interface SpeechSynthesisLike {
  speak: SpeechSynthesis['speak'];
  cancel: SpeechSynthesis['cancel'];
  resume?: SpeechSynthesis['resume'];
  getVoices?: () => SpeechSynthesisVoice[];
  speaking?: boolean;
  pending?: boolean;
  paused?: boolean;
  addEventListener?: SpeechSynthesis['addEventListener'];
  removeEventListener?: SpeechSynthesis['removeEventListener'];
}

interface SpeechWindowLike {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
  speechSynthesis?: SpeechSynthesisLike;
  SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance;
}

export function getSpeechRecognitionConstructor(
  win: SpeechWindowLike | undefined = typeof window === 'undefined' ? undefined : window,
): SpeechRecognitionCtor | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(
  win: SpeechWindowLike | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  return getSpeechRecognitionConstructor(win) !== null;
}

export function isSpeechSynthesisSupported(
  win: SpeechWindowLike | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  if (!win) return false;
  return win.speechSynthesis !== undefined && typeof win.SpeechSynthesisUtterance === 'function';
}

export function extractTranscriptFromEvent(event: SpeechRecognitionEventLike): {
  finalText: string;
  interimText: string;
  combined: string;
} {
  const finalParts: string[] = [];
  const interimParts: string[] = [];
  const list = Array.from({ length: event.results.length }, (_v, idx) => event.results[idx]);

  for (const result of list) {
    if (!result || result.length === 0) continue;
    const transcript = result[0]?.transcript.trim() ?? '';
    if (transcript.length === 0) continue;
    if (result.isFinal) {
      finalParts.push(transcript);
    } else {
      interimParts.push(transcript);
    }
  }

  const finalText = finalParts.join(' ');
  const interimText = interimParts.join(' ');
  const combined = [finalText, interimText].filter((part) => part.length > 0).join(' ');
  return { finalText, interimText, combined };
}

export function mapSpeechErrorToMessage(errorCode: string): string | null {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission denied. Allow microphone access or type your question.';
    case 'no-speech':
      return 'No speech detected. Try again or type your question.';
    case 'audio-capture':
      return 'No microphone detected. Check your device settings or type your question.';
    case 'network':
      return 'Speech service could not be reached. Check your network, or try Google Chrome — browsers like Brave or in-app WebViews can block browser speech services even when online.';
    case 'aborted':
      return null;
    default:
      return 'Could not transcribe audio. Please type your question.';
  }
}

export interface SpeakTextOptions {
  rate?: number;
  pitch?: number;
}

function normalizeLangTag(lang: string): string {
  return lang.trim().toLowerCase().replaceAll('_', '-');
}

/**
 * Selects the best matching browser TTS voice for `lang`.
 * For Hindi (`hi-IN`), strictly matches `hi-IN` or `hi-*` and returns `null` if unavailable
 * so callers can inform the user instead of silently using an unrelated default voice.
 */
export function selectBestVoice<T extends SpeechVoiceLike>(
  voices: readonly T[],
  lang: VoiceLanguageCode,
): T | null {
  if (voices.length === 0) {
    return null;
  }

  const target = normalizeLangTag(lang);
  const exact = voices.filter((voice) => normalizeLangTag(voice.lang) === target);
  if (exact.length > 0) {
    const preferred = exact.find((voice) => voice.name.toLowerCase().includes('google'));
    return preferred ?? exact[0] ?? null;
  }

  const prefix = target.split('-')[0] ?? target;
  if (prefix === 'hi') {
    const hindiMatches = voices.filter((voice) => {
      const normalized = normalizeLangTag(voice.lang);
      const nameLower = voice.name.toLowerCase();
      return (
        normalized === 'hi' ||
        normalized.startsWith('hi-') ||
        nameLower.includes('hindi') ||
        nameLower.includes('हिन्दी') ||
        nameLower.includes('हिंदी')
      );
    });
    if (hindiMatches.length === 0) {
      return null;
    }
    const preferred = hindiMatches.find((voice) => voice.name.toLowerCase().includes('google'));
    return preferred ?? hindiMatches[0] ?? null;
  }

  const enFallbacks = ['en-gb', 'en-us'];
  for (const tag of enFallbacks) {
    const match = voices.find((voice) => normalizeLangTag(voice.lang) === tag);
    if (match) {
      return match;
    }
  }
  return voices.find((voice) => normalizeLangTag(voice.lang).startsWith('en-')) ?? null;
}

export function getAvailableVoices(
  win: SpeechWindowLike | undefined = typeof window === 'undefined' ? undefined : window,
): SpeechSynthesisVoice[] {
  const getVoices = win?.speechSynthesis?.getVoices;
  if (typeof getVoices !== 'function' || !win?.speechSynthesis) {
    return [];
  }
  try {
    return getVoices.call(win.speechSynthesis);
  } catch {
    return [];
  }
}

export function subscribeToVoicesChanged(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !isSpeechSynthesisSupported()) {
    return () => undefined;
  }
  const synth = window.speechSynthesis;
  if (typeof synth.addEventListener !== 'function') {
    return () => undefined;
  }
  synth.addEventListener('voiceschanged', onChange);
  return () => {
    synth.removeEventListener('voiceschanged', onChange);
  };
}

export function speakText(
  text: string,
  lang: VoiceLanguageCode,
  onEnd?: () => void,
  options?: SpeakTextOptions,
): boolean {
  if (typeof window === 'undefined' || !isSpeechSynthesisSupported()) {
    return false;
  }
  const synth = window.speechSynthesis;
  if (synth.speaking || synth.pending) {
    synth.cancel();
  }
  if (synth.paused && typeof synth.resume === 'function') {
    synth.resume();
  }
  const utterance = new window.SpeechSynthesisUtterance(text);
  const matchedVoice = selectBestVoice(getAvailableVoices(), lang);
  if (matchedVoice) {
    utterance.voice = matchedVoice;
    utterance.lang = matchedVoice.lang;
  } else {
    utterance.lang = lang;
  }
  if (options?.rate !== undefined) {
    utterance.rate = options.rate;
  }
  if (options?.pitch !== undefined) {
    utterance.pitch = options.pitch;
  }
  utterance.onend = () => {
    onEnd?.();
  };
  utterance.onerror = () => {
    onEnd?.();
  };
  synth.speak(utterance);
  return true;
}

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !isSpeechSynthesisSupported()) {
    return;
  }
  window.speechSynthesis.cancel();
}
