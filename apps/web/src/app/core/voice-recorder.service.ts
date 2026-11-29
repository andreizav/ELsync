import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject } from '@angular/core';
import { STT_MAX_BYTES } from '@elsync/shared/constants';
import { ApiService } from './api.service';
import { I18nService } from './i18n.service';

export interface MediaRecorderSession {
  stop(): Promise<Blob>;
  abort(): void;
}

export type AudioRecorderFactory = () => Promise<MediaRecorderSession>;

export const AUDIO_RECORDER_FACTORY = new InjectionToken<AudioRecorderFactory>(
  'AUDIO_RECORDER_FACTORY',
  {
    providedIn: 'root',
    factory: () => createBrowserAudioRecorder,
  },
);

async function createBrowserAudioRecorder(): Promise<MediaRecorderSession> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices?.getUserMedia ||
    typeof MediaRecorder === 'undefined'
  ) {
    throw new Error('VOICE_UNSUPPORTED');
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : MediaRecorder.isTypeSupported('audio/webm')
      ? 'audio/webm'
      : '';

  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks: BlobPart[] = [];

  recorder.addEventListener('dataavailable', (event) => {
    if (event.data.size > 0) {
      chunks.push(event.data);
    }
  });

  const stopTracks = (): void => {
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };

  recorder.start();

  return {
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        recorder.addEventListener(
          'stop',
          () => {
            stopTracks();
            resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
          },
          { once: true },
        );
        recorder.addEventListener(
          'error',
          () => {
            stopTracks();
            reject(new Error('VOICE_FAILED'));
          },
          { once: true },
        );
        recorder.stop();
      }),
    abort: () => {
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      } finally {
        stopTracks();
      }
    },
  };
}

/** Запись голоса с микрофона (MediaRecorder) и распознавание через POST /api/v1/stt (§14.3, §14.8). */
@Injectable({ providedIn: 'root' })
export class VoiceRecorderService {
  private readonly api = inject(ApiService);
  private readonly i18n = inject(I18nService);
  private readonly doc = inject(DOCUMENT);
  private readonly createRecorder = inject(AUDIO_RECORDER_FACTORY);

  async start(): Promise<MediaRecorderSession> {
    return this.createRecorder();
  }

  async transcribeBlob(blob: Blob): Promise<string> {
    if (blob.size > STT_MAX_BYTES) {
      throw new Error('VOICE_TOO_LARGE');
    }
    const res = await this.api.transcribeAudio(blob, 'recording.webm', this.i18n.lang());
    return res.text.trim();
  }

  /** Вставляет распознанный текст в активное поле ввода (или переданный элемент). */
  insertIntoElement(
    element: HTMLTextAreaElement | HTMLInputElement | null,
    spoken: string,
  ): string {
    const clean = spoken.trim();
    const target = element ?? this.findActiveTextControl();
    if (!target) {
      return clean;
    }

    const value = target.value;
    if (!clean) {
      return value;
    }

    const start = target.selectionStart ?? value.length;
    const end = target.selectionEnd ?? value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
    const needsTrailingSpace = after.length > 0 && !/^\s/.test(after);
    const inserted = `${needsLeadingSpace ? ' ' : ''}${clean}${needsTrailingSpace ? ' ' : ''}`;
    const next = `${before}${inserted}${after}`;

    target.value = next;
    const caret = before.length + inserted.length;
    target.setSelectionRange(caret, caret);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.focus();
    return next;
  }

  private findActiveTextControl(): HTMLTextAreaElement | HTMLInputElement | null {
    const active = this.doc.activeElement;
    if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
      return active;
    }
    return null;
  }
}
