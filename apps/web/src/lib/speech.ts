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

interface SpeechWindowLike {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
  speechSynthesis?: Pick<SpeechSynthesis, 'speak' | 'cancel'>;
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

export function speakText(
  text: string,
  lang: VoiceLanguageCode,
  onEnd?: () => void,
  options?: SpeakTextOptions,
): boolean {
  if (typeof window === 'undefined' || !isSpeechSynthesisSupported()) {
    return false;
  }
  window.speechSynthesis.cancel();
  const utterance = new window.SpeechSynthesisUtterance(text);
  utterance.lang = lang;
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
  window.speechSynthesis.speak(utterance);
  return true;
}

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !isSpeechSynthesisSupported()) {
    return;
  }
  window.speechSynthesis.cancel();
}
