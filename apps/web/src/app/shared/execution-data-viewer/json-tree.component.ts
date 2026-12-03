import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

type JsonNodeKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

function kindOf(value: unknown): JsonNodeKind {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  return 'boolean';
}

/** Дерево JSON: объекты/массивы сворачиваются (`<details>`), первые уровни раскрыты. */
@Component({
  selector: 'els-json-tree',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @switch (kind()) {
      @case ('object') {
        <details [open]="depth() < 2" class="pl-3">
          <summary class="-ml-3 cursor-pointer select-none">
            @if (name() !== null) {
              <span class="text-[var(--el-accent)]">{{ name() }}</span><span
                class="text-[var(--el-text-muted)]"
                >:
              </span>
            }
            <span class="text-[var(--el-text-muted)]"
              >{{ '{' }}{{ entries().length }}{{ '}' }}</span
            >
          </summary>
          @for (entry of entries(); track entry[0]) {
            <els-json-tree [value]="entry[1]" [name]="entry[0]" [depth]="depth() + 1" />
          }
        </details>
      }
      @case ('array') {
        <details [open]="depth() < 2" class="pl-3">
          <summary class="-ml-3 cursor-pointer select-none">
            @if (name() !== null) {
              <span class="text-[var(--el-accent)]">{{ name() }}</span><span
                class="text-[var(--el-text-muted)]"
                >:
              </span>
            }
            <span class="text-[var(--el-text-muted)]">[{{ entries().length }}]</span>
          </summary>
          @for (entry of entries(); track entry[0]) {
            <els-json-tree [value]="entry[1]" [name]="entry[0]" [depth]="depth() + 1" />
          }
        </details>
      }
      @default {
        <div class="break-all pl-3" data-testid="json-leaf">
          @if (name() !== null) {
            <span class="text-[var(--el-accent)]">{{ name() }}</span><span
              class="text-[var(--el-text-muted)]"
              >:
            </span>
          }
          <span [class]="leafClass()">{{ leafText() }}</span>
        </div>
      }
    }
  `,
})
export class JsonTreeComponent {
  readonly value = input<unknown>(null);
  readonly name = input<string | null>(null);
  readonly depth = input(0);

  readonly kind = computed(() => kindOf(this.value()));
  readonly entries = computed<[string, unknown][]>(() => {
    const v = this.value();
    if (Array.isArray(v)) return v.map((item, i) => [String(i), item]);
    if (typeof v === 'object' && v !== null) return Object.entries(v);
    return [];
  });
  readonly leafText = computed(() => {
    const v = this.value();
    return typeof v === 'string' ? JSON.stringify(v) : String(v ?? null);
  });
  readonly leafClass = computed(() => {
    switch (this.kind()) {
      case 'string':
        return 'text-[var(--el-success)]';
      case 'number':
        return 'text-[var(--el-demo)]';
      default:
        return 'text-[var(--el-text-muted)]';
    }
  });
}
