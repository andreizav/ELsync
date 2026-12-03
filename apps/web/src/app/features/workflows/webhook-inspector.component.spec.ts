import { TestBed } from '@angular/core/testing';
import type { WebhookTokenResponse, WebhookTriggerInfo } from '@elsync/shared';
import { vi } from 'vitest';
import { ApiService } from '../../core/api.service';
import { provideWebTest } from '../../testing/test-providers';
import { WebhookInspectorComponent } from './webhook-inspector.component';

const WF_ID = '0b0f6d0e-2a4c-4f2e-9a57-3c1d2e4f5a6b';
const NODE_ID = '01937a5e-0001-7000-8000-000000000001';

const BASE_INFO: WebhookTriggerInfo = {
  workflowId: WF_ID,
  nodeId: NODE_ID,
  namespace: 'default',
  path: 'orders/new',
  method: 'POST',
  url: 'http://127.0.0.1:3000/webhooks/default/orders/new',
  hasToken: false,
  respond: 'immediately',
  hmac: false,
  published: true,
};

describe('WebhookInspectorComponent (V3-15)', () => {
  it('показывает URL, curl и выпускает одноразовый токен', async () => {
    const issued: WebhookTokenResponse = {
      nodeId: NODE_ID,
      token: 'whsec_test_token_0123456789abcdef0123456789abcd',
      issuedAt: '2026-12-03T10:00:00.000Z',
      info: { ...BASE_INFO, hasToken: true },
    };
    const issueWebhookToken = vi.fn().mockResolvedValue(issued);
    const getWebhookTriggerInfo = vi.fn().mockResolvedValue(BASE_INFO);

    await TestBed.configureTestingModule({
      imports: [WebhookInspectorComponent],
      providers: [
        ...provideWebTest(),
        {
          provide: ApiService,
          useValue: { getWebhookTriggerInfo, issueWebhookToken },
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(WebhookInspectorComponent);
    fixture.componentRef.setInput('workflowId', WF_ID);
    fixture.componentRef.setInput('nodeId', NODE_ID);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(getWebhookTriggerInfo).toHaveBeenCalledWith(WF_ID, NODE_ID);
    expect(root.querySelector('[data-testid="webhook-url"]')?.textContent?.trim()).toBe(
      BASE_INFO.url,
    );
    expect(root.querySelector('[data-testid="webhook-curl"]')?.textContent).toContain(
      '$ELSYNC_WEBHOOK_TOKEN',
    );

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    (root.querySelector('[data-testid="webhook-copy-curl"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(BASE_INFO.url));

    (root.querySelector('[data-testid="webhook-issue-token"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(issueWebhookToken).toHaveBeenCalledWith(WF_ID, NODE_ID);
    expect(root.querySelector('[data-testid="webhook-issued-token"]')?.textContent?.trim()).toBe(
      issued.token,
    );
    expect(root.querySelector('[data-testid="webhook-curl"]')?.textContent).toContain(issued.token);
  });

  it('staticInfo отрисовывается без API-вызовов', async () => {
    const getWebhookTriggerInfo = vi.fn();
    await TestBed.configureTestingModule({
      imports: [WebhookInspectorComponent],
      providers: [
        ...provideWebTest(),
        { provide: ApiService, useValue: { getWebhookTriggerInfo } },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(WebhookInspectorComponent);
    fixture.componentRef.setInput('staticInfo', BASE_INFO);
    await fixture.whenStable();

    expect(getWebhookTriggerInfo).not.toHaveBeenCalled();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('[data-testid="webhook-url"]')?.textContent?.trim()).toBe(
      BASE_INFO.url,
    );
  });
});
