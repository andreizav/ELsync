import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** Пустая оболочка приложения; layout, i18n и холст — в T09. */
@Component({
  selector: 'els-root',
  imports: [RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="shell">
      <router-outlet />
    </div>
  `,
  styles: `
    .shell {
      min-height: 100vh;
    }
  `,
})
export class App {}
