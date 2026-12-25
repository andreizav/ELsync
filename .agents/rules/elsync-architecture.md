---
trigger: model_decision
description: Full Elsync architecture invariants and V2→V3 vocabulary map — data contract, Queue Mode, idempotency, Alert & Resume, Action/Tool, DB-First console, 3-Tier RAG. Read when changing engine, data model, queues, actions, chat/console or RAG code.
---

# elsync — full architectural invariants (V3)

Short version — `elsync-core.md` §0–§1 (always loaded). Here is the full text; read when editing core, data, queues, Action, console, or RAG.

## 0. V2 → V3 transition period
- Code before tickets V3-03…V3-08 still uses the V2 vocabulary. Mapping (V2 → V3): `Routine → Workflow`, `Element/ElementDefinition → Node/NodeDefinition`, `SOURCE → TRIGGER`, `MANIPULATOR → ACTION (Tool outside the graph)`, `RECEIVER → DESTINATION (Delivery)`, `PipelineDataPayload → INodeExecutionData[]`, `PayloadSnapshot → ExecutionSnapshot`, `TransferReceipt → DeliveryReceipt`, tenant `local → owner`.
- **Write new code only in the V3 vocabulary.** When editing an old module without its rename ticket, match the surrounding code style; rename only in its dedicated plan ticket.
- Transitional aliases (`@deprecated` types, REST `/routines/*`, `/elements/*`, `NODE_KEY_ALIASES`) live until V3-28 and must not be used in new code.

## 1. Architectural invariants
1. **Scenario graph (`Workflow`) — DAG:** `Triggers → Actions → Destinations`, branching by named ports (`fromPort`/`toPort`, e.g. `true/false` on `flow.if.action`) and merges (`flow.merge.action`), no cycles. Strict validation on run/publish; incremental assembly is allowed in `DRAFT`.
2. **Trigger is a graph node** (`kind: 'TRIGGER'`, `activation`). There are no separate "out-of-graph triggers"; cursors live in `trigger_states`.
3. **Isolation:** each `NodeInstance` belongs to one version of one scenario; `NodeDefinition` is a template/code. There is no shared mutable state between scenarios. A scenario has `enabled`, cloning, `executionMode: auto | step_confirm`, priority, `concurrency`.
4. **Unified data contract:** nodes exchange only batches of `INodeExecutionData[]` from `@elsync/shared` (`json` ≤ 256 KB, `binary` — `IBinaryFileRef` with `file://` strictly inside `ELSYNC_ARTIFACTS_DIR`, `pairedItem`, `meta { itemId, itemKey, rootItemId, origin, lineage, producedBy }`). Heavy payloads — by reference only, not in RAM/JSON/Redis. `contextMode: result_only | full_history`; on Destination — `preserveIncomingKind`.
5. **Multi-tenancy from day one:** all tables and Qdrant collections have `tenant_id` (single tenant is `owner`) and `namespace` (`default` | `workflow:<id>` | …). Querying PostgreSQL/Qdrant without a `tenantId` filter is forbidden at the type level (`TenantScoped`) and runtime. `OriginContext { tenantId, namespace, workflowRunId, triggerType, deviceId?, accountId? }` is on every item, run, alert, and Qdrant point.
6. **Contracts — only in `packages/shared`** (types + Zod). Do not duplicate in `apps/*`; import from `@elsync/shared`.
7. **Statuses:** scenario/node `DRAFT | DEMO | PUBLISHED | ARCHIVED`. `DEMO` — in branch/worktree, `PUBLISHED` — only what is merged into `main`.
8. **Queue Mode:** `ELSYNC_PROCESS_ROLE = all | main | worker`. Main — HTTP/WS/webhooks/trigger listeners and job enqueueing; worker — execution (`workflow_runs`, `chat_realtime`, `ingestion_pipeline`, `rag_compaction`); `agent_worktree` — in main. Any run goes through BullMQ with a deterministic `jobId`, priority, `removeOnComplete`/`removeOnFail`, and concurrency limit; bypassing the queue is forbidden (except unit tests).
9. **Idempotency:** dedup `SHA-256(normalizedPathOrId | contentSha256 | sourceOrRunMarker)` in `namespace`; ingestion — `SHA-256(tenantId | namespace | source | externalId | contentHash)`. Engine's own writes to watched locations are ignored (write-ledger). `MOVE_TO_CLOUD` — only `Verify-Before-Delete` by `DeliveryReceipt { verified, sha256 }`.
10. **Alert & Resume:** step input snapshot is saved, run → `PAUSED_ALERT`, notification with `deviceId`/`accountId`, resume from the interrupted step (`retry | skip_step | abort_run` or AI resolver JSON decision). Silent error swallowing is forbidden.
11. **Action = Tool, Schema-First, "one core — thin adapters":**
    - single `execute` implementation for `graph` (`WorkflowActionAdapter`), `api`, and `mcp`, with no dependency on `ctx.node.workflowId` and `NodeState`;
    - manifest: `key` (suffix `.trigger | .action | .destination | .delivery`), `version`, `inputSchema`, `configSchema` (secrets — `secret://<id>`), `outputSchema`, `uiSchema`, `executionModel: 'sync' | 'async_job'`, ports, `exposure { asMcp, asApi, visibility: 'private' | 'marketplace', mcpToolName?, scopes }` — all **opt-in, closed by default**;
    - separate process/container per node is forbidden. User/dynamic code — **only** in QuickJS/WASM sandbox (`worker_threads`-pool, ≤ 128 MB, ≤ 30 s, no `fs/process/env/net/secrets`); `eval`/`new Function`/`vm` for user code are forbidden;
    - external clients (REST/MCP) are forbidden from `file://`/`binary.uri` → `403 ARTIFACT_PATH_FORBIDDEN`; only inline JSON ≤ 256 KB or `artifactId` from `POST /api/v1/artifacts/upload` within `tenantId + namespace`. All calls — in `token_usage`.
12. **Console ("Brain" vs "Hands"), DB-First:**
    - Console and node chat — strictly **Read-Only** (`scopeType: 'PROJECT' | 'WORKFLOW' | 'NODE'`). Code/file changes — only `agent_instructions` → `agent_worktree` → git worktree. Exception — `/work` mode of a thread with a CLI target (full repository control on owner command, `/read` — back).
    - **Exactly 2 writes per message/instruction:** `INSERT (QUEUED)` + enqueue to BullMQ, then one final `UPDATE (COMPLETED | FAILED)`. Tokens and steps stream over Socket.IO **in RAM only**; frame-by-frame DB updates are forbidden. Heavy logs/diffs — to disk (`file://`, TTL 7–14 days).
13. **3-tier storage and RAG:**
    - Tier 1 Transit — noise filtering and dedup **before** DB write, STT/OCR in RAM/`tmpfs`, `wrapExternalData`;
    - Tier 2 RawArchive — originals in PostgreSQL (`raw_archive_entries`, `contact_dossiers`), optional `.md`-mirror via write-ledger;
    - Tier 3 — in Qdrant `elsync_rag_v1` **only** compressed units (rolling summary, key facts, dossiers) with `raw_entry_ids[]`. **Raw messenger/chat/log messages are never indexed directly into Qdrant.** `elsync_experience_v1` — only approved items (summaries, `SKILL.md`, node contracts, `agent_instructions` results).
    - Chat Sliding Window: system contract (Prompt Caching) + `rollingSummary` + 6–10 messages + top-3 from Qdrant. `token_budgets` budgets: 80% — `budget.warning`, 100% — pause or local model.
14. **Code self-modification** — fully automated inside git worktree → gates → explicit user confirmation → merge into `main`. The agent never writes to the `main` working copy.
15. **UI-First:** every ticket — vertical slice with a visible UI result (`pnpm dev:ui` / `pnpm dev`, or `/lab` for server changes) and `pnpm ui:snap` screenshots in `reports/ui/<ticket>/`. Order: contract → UI on fixtures → server → e2e.
