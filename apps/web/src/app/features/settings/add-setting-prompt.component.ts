import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { VoiceButtonComponent } from '../../shared/voice-button/voice-button.component';
import { apiErrorMessage } from '../../core/api-error';

/** «Добавить настройку» (§14.5): текст/🎙 → задача `ADD_SETTING` (INSTRUCTIONS → SECRET → публикация). */
@Component({
  selector: 'els-add-setting-prompt',
  imports: [FormsModule, TranslatePipe, VoiceButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form
      class="mt-6 flex items-start gap-2 border-t border-[var(--el-border)] pt-4 text-xs"
      (ngSubmit)="submit()"
    >
      <textarea
        #area
        name="settingPrompt"
        rows="2"
        data-testid="add-setting-prompt"
        class="els-input min-w-0 flex-1"
        [placeholder]="'SETTINGS.ADD_SETTING_PLACEHOLDER' | translate"
        [(ngModel)]="text"
        (input)="inputMode = 'text'"
      ></textarea>
      <els-voice-button
        [targetInput]="area"
        (transcribed)="text = area.value; inputMode = 'voice'"
      />
      <button
        type="submit"
        class="els-btn-primary"
        data-testid="add-setting-submit"
        [disabled]="!text.trim() || busy()"
      >
        {{ 'SETTINGS.ADD_SETTING' | translate }}
      </button>
    </form>
    @if (error(); as message) {
      <p class="mt-1 text-xs text-[var(--el-danger)]" role="alert">{{ message }}</p>
    }
  `,
})
export class AddSettingPromptComponent {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  text = '';
  inputMode: 'text' | 'voice' = 'text';

  async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const job = await this.api.createAgentJob({
        kind: 'ADD_SETTING',
        text: this.text.trim(),
        inputMode: this.inputMode,
        model: { agent: 'claude_cli' },
      });
      await this.router.navigate(['/jobs', job.id]);
    } catch (error) {
      this.error.set(apiErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
