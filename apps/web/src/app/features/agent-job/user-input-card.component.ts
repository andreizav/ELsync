import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { UserInputAnswer, UserInputRequest } from '@elsync/shared';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService } from '../../core/api.service';
import { apiErrorMessage } from '../../core/api-error';
import { AgentJobSession } from './agent-job.session';
import { FolderBrowserComponent } from './folder-browser.component';

/**
 * Интерактивная карточка запроса агента (`UserInputRequest`, §14.3): ввод текста и ключа
 * (маскированное поле — значение уходит прямо в сервер), QR, подтверждение, выбор вариантов,
 * выбор папки, подключение Google и пошаговые инструкции.
 */
@Component({
  selector: 'els-user-input-card',
  imports: [FormsModule, TranslatePipe, FolderBrowserComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let req = request();
    <article
      class="rounded-[var(--el-radius)] border border-[var(--el-accent)] bg-[var(--el-bg-surface)] p-3 text-xs"
      [attr.data-input-kind]="req.kind"
      data-testid="user-input-card"
    >
      <header class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-[var(--el-text)]">{{ req.title }}</h3>
        <span
          class="rounded border border-[var(--el-border)] px-1.5 py-0.5 text-[10px] text-[var(--el-text-muted)]"
        >
          {{ 'INPUT_CARD.KIND.' + req.kind | translate }}
        </span>
      </header>
      @if (req.body) {
        <p class="mt-2 whitespace-pre-wrap text-[var(--el-text)]">{{ req.body }}</p>
      }

      @switch (req.kind) {
        @case ('TEXT') {
          <textarea
            name="text"
            rows="3"
            class="mt-2 w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1.5"
            [(ngModel)]="text"
          ></textarea>
          <div class="mt-2 flex justify-end">
            <button
              type="button"
              class="els-btn-primary"
              [disabled]="!text.trim()"
              (click)="answer({ text })"
            >
              {{ 'INPUT_CARD.SEND' | translate }}
            </button>
          </div>
        }
        @case ('SECRET') {
          <label class="mt-2 block text-[var(--el-text-muted)]" [for]="'secret-' + req.id">
            {{ req.settingKey ?? ('INPUT_CARD.SECRET_LABEL' | translate) }}
          </label>
          <input
            [id]="'secret-' + req.id"
            type="password"
            name="secret"
            autocomplete="off"
            data-testid="secret-input"
            class="mt-1 w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1.5 font-mono"
            [(ngModel)]="secret"
          />
          <p class="mt-1 text-[11px] text-[var(--el-text-muted)]">
            {{ 'INPUT_CARD.SECRET_HINT' | translate }}
          </p>
          <div class="mt-2 flex justify-end">
            <button
              type="button"
              class="els-btn-primary"
              data-testid="secret-submit"
              [disabled]="!secret.trim()"
              (click)="submitSecret()"
            >
              {{ 'INPUT_CARD.SAVE_SECRET' | translate }}
            </button>
          </div>
        }
        @case ('QR') {
          <pre
            class="mt-2 overflow-x-auto rounded bg-[var(--el-bg-canvas)] p-2 font-mono"
            data-testid="qr-payload"
            >{{ req.qrPayload }}</pre>
          <p class="mt-1 text-[11px] text-[var(--el-text-muted)]">
            {{ 'INPUT_CARD.QR_HINT' | translate }}
          </p>
          <div class="mt-2 flex justify-end">
            <button type="button" class="els-btn-primary" (click)="answer({ confirmed: true })">
              {{ 'INPUT_CARD.QR_DONE' | translate }}
            </button>
          </div>
        }
        @case ('CONFIRM') {
          @if (req.details; as details) {
            <ul class="mt-2 list-inside list-disc font-mono text-[11px] text-[var(--el-demo)]">
              @for (path of details.paths; track path) {
                <li>{{ path }}</li>
              }
            </ul>
          }
          <div class="mt-2 flex justify-end gap-2">
            <button type="button" class="els-btn" (click)="answer({ confirmed: false })">
              {{ 'INPUT_CARD.DENY' | translate }}
            </button>
            <button
              type="button"
              class="els-btn-primary"
              data-testid="confirm-allow"
              (click)="answer({ confirmed: true })"
            >
              {{ 'INPUT_CARD.ALLOW' | translate }}
            </button>
          </div>
        }
        @case ('CHOICE') {
          <div class="mt-2 flex flex-col gap-1" role="group">
            @for (option of req.options ?? []; track option.id) {
              <label class="flex items-center gap-2">
                <input
                  type="checkbox"
                  [checked]="choices().has(option.id)"
                  (change)="toggleChoice(option.id)"
                />
                {{ option.label }}
              </label>
            }
          </div>
          <div class="mt-2 flex justify-end">
            <button
              type="button"
              class="els-btn-primary"
              [disabled]="choices().size === 0"
              (click)="answer({ choiceIds: [...choices()] })"
            >
              {{ 'INPUT_CARD.SEND' | translate }}
            </button>
          </div>
        }
        @case ('FOLDER_PICK') {
          <div class="mt-2 flex gap-1" role="tablist">
            @for (provider of folderProviders; track provider) {
              <button
                type="button"
                role="tab"
                class="rounded px-2 py-0.5"
                [class.bg-[var(--el-accent)]]="folderProvider() === provider"
                [attr.aria-selected]="folderProvider() === provider"
                (click)="folderProvider.set(provider)"
              >
                {{ 'INPUT_CARD.FOLDER_' + provider.toUpperCase() | translate }}
              </button>
            }
          </div>
          @if (folderProvider() === 'local') {
            <div class="mt-2">
              <els-folder-browser
                (picked)="
                  answer({ folder: { provider: 'local', id: $event.path, path: $event.path } })
                "
              />
            </div>
          } @else {
            <input
              name="driveFolder"
              data-testid="drive-folder-id"
              class="mt-2 w-full rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-canvas)] px-2 py-1.5 font-mono"
              [placeholder]="'INPUT_CARD.DRIVE_FOLDER_ID' | translate"
              [(ngModel)]="driveFolderId"
            />
            <div class="mt-2 flex justify-end">
              <button
                type="button"
                class="els-btn-primary"
                [disabled]="!driveFolderId.trim()"
                (click)="answer({ folder: { provider: 'gdrive', id: driveFolderId.trim() } })"
              >
                {{ 'INPUT_CARD.SEND' | translate }}
              </button>
            </div>
          }
        }
        @case ('OAUTH_CONNECT') {
          <div class="mt-2 flex justify-end gap-2">
            <button type="button" class="els-btn" (click)="connectGoogle()">
              {{ 'INPUT_CARD.CONNECT_GOOGLE' | translate }}
            </button>
            <button type="button" class="els-btn-primary" (click)="answer({ confirmed: true })">
              {{ 'INPUT_CARD.DONE' | translate }}
            </button>
          </div>
        }
        @default {
          <div class="mt-2 flex justify-end">
            <button
              type="button"
              class="els-btn-primary"
              data-testid="instructions-done"
              (click)="answer({ confirmed: true })"
            >
              {{ 'INPUT_CARD.DONE' | translate }}
            </button>
          </div>
        }
      }
      @if (errorText(); as message) {
        <p class="mt-2 text-[var(--el-danger)]" role="alert">{{ message }}</p>
      }
    </article>
  `,
})
export class UserInputCardComponent {
  /**
   * V3-11: сессия задачи необязательна. На `/jobs/:id` (и в чате FILE_WRITE) ответы идут через
   * неё; в ленте пульта сессии нет — карточка сама вызывает API и сообщает `answered`.
   */
  private readonly session = inject(AgentJobSession, { optional: true });
  private readonly api = inject(ApiService);
  private readonly translate = inject(TranslateService);
  readonly request = input.required<UserInputRequest>();
  /** Ответ принят сервером (id запроса). */
  readonly answered = output<string>();

  private readonly localError = signal<string | null>(null);
  readonly errorText = computed(() => (this.session ? this.session.error() : this.localError()));

  readonly folderProviders = ['local', 'gdrive'] as const;
  readonly folderProvider = signal<'local' | 'gdrive'>('local');
  readonly choices = signal(new Set<string>());
  text = '';
  secret = '';
  driveFolderId = '';

  async answer(answer: Omit<UserInputAnswer, 'requestId'>): Promise<void> {
    const req = this.request();
    const ok = this.session
      ? await this.session.answer(req, answer)
      : await this.direct(() => this.api.answerUserInput(req.id, { requestId: req.id, ...answer }));
    if (ok) this.answered.emit(req.id);
  }

  async submitSecret(): Promise<void> {
    const value = this.secret;
    this.secret = '';
    const req = this.request();
    const ok = this.session
      ? await this.session.submitSecret(req, value)
      : await this.direct(() => this.api.submitUserInputSecret(req.id, value));
    if (ok) this.answered.emit(req.id);
  }

  /** Без сессии задачи: прямой вызов API с локальной ошибкой (не молча). */
  private async direct(call: () => Promise<unknown>): Promise<boolean> {
    this.localError.set(null);
    try {
      await call();
      return true;
    } catch (error) {
      this.localError.set(apiErrorMessage(error, this.translate.instant('COMMON.ERROR_GENERIC')));
      return false;
    }
  }

  toggleChoice(id: string): void {
    this.choices.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async connectGoogle(): Promise<void> {
    const { authUrl } = await this.api.getGoogleAuthUrl();
    window.open(authUrl, '_blank', 'noopener');
  }
}
