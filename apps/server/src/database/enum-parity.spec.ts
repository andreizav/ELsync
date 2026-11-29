import {
  AgentInstructionStatusSchema,
  AgentJobStatusSchema,
  AlertStatusSchema,
  BudgetLimitActionSchema,
  ChatScopeTypeSchema,
  OutboxStatusSchema,
  TokenBudgetScopeSchema,
  ChatModeSchema,
  ChatRoleSchema,
  CliAgentTypeSchema,
  RoleSchema,
  WorktreeKindSchema,
  ContextModeSchema,
  DefinitionOriginSchema,
  DeviceCategorySchema,
  ElementKindSchema,
  ExecutionModeSchema,
  LifecycleStatusSchema,
  McpTokenKindSchema,
  ProviderTypeSchema,
  RunStatusSchema,
  RunTargetSchema,
  StepStatusSchema,
  TriggerTypeSchema,
  UserInputKindSchema,
  UserInputStatusSchema,
} from '@elsync/shared';
import { describe, expect, it } from 'vitest';
import * as Db from '../generated/prisma/enums.js';

/** Enum Prisma (§6) и Zod-контракты (§3) обязаны совпадать — иначе значение из БД не пройдёт схему. */
describe('enum Prisma ≡ контракты @elsync/shared', () => {
  it.each([
    ['Lifecycle', Db.Lifecycle, LifecycleStatusSchema.options],
    ['ElementKind', Db.ElementKind, ElementKindSchema.options],
    ['ElementOrigin', Db.ElementOrigin, DefinitionOriginSchema.options],
    ['ExecutionMode', Db.ExecutionMode, ExecutionModeSchema.options],
    ['ContextMode', Db.ContextMode, ContextModeSchema.options],
    ['TriggerType', Db.TriggerType, TriggerTypeSchema.options],
    ['RunStatus', Db.RunStatus, RunStatusSchema.options],
    ['StepStatus', Db.StepStatus, StepStatusSchema.options],
    ['RunTarget', Db.RunTarget, RunTargetSchema.options],
    ['DeviceCategory', Db.DeviceCategory, DeviceCategorySchema.options],
    ['ProviderType', Db.ProviderType, ProviderTypeSchema.options],
    ['AgentJobStatus', Db.AgentJobStatus, AgentJobStatusSchema.options],
    ['InputKind', Db.InputKind, UserInputKindSchema.options],
    ['InputStatus', Db.InputStatus, UserInputStatusSchema.options],
    ['Role', Db.Role, RoleSchema.options],
    ['WorktreeKind', Db.WorktreeKind, WorktreeKindSchema.options],
    ['ChatMode', Db.ChatMode, ChatModeSchema.options],
    ['ChatRole', Db.ChatRole, ChatRoleSchema.options],
    ['CliAgentType', Db.CliAgentType, CliAgentTypeSchema.options],
    ['McpTokenKind', Db.McpTokenKind, McpTokenKindSchema.options],
    ['AlertStatus', Db.AlertStatus, AlertStatusSchema.options],
    // V2 (U02)
    ['ChatScopeType', Db.ChatScopeType, ChatScopeTypeSchema.options],
    ['OutboxStatus', Db.OutboxStatus, OutboxStatusSchema.options],
    ['AgentInstructionStatus', Db.AgentInstructionStatus, AgentInstructionStatusSchema.options],
    ['TokenBudgetScope', Db.TokenBudgetScope, TokenBudgetScopeSchema.options],
    ['BudgetLimitAction', Db.BudgetLimitAction, BudgetLimitActionSchema.options],
  ])('%s', (_name, prismaEnum, contract) => {
    expect(Object.values(prismaEnum)).toEqual([...contract]);
  });
});
