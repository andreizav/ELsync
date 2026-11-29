/**
 * Глобальная подготовка компонентных тестов (jsdom). @foblex/flow измеряет узлы через
 * ResizeObserver, которого в jsdom нет; в тестах геометрия не проверяется — достаточно заглушки.
 */
class ResizeObserverStub implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

globalThis.ResizeObserver ??= ResizeObserverStub;
