import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NAMESPACE,
  LEGACY_TENANT_ID,
  TenantScopeError,
  TenantScopeSchema,
  assertTenantScoped,
  type TenantScoped,
} from './tenant.js';

describe('tenant', () => {
  it('константы V3', () => {
    expect(DEFAULT_NAMESPACE).toBe('default');
    expect(LEGACY_TENANT_ID).toBe('local');
    expect(TenantScopeSchema.parse({ tenantId: 'owner', namespace: 'default' })).toBeTruthy();
  });

  it('assertTenantScoped: без tenantId — TENANT_SCOPE_REQUIRED', () => {
    expect(() => assertTenantScoped({ namespace: 'default' })).toThrow(TenantScopeError);
    expect(() => assertTenantScoped({ tenantId: '' })).toThrow(TenantScopeError);
    const query = { tenantId: 'owner', id: 'x' };
    assertTenantScoped(query);
    const scoped: TenantScoped<{ id: string }> = query;
    expect(scoped.tenantId).toBe('owner');
  });

  it('TenantScoped без tenantId не компилируется', () => {
    // @ts-expect-error — tenantId обязателен (инвариант 5)
    const bad: TenantScoped<{ id: string }> = { id: 'x' };
    expect(bad).toBeDefined();
  });
});
