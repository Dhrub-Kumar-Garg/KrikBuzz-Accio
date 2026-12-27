import { describe, expect, it } from 'vitest';
import {
  extractTranscriptFromEvent,
  getSpeechRecognitionConstructor,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  mapSpeechErrorToMessage,
  selectBestVoice,
  VOICE_LANGUAGE_OPTIONS,
  type SpeechRecognitionCtor,
} from '../lib/speech';

describe('Web Speech helpers', () => {
  it('supports English (India) and Hindi input languages', () => {
    expect(VOICE_LANGUAGE_OPTIONS.map((o) => o.code)).toEqual(['en-IN', 'hi-IN']);
  });

  it('detects standard, webkit, and unsupported recognition/synthesis environments', () => {
    expect(getSpeechRecognitionConstructor({})).toBeNull();
    expect(isSpeechRecognitionSupported({})).toBe(false);
    expect(isSpeechSynthesisSupported({})).toBe(false);

    const FakeCtor = function FakeRecognition() {
      return null;
    } as unknown as SpeechRecognitionCtor;
    expect(getSpeechRecognitionConstructor({ SpeechRecognition: FakeCtor })).toBe(FakeCtor);
    expect(getSpeechRecognitionConstructor({ webkitSpeechRecognition: FakeCtor })).toBe(FakeCtor);
    expect(isSpeechRecognitionSupported({ webkitSpeechRecognition: FakeCtor })).toBe(true);
  });

  it('combines final and interim transcript segments cleanly', () => {
    const parsed = extractTranscriptFromEvent({
      results: {
        length: 2,
        0: { isFinal: true, length: 1, 0: { transcript: 'Who is the' } },
        1: { isFinal: false, length: 1, 0: { transcript: ' top scorer ' } },
      },
    });
    expect(parsed).toEqual({
      finalText: 'Who is the',
      interimText: 'top scorer',
      combined: 'Who is the top scorer',
    });
  });

  it('maps denied permission and speech errors to helpful messages', () => {
    expect(mapSpeechErrorToMessage('not-allowed')).toContain('Microphone permission denied');
    expect(mapSpeechErrorToMessage('service-not-allowed')).toContain(
      'Microphone permission denied',
    );
    expect(mapSpeechErrorToMessage('no-speech')).toContain('No speech detected');
    expect(mapSpeechErrorToMessage('audio-capture')).toContain('No microphone detected');
    expect(mapSpeechErrorToMessage('network')).toContain('network');
    expect(mapSpeechErrorToMessage('aborted')).toBeNull();
  });

  it('selects matching Hindi voice, prefers Google हिन्दी, and returns null when missing', () => {
    const voices = [
      { name: 'Google Deutsch', lang: 'de-DE', default: true },
      { name: 'Microsoft Swara', lang: 'hi-IN' },
      { name: 'Google हिन्दी', lang: 'hi-IN' },
      { name: 'Google UK English Female', lang: 'en-GB' },
    ];
    expect(selectBestVoice(voices, 'hi-IN')?.name).toBe('Google हिन्दी');
    expect(selectBestVoice(voices, 'en-IN')?.name).toBe('Google UK English Female');
    expect(selectBestVoice([{ name: 'Google Deutsch', lang: 'de-DE' }], 'hi-IN')).toBeNull();
  });
});
