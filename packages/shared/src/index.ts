/**
 * @elsync/shared — контракты (типы + Zod). Переход V2 → V3 (docs/v3-refactor-plan.md):
 * - V3: `node.ts` (NodeManifest…), `workflow.ts` (Workflow, WorkflowGraph, GraphNodeV3…),
 *   `execution-data.ts` (INodeExecutionData…), `tenant.ts`, V3-блоки в run/chat/agent/memory/
 *   instructions/mcp/realtime (WorkflowRun, DeliveryReceipt, ChatCard, AgentJobKindV3…).
 * - V2 (@deprecated, живут до переименования сервера V3-06 и web V3-07, удаляются в V3-28):
 *   Routine* → Workflow*, Element* → Node*, PipelineDataPayload → INodeExecutionData,
 *   RunView/RunStepView/RunProgress → WorkflowRun/WorkflowRunStep/WorkflowRunProgress,
 *   ChatScopeType/WorktreeKind/AgentJobKind/McpTokenKind → …V3, GraphNode/GraphEdge → GraphNodeV3/GraphEdgeV3.
 *   Суффикс V3 снимается, когда V2-форма с тем же именем уходит из apps/*.
 */
export * from './agent.js';
export * from './alert.js';
export * from './api.js';
export * from './auth.js';
export * from './chat.js';
export * from './common.js';
export * from './console.js';
export * from './console-core.js';
export * from './device.js';
export * from './element.js';
export * from './execution-data.js';
export * from './execution-snapshot.js';
export * from './google.js';
export * from './instructions.js';
export * from './mcp.js';
export * from './memory.js';
export * from './node.js';
export * from './orchestrator.js';
export * from './flow.js';
export * from './webhook.js';
export * from './origin.js';
export * from './payload.js';
export * from './realtime.js';
export * from './routine.js';
export * from './run.js';
export * from './sandbox.js';
export * from './settings.js';
export * from './stt.js';
export * from './tenant.js';
export * from './workflow.js';
export * from './v3-views.js';
