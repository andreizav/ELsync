import { TestBed } from '@angular/core/testing';
import { NODE_CARDS, type NodeCardFixture } from '../../testing/node-v3-fixtures';
import { provideWebTest } from '../../testing/test-providers';
import { NodeCardComponent } from './node-card.component';

function card(key: string): NodeCardFixture {
  const found = NODE_CARDS.find((c) => c.item.manifest.key === key);
  if (!found) throw new Error(`нет фикстуры ${key}`);
  return found;
}

describe('NodeCardComponent (V3-04)', () => {
  async function render(fixtureCard: NodeCardFixture) {
    await TestBed.configureTestingModule({
      imports: [NodeCardComponent],
      providers: provideWebTest(),
    }).compileComponents();
    const fixture = TestBed.createComponent(NodeCardComponent);
    fixture.componentRef.setInput('item', fixtureCard.item);
    fixture.componentRef.setInput('activation', fixtureCard.activation ?? null);
    fixture.componentRef.setInput('receipt', fixtureCard.receipt ?? null);
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  const ports = (root: HTMLElement, dir: 'in' | 'out') =>
    [...root.querySelectorAll(`[data-testid="node-port-${dir}"]`)].map((el) =>
      el.getAttribute('data-port'),
    );
  const badges = (root: HTMLElement) =>
    [...root.querySelectorAll('[data-badge]')].map((el) => el.getAttribute('data-badge'));

  it('TRIGGER: без входов, с активацией', async () => {
    const root = await render(card('gdrive.folder.trigger'));
    expect(root.querySelector('[data-kind="TRIGGER"]')).not.toBeNull();
    expect(ports(root, 'in')).toEqual([]);
    expect(ports(root, 'out')).toEqual(['main']);
    expect(root.querySelector('[data-testid="node-activation"]')?.textContent).toContain(
      'poll · 120 s',
    );
  });

  it('ACTION с публикацией: бейджи MCP / API / marketplace и имя инструмента', async () => {
    const root = await render(card('image.grayscale.action'));
    expect(badges(root)).toEqual(['mcp', 'api', 'marketplace', 'exec']);
    expect(root.textContent).toContain('node__image_grayscale_action');
  });

  it('ACTION без публикации: закрыт по умолчанию', async () => {
    const root = await render(card('llm.transform.action'));
    expect(badges(root)).toEqual(['private', 'exec']);
    expect(root.textContent).toContain('async_job');
  });

  it('flow.if.action — выходы true/false; flow.merge.action — два входа', async () => {
    expect(ports(await render(card('flow.if.action')), 'out')).toEqual(['true', 'false']);
    TestBed.resetTestingModule();
    expect(ports(await render(card('flow.merge.action')), 'in')).toEqual(['0', '1']);
  });

  it('DESTINATION: квитанция DeliveryReceipt (verified / не verified)', async () => {
    const root = await render(card('gdrive.folder.destination'));
    const receipt = root.querySelector('[data-testid="node-receipt"]');
    expect(receipt?.getAttribute('data-verified')).toBe('true');
    expect(receipt?.textContent).toContain('sha256');
    expect(ports(root, 'out')).toEqual([]);
    TestBed.resetTestingModule();
    const local = await render(card('local.folder.destination'));
    expect(local.querySelector('[data-testid="node-receipt"]')?.getAttribute('data-verified')).toBe(
      'false',
    );
  });
});
