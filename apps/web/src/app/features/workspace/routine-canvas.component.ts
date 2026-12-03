import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import type {
  ElementCatalogItem,
  ElementKind,
  GraphEdge,
  GraphNode,
  RoutineGraph,
  RunProgress,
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

/** Холст графа рутины на базе @foblex/flow (§14.2). */
@Component({
  selector: 'els-routine-canvas',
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
              @if (hasTargetConnector(node.id, node.elementKey)) {
                <div
                  fConnector
                  fConnectorType="target"
                  [fConnectorId]="targetConnectorId(node.id)"
                  fConnectorConnectableSide="left"
                  class="els-connector els-connector--target"
                ></div>
              }

              @if (hasSourceConnector(node.id, node.elementKey)) {
                <div
                  fConnector
                  fConnectorType="source"
                  [fConnectorId]="sourceConnectorId(node.id)"
                  fConnectorConnectableSide="right"
                  class="els-connector els-connector--source"
                ></div>
              }

              <div class="flex items-start justify-between gap-2">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span aria-hidden="true" class="text-xs text-[var(--el-text-muted)]">
                    {{ kindGlyph(resolveKind(node.elementKey)) }}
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
                {{ node.elementKey }}
              </div>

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
export class RoutineCanvasComponent {
  readonly graph = input.required<RoutineGraph>();
  readonly runProgress = input<RunProgress | null>(null);
  readonly elements = input<ElementCatalogItem[]>([]);
  readonly selectedNodeId = input<string | null>(null);

  readonly nodeSelected = output<string | null>();
  readonly nodesMoved = output<Array<{ id: string; position: { x: number; y: number } }>>();
  readonly edgeCreated = output<{ from: string; to: string }>();

  private readonly canvasRef = viewChild(FCanvasComponent);
  private readonly zoomRef = viewChild(FZoomDirective);

  private hasFittedInitial = false;

  readonly totalItems = computed(() => this.runProgress()?.itemsTotal ?? null);

  private readonly elementKindsByKey = computed(() => {
    const map = new Map<string, ElementKind>();
    for (const item of this.elements()) {
      map.set(item.manifest.key, item.manifest.kind);
    }
    return map;
  });

  private readonly incomingNodeIds = computed(() => {
    const set = new Set<string>();
    for (const edge of this.graph().edges) {
      set.add(edge.to);
    }
    return set;
  });

  private readonly outgoingNodeIds = computed(() => {
    const set = new Set<string>();
    for (const edge of this.graph().edges) {
      set.add(edge.from);
    }
    return set;
  });

  targetConnectorId(nodeId: string): string {
    return `in:${nodeId}`;
  }

  sourceConnectorId(nodeId: string): string {
    return `out:${nodeId}`;
  }

  edgeSourceConnectorId(edge: GraphEdge): string {
    return this.sourceConnectorId(edge.from);
  }

  edgeTargetConnectorId(edge: GraphEdge): string {
    return this.targetConnectorId(edge.to);
  }

  hasTargetConnector(nodeId: string, elementKey: string): boolean {
    if (this.incomingNodeIds().has(nodeId)) return true;
    return this.resolveKind(elementKey) !== 'SOURCE';
  }

  hasSourceConnector(nodeId: string, elementKey: string): boolean {
    if (this.outgoingNodeIds().has(nodeId)) return true;
    return this.resolveKind(elementKey) !== 'RECEIVER';
  }

  resolveKind(elementKey: string): ElementKind {
    const known = this.elementKindsByKey().get(elementKey);
    if (known) return known;
    if (/\.(source|trigger)$/.test(elementKey)) return 'SOURCE';
    if (/\.(receiver|destination|delivery)$/.test(elementKey)) return 'RECEIVER';
    return 'MANIPULATOR';
  }

  kindGlyph(kind: ElementKind): string {
    switch (kind) {
      case 'SOURCE':
        return '⇢';
      case 'MANIPULATOR':
        return '⚙';
      case 'RECEIVER':
        return '⇥';
    }
  }

  nodeBadgeClass(node: GraphNode): string {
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

  isEdgeHighlighted(edge: GraphEdge): boolean {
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
    const from = event.sourceId.startsWith('out:') ? event.sourceId.slice(4) : null;
    const to = event.targetId.startsWith('in:') ? event.targetId.slice(3) : null;
    if (from && to && from !== to) {
      this.edgeCreated.emit({ from, to });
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
