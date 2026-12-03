import {
  AgentInstructionStatusSchema,
  AgentJobStatusSchema,
  AlertStatusSchema,
  BudgetLimitActionSchema,
  ChatScopeTypeV3Schema,
  OutboxStatusSchema,
  TokenBudgetScopeSchema,
  ChatModeSchema,
  ChatRoleSchema,
  CliAgentTypeSchema,
  RoleSchema,
  WorktreeKindV3Schema,
  ContextModeSchema,
  DefinitionOriginSchema,
  DeviceCategorySchema,
  NodeKindSchema,
  NodeVisibilitySchema,
  ExecutionModeSchema,
  LifecycleStatusSchema,
  McpTokenKindV3Schema,
  ProviderTypeSchema,
  RunStatusSchema,
  RunTargetSchema,
  StepStatusSchema,
  TriggerTypeV3Schema,
  UserInputKindSchema,
  UserInputStatusSchema,
} from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import * as Db from '../generated/prisma/enums.js';

/** Enum Prisma (§6) и Zod-контракты (§3) обязаны совпадать — иначе значение из БД не пройдёт схему. */
describe('enum Prisma ≡ контракты @elsync/shared', () => {
  it.each([
    ['Lifecycle', Db.Lifecycle, LifecycleStatusSchema.options],
    // V3 (🔒 V3-05): enum БД переименованы, API V2 — через мосты *ToV3/*FromV3.
    ['NodeKind', Db.NodeKind, NodeKindSchema.options],
    ['NodeOrigin', Db.NodeOrigin, DefinitionOriginSchema.options],
    ['NodeVisibility', Db.NodeVisibility, NodeVisibilitySchema.options],
    ['ExecutionMode', Db.ExecutionMode, ExecutionModeSchema.options],
    ['ContextMode', Db.ContextMode, ContextModeSchema.options],
    ['TriggerType', Db.TriggerType, TriggerTypeV3Schema.options],
    ['RunStatus', Db.RunStatus, RunStatusSchema.options],
    ['StepStatus', Db.StepStatus, StepStatusSchema.options],
    ['RunTarget', Db.RunTarget, RunTargetSchema.options],
    ['DeviceCategory', Db.DeviceCategory, DeviceCategorySchema.options],
    ['ProviderType', Db.ProviderType, ProviderTypeSchema.options],
    ['AgentJobStatus', Db.AgentJobStatus, AgentJobStatusSchema.options],
    ['InputKind', Db.InputKind, UserInputKindSchema.options],
    ['InputStatus', Db.InputStatus, UserInputStatusSchema.options],
    ['Role', Db.Role, RoleSchema.options],
    ['WorktreeKind', Db.WorktreeKind, WorktreeKindV3Schema.options],
    ['ChatMode', Db.ChatMode, ChatModeSchema.options],
    ['ChatRole', Db.ChatRole, ChatRoleSchema.options],
    ['CliAgentType', Db.CliAgentType, CliAgentTypeSchema.options],
    ['McpTokenKind', Db.McpTokenKind, McpTokenKindV3Schema.options],
    ['AlertStatus', Db.AlertStatus, AlertStatusSchema.options],
    // V2 (U02)
    ['ChatScopeType', Db.ChatScopeType, ChatScopeTypeV3Schema.options],
    ['OutboxStatus', Db.OutboxStatus, OutboxStatusSchema.options],
    ['AgentInstructionStatus', Db.AgentInstructionStatus, AgentInstructionStatusSchema.options],
    ['TokenBudgetScope', Db.TokenBudgetScope, TokenBudgetScopeSchema.options],
    ['BudgetLimitAction', Db.BudgetLimitAction, BudgetLimitActionSchema.options],
  ])('%s', (_name, prismaEnum, contract) => {
    expect(Object.values(prismaEnum)).toEqual([...contract]);
  });
});
