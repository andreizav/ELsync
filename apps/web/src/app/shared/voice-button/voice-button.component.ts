import {
  ChangeDetectionStrategy,
  Component,
  type OnDestroy,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { type MediaRecorderSession, VoiceRecorderService } from '../../core/voice-recorder.service';

type VoiceState = 'idle' | 'recording' | 'transcribing';

/** Кнопка микрофона для голосового ввода (MediaRecorder → POST /api/v1/stt). */
@Component({
  selector: 'els-voice-button',
  imports: [TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="inline-flex items-center gap-1.5">
      <button
        type="button"
        class="inline-flex items-center justify-center border text-sm transition-colors"
        [class.rounded-[var(--el-radius)]]="!ghost()"
        [class.px-2.5]="!ghost()"
        [class.py-1.5]="!ghost()"
        [class.min-h-9]="!ghost()"
        [class.min-w-9]="!ghost()"
        [class.rounded-full]="ghost()"
        [class.h-8]="ghost()"
        [class.w-8]="ghost()"
        [class.border-transparent]="ghost() && state() !== 'recording'"
        [class.hover:bg-[var(--el-bg-overlay)]]="ghost()"
        [class.border-[var(--el-danger)]]="state() === 'recording'"
        [class.bg-[rgba(248,81,73,0.16)]]="state() === 'recording'"
        [class.text-[var(--el-danger)]]="state() === 'recording'"
        [class.border-[var(--el-border)]]="!ghost() && state() !== 'recording'"
        [class.bg-[var(--el-bg-surface)]]="!ghost() && state() !== 'recording'"
        [class.text-[var(--el-text)]]="!ghost() && state() !== 'recording'"
        [class.text-[var(--el-text-muted)]]="ghost() && state() !== 'recording'"
        [disabled]="state() === 'transcribing'"
        [attr.aria-pressed]="state() === 'recording'"
        [attr.aria-label]="(state() === 'recording' ? 'VOICE.STOP' : 'VOICE.START') | translate"
        (click)="toggleRecording()"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
          <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
          <line x1="12" x2="12" y1="19" y2="22" />
        </svg>
      </button>
      <span class="sr-only" role="status" aria-live="polite">{{ statusMessage() }}</span>
    </div>
  `,
})
export class VoiceButtonComponent implements OnDestroy {
  private readonly voice = inject(VoiceRecorderService);
  private readonly translate = inject(TranslateService);

  readonly targetInput = input<HTMLTextAreaElement | HTMLInputElement | null>(null);
  /** V3-11b: «призрачная» круглая кнопка для панели композера (без рамки). */
  readonly ghost = input(false);
  readonly transcribed = output<string>();
  readonly voiceError = output<string>();

  readonly state = signal<VoiceState>('idle');
  readonly statusMessage = signal('');

  private session: MediaRecorderSession | null = null;

  ngOnDestroy(): void {
    this.session?.abort();
    this.session = null;
  }

  async toggleRecording(): Promise<void> {
    if (this.state() === 'recording') {
      await this.stopAndTranscribe();
      return;
    }
    if (this.state() === 'idle') {
      await this.startRecording();
    }
  }

  private async startRecording(): Promise<void> {
    try {
      this.session = await this.voice.start();
      this.state.set('recording');
      this.statusMessage.set(this.translate.instant('VOICE.RECORDING'));
    } catch (error) {
      const code = error instanceof Error ? error.message : 'VOICE_FAILED';
      const key = code === 'VOICE_UNSUPPORTED' ? 'VOICE.ERROR_UNSUPPORTED' : 'VOICE.ERROR_FAILED';
      const msg = this.translate.instant(key);
      this.statusMessage.set(msg);
      this.voiceError.emit(msg);
    }
  }

  private async stopAndTranscribe(): Promise<void> {
    const activeSession = this.session;
    this.session = null;
    if (!activeSession) {
      this.state.set('idle');
      return;
    }

    this.state.set('transcribing');
    this.statusMessage.set(this.translate.instant('VOICE.TRANSCRIBING'));
    try {
      const blob = await activeSession.stop();
      const text = await this.voice.transcribeBlob(blob);
      const target = this.targetInput();
      if (target && text) {
        this.voice.insertIntoElement(target, text);
      }
      if (text) {
        this.transcribed.emit(text);
      }
      this.statusMessage.set('');
    } catch (error) {
      const code = error instanceof Error ? error.message : 'VOICE_FAILED';
      const key = code === 'VOICE_TOO_LARGE' ? 'VOICE.ERROR_TOO_LARGE' : 'VOICE.ERROR_FAILED';
      const msg = this.translate.instant(key);
      this.statusMessage.set(msg);
      this.voiceError.emit(msg);
    } finally {
      this.state.set('idle');
    }
  }
}
