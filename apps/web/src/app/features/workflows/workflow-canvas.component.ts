import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import {
  MAIN_PORT,
  MAIN_PORT_DEF,
  type GraphEdgeV3,
  type GraphNodeV3,
  type NodeCatalogItem,
  type NodeKind,
  type NodePort,
  type WorkflowGraph,
  type WorkflowRunProgress,
} from '@elsync/shared';
import {
  FCanvasComponent,
  type FCreateConnectionEvent,
  FFlowModule,
  type FMoveNodesEvent,
  type FSelectionChangeEvent,
  FZoomDirective,
} from '@foblex/flow';
import { TranslatePipe } from '@ngx-translate/core';
import { I18nService } from '../../core/i18n.service';

/** Порты узла на холсте (V3-14): из каталога, иначе по виду; плюс порты существующих рёбер. */
export interface CanvasNodePorts {
  inputs: NodePort[];
  outputs: NodePort[];
  /** Только `main` на входе и выходе — компактный узел с коннекторами по центру. */
  simple: boolean;
}

/** Новое ребро с холста: коннекторы `out:<nodeId>:<port>` → `in:<nodeId>:<port>`. */
export interface CanvasEdgeCreate {
  from: string;
  fromPort: string;
  to: string;
  toPort: string;
}

/** `out:<nodeId>:<port>` / `in:<nodeId>:<port>` → `{ nodeId, port }`. */
export function parseConnectorId(
  id: string,
  side: 'in' | 'out',
): { nodeId: string; port: string } | null {
  const prefix = `${side}:`;
  if (!id.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  const sep = rest.lastIndexOf(':');
  if (sep <= 0) return null;
  return { nodeId: rest.slice(0, sep), port: rest.slice(sep + 1) };
}

/** Холст графа сценария на базе @foblex/flow (§14.2). */
@Component({
  selector: 'els-workflow-canvas',
  imports: [FFlowModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      position: relative;
      width: 100%;
      height: 100%;
      min-height: 420px;
    }

    f-flow {
      display: block;
      width: 100%;
      height: 100%;
      min-height: 420px;
    }

    /* Позицию узла контролирует только fNodePosition (правило FF1011). */
    .els-flow-node {
      position: relative;
      box-sizing: border-box;
      min-width: 216px;
      max-width: 260px;
      padding: 10px 14px;
      border-radius: var(--el-radius, 8px);
      background-color: var(--el-bg-surface, #161b22);
      border: 1px solid var(--el-border, #30363d);
      color: var(--el-text, #e6edf3);
      cursor: grab;
      user-select: none;
    }

    .els-flow-node--demo {
      border: 1.5px dashed var(--el-demo, #d29922);
    }

    .els-flow-node--published {
      border: 1px solid var(--el-success, #2ea043);
    }

    .els-flow-node--selected {
      border-color: var(--el-accent, #2f81f7);
      box-shadow: 0 0 0 2px rgba(47, 129, 247, 0.3);
    }

    /* Явные размеры коннектора для точного hit-test (правило FF1010). */
    .els-connector {
      position: absolute;
      top: calc(50% - 7px);
      width: 14px;
      height: 14px;
      border-radius: 9999px;
      background-color: var(--el-bg-surface, #161b22);
      border: 2px solid var(--el-accent, #2f81f7);
      box-sizing: border-box;
    }

    .els-connector--target {
      left: -7px;
    }

    .els-connector--source {
      right: -7px;
      cursor: crosshair;
    }

    /* Именованные порты (If/Merge): коннектор на краю узла напротив подписи порта
       (padding узла 14px + половина коннектора 7px). Размер 14×14 — тот же (FF1010). */
    .els-port-row {
      position: relative;
      display: flex;
      align-items: center;
      gap: 4px;
      min-height: 18px;
    }

    .els-port-row > .els-connector--target {
      left: -21px;
      top: calc(50% - 7px);
    }

    .els-port-row > .els-connector--source {
      right: -21px;
      top: calc(50% - 7px);
    }
  `,
  template: `
    <div class="relative h-full w-full min-h-[420px] bg-[var(--el-bg-canvas)]">
      <f-flow
        fDraggable
        (fNodesRendered)="onNodesRendered()"
        (fMoveNodes)="onMoveNodes($event)"
        (fSelectionChange)="onSelectionChange($event)"
        (fCreateConnection)="onCreateConnection($event)"
      >
        <f-background>
          <f-circle-pattern />
        </f-background>

        <f-canvas fZoom>
          <f-connection-for-create fType="bezier">
            <f-connection-marker-arrow />
          </f-connection-for-create>
          @for (edge of graph().edges; track edge.id) {
            <f-connection
              [fConnectionId]="edge.id"
              [fSourceId]="edgeSourceConnectorId(edge)"
              [fTargetId]="edgeTargetConnectorId(edge)"
              fType="bezier"
              [class.is-selected]="isEdgeHighlighted(edge)"
            >
              <f-connection-marker-arrow />
            </f-connection>
          }

          @for (node of graph().nodes; track node.id) {
            <div
              fNode
              fDragHandle
              [fNodeId]="node.id"
              [fNodePosition]="node.position"
              class="els-flow-node"
              [class.els-flow-node--demo]="node.status === 'DEMO'"
              [class.els-flow-node--published]="node.status === 'PUBLISHED'"
              [class.els-flow-node--draft]="node.status === 'DRAFT'"
              [class.els-flow-node--selected]="selectedNodeId() === node.id"
              [attr.data-node-id]="node.id"
              [attr.data-node-status]="node.status"
              (click)="selectNode(node.id, $event)"
            >
              @let ports = nodePorts(node);
              @if (ports.simple) {
                @for (port of ports.inputs; track port.name) {
                  <div
                    fConnector
                    fConnectorType="target"
                    [fConnectorId]="targetConnectorId(node.id, port.name)"
                    fConnectorConnectableSide="left"
                    class="els-connector els-connector--target"
                    [attr.data-port]="port.name"
                  ></div>
                }
                @for (port of ports.outputs; track port.name) {
                  <div
                    fConnector
                    fConnectorType="source"
                    [fConnectorId]="sourceConnectorId(node.id, port.name)"
                    fConnectorConnectableSide="right"
                    class="els-connector els-connector--source"
                    [attr.data-port]="port.name"
                  ></div>
                }
              }

              <div class="flex items-start justify-between gap-2">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span aria-hidden="true" class="text-xs text-[var(--el-text-muted)]">
                    {{ kindGlyph(resolveKind(node.nodeType)) }}
                  </span>
                  <span class="truncate text-xs font-semibold text-[var(--el-text)]">
                    {{ node.label }}
                  </span>
                </div>
                <span
                  class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  [class]="nodeBadgeClass(node)"
                  data-testid="node-status-badge"
                >
                  {{ 'STATUS.' + node.status | translate }}
                </span>
              </div>

              <div class="mt-1 truncate font-mono text-[11px] text-[var(--el-text-muted)]">
                {{ node.nodeType }}
              </div>

              @if (!ports.simple) {
                <div
                  class="mt-2 flex items-start justify-between gap-3 text-[10px]"
                  data-testid="node-ports"
                >
                  <div class="flex flex-col gap-1">
                    @for (port of ports.inputs; track port.name) {
                      <div class="els-port-row text-[var(--el-text-muted)]">
                        <div
                          fConnector
                          fConnectorType="target"
                          [fConnectorId]="targetConnectorId(node.id, port.name)"
                          fConnectorConnectableSide="left"
                          class="els-connector els-connector--target"
                          [attr.data-port]="port.name"
                        ></div>
                        <span data-testid="port-label-in">{{ portLabel(port) }}</span>
                      </div>
                    }
                  </div>
                  <div class="flex flex-col items-end gap-1">
                    @for (port of ports.outputs; track port.name) {
                      <div class="els-port-row justify-end text-[var(--el-text-muted)]">
                        @if (portCount(node.id, port.name); as count) {
                          <span
                            class="rounded bg-[rgba(47,129,247,0.16)] px-1 font-mono text-[var(--el-accent)]"
                            data-testid="port-badge"
                            [attr.data-port]="port.name"
                            >{{ count.value }}</span
                          >
                        }
                        <span data-testid="port-label-out">{{ portLabel(port) }}</span>
                        <div
                          fConnector
                          fConnectorType="source"
                          [fConnectorId]="sourceConnectorId(node.id, port.name)"
                          fConnectorConnectableSide="right"
                          class="els-connector els-connector--source"
                          [attr.data-port]="port.name"
                        ></div>
                      </div>
                    }
                  </div>
                </div>
              }

              <div
                class="mt-2 flex items-center justify-between gap-2 border-t border-[var(--el-border)] pt-1.5 text-[11px]"
              >
                <span class="font-mono text-[var(--el-text)]" data-testid="node-counter">
                  @if (totalItems() !== null) {
                    {{
                      'CANVAS.NODE_COUNTER'
                        | translate: { done: nodeDone(node.id), total: totalItems() }
                    }}
                  } @else {
                    {{
                      'CANVAS.NODE_COUNTER'
                        | translate: { done: nodeDone(node.id), total: ('COMMON.NONE' | translate) }
                    }}
                  }
                </span>

                @if (nodeFailed(node.id) > 0) {
                  <span
                    class="inline-flex items-center gap-1 rounded bg-[rgba(248,81,73,0.16)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--el-danger)]"
                    data-testid="node-error-badge"
                  >
                    <span aria-hidden="true">!</span>
                    <span>{{
                      'CANVAS.NODE_FAILED' | translate: { failed: nodeFailed(node.id) }
                    }}</span>
                  </span>
                }
              </div>
            </div>
          }
        </f-canvas>

        <f-minimap />
      </f-flow>

      @if (graph().nodes.length === 0) {
        <div class="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
          <p
            class="rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] px-4 py-3 text-xs text-[var(--el-text-muted)]"
          >
            {{ 'CANVAS.NO_NODES' | translate }}
          </p>
        </div>
      }

      <div
        role="toolbar"
        [attr.aria-label]="'CANVAS.TOOLBAR_LABEL' | translate"
        class="absolute bottom-3 left-3 z-10 flex items-center gap-1 rounded-[var(--el-radius)] border border-[var(--el-border)] bg-[var(--el-bg-surface)] p-1"
      >
        <button
          type="button"
          class="min-h-7 min-w-7 rounded px-2 text-xs text-[var(--el-text)] hover:bg-[var(--el-bg-overlay)]"
          [attr.aria-label]="'CANVAS.ZOOM_IN' | translate"
          (click)="zoomIn()"
        >
          +
        </button>
        <button
          type="button"
          class="min-h-7 min-w-7 rounded px-2 text-xs text-[var(--el-text)] hover:bg-[var(--el-bg-overlay)]"
          [attr.aria-label]="'CANVAS.ZOOM_OUT' | translate"
          (click)="zoomOut()"
        >
          −
        </button>
        <button
          type="button"
          class="min-h-7 rounded px-2 text-xs text-[var(--el-text)] hover:bg-[var(--el-bg-overlay)]"
          (click)="fitToScreen()"
        >
          {{ 'CANVAS.FIT_SCREEN' | translate }}
        </button>
      </div>
    </div>
  `,
})
export class WorkflowCanvasComponent {
  readonly graph = input.required<WorkflowGraph>();
  readonly runProgress = input<WorkflowRunProgress | null>(null);
  readonly nodes = input<NodeCatalogItem[]>([]);
  readonly selectedNodeId = input<string | null>(null);
  /** V3-14: items по выходным портам за текущий запуск (`nodeId → port → n`). */
  readonly portCounts = input<Readonly<Record<string, Readonly<Record<string, number>>>>>({});

  readonly nodeSelected = output<string | null>();
  readonly nodesMoved = output<Array<{ id: string; position: { x: number; y: number } }>>();
  readonly edgeCreated = output<CanvasEdgeCreate>();

  private readonly i18n = inject(I18nService);

  private readonly canvasRef = viewChild(FCanvasComponent);
  private readonly zoomRef = viewChild(FZoomDirective);

  private hasFittedInitial = false;

  readonly totalItems = computed(() => this.runProgress()?.itemsTotal ?? null);

  private readonly catalogByKey = computed(() => {
    const map = new Map<string, NodeCatalogItem>();
    for (const item of this.nodes()) map.set(item.manifest.key, item);
    return map;
  });

  /** Порты всех узлов графа: каталог → вид узла, плюс порты из рёбер (узел вне каталога). */
  private readonly portsByNodeId = computed(() => {
    const map = new Map<string, CanvasNodePorts>();
    const graph = this.graph();
    for (const node of graph.nodes) {
      const manifest = this.catalogByKey().get(node.nodeType)?.manifest;
      const kind = this.resolveKind(node.nodeType);
      const inputs = [...(manifest?.inputPorts ?? (kind === 'TRIGGER' ? [] : [MAIN_PORT_DEF]))];
      const outputs = [
        ...(manifest?.outputPorts ?? (kind === 'DESTINATION' ? [] : [MAIN_PORT_DEF])),
      ];
      for (const edge of graph.edges) {
        if (edge.to === node.id && !inputs.some((p) => p.name === edge.toPort)) {
          inputs.push({ name: edge.toPort, label: { ru: edge.toPort, en: edge.toPort } });
        }
        if (edge.from === node.id && !outputs.some((p) => p.name === edge.fromPort)) {
          outputs.push({ name: edge.fromPort, label: { ru: edge.fromPort, en: edge.fromPort } });
        }
      }
      const simple = [...inputs, ...outputs].every((p) => p.name === MAIN_PORT);
      map.set(node.id, { inputs, outputs, simple });
    }
    return map;
  });

  private readonly nodeKindsByKey = computed(() => {
    const map = new Map<string, NodeKind>();
    for (const item of this.nodes()) {
      map.set(item.manifest.key, item.manifest.kind);
    }
    return map;
  });

  nodePorts(node: GraphNodeV3): CanvasNodePorts {
    return this.portsByNodeId().get(node.id) ?? { inputs: [], outputs: [], simple: true };
  }

  portLabel(port: NodePort): string {
    return this.i18n.localizedText(port.label, port.name);
  }

  /** Бейдж порта: `{ value }` (0 тоже показывается), `null` — запуска не было. */
  portCount(nodeId: string, port: string): { value: number } | null {
    const counts = this.portCounts()[nodeId];
    if (!counts) return null;
    return { value: counts[port] ?? 0 };
  }

  targetConnectorId(nodeId: string, port: string = MAIN_PORT): string {
    return `in:${nodeId}:${port}`;
  }

  sourceConnectorId(nodeId: string, port: string = MAIN_PORT): string {
    return `out:${nodeId}:${port}`;
  }

  edgeSourceConnectorId(edge: GraphEdgeV3): string {
    return this.sourceConnectorId(edge.from, edge.fromPort);
  }

  edgeTargetConnectorId(edge: GraphEdgeV3): string {
    return this.targetConnectorId(edge.to, edge.toPort);
  }

  resolveKind(nodeType: string): NodeKind {
    const known = this.nodeKindsByKey().get(nodeType);
    if (known) return known;
    if (/\.(source|trigger)$/.test(nodeType)) return 'TRIGGER';
    if (/\.(receiver|destination|delivery)$/.test(nodeType)) return 'DESTINATION';
    return 'ACTION';
  }

  kindGlyph(kind: NodeKind): string {
    switch (kind) {
      case 'TRIGGER':
        return '⇢';
      case 'ACTION':
        return '⚙';
      case 'DESTINATION':
        return '⇥';
    }
  }

  nodeBadgeClass(node: GraphNodeV3): string {
    switch (node.status) {
      case 'DEMO':
        return 'border border-dashed border-[var(--el-demo)] bg-[rgba(210,153,34,0.16)] text-[var(--el-demo)]';
      case 'PUBLISHED':
        return 'border border-[var(--el-success)] bg-[rgba(46,160,67,0.16)] text-[var(--el-success)]';
      case 'DRAFT':
      case 'ARCHIVED':
        return 'border border-[var(--el-border)] bg-[var(--el-bg-canvas)] text-[var(--el-text-muted)]';
    }
  }

  nodeDone(nodeId: string): number {
    return this.runProgress()?.perNode[nodeId]?.done ?? 0;
  }

  nodeFailed(nodeId: string): number {
    return this.runProgress()?.perNode[nodeId]?.failed ?? 0;
  }

  isEdgeHighlighted(edge: GraphEdgeV3): boolean {
    const selected = this.selectedNodeId();
    return selected !== null && (edge.from === selected || edge.to === selected);
  }

  selectNode(nodeId: string, event: MouseEvent): void {
    event.stopPropagation();
    this.nodeSelected.emit(nodeId);
  }

  onSelectionChange(event: FSelectionChangeEvent): void {
    const first = event.nodeIds[0] ?? null;
    this.nodeSelected.emit(first);
  }

  onMoveNodes(event: FMoveNodesEvent): void {
    if (event.nodes.length === 0) return;
    this.nodesMoved.emit(
      event.nodes.map((n) => ({
        id: n.id,
        position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
      })),
    );
  }

  onCreateConnection(event: FCreateConnectionEvent): void {
    if (!event.targetId) return;
    const from = parseConnectorId(event.sourceId, 'out');
    const to = parseConnectorId(event.targetId, 'in');
    if (from && to && from.nodeId !== to.nodeId) {
      this.edgeCreated.emit({
        from: from.nodeId,
        fromPort: from.port,
        to: to.nodeId,
        toPort: to.port,
      });
    }
  }

  onNodesRendered(): void {
    if (this.hasFittedInitial || this.graph().nodes.length === 0) return;
    this.hasFittedInitial = true;
    this.canvasRef()?.fitToScreen({ x: 48, y: 48 }, false, false, 1);
  }

  zoomIn(): void {
    this.zoomRef()?.zoomIn();
  }

  zoomOut(): void {
    this.zoomRef()?.zoomOut();
  }

  fitToScreen(): void {
    if (this.graph().nodes.length === 0) return;
    this.canvasRef()?.fitToScreen({ x: 48, y: 48 }, true, false, 1);
  }
}
