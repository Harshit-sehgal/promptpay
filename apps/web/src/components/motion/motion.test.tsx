// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

import { Reveal } from './reveal';

type ObserverCallback = (entries: { isIntersecting: boolean }[]) => void;

let observers: {
  callback: ObserverCallback;
  options?: IntersectionObserverInit;
  disconnect: ReturnType<typeof vi.fn>;
}[];

function stubMotion(reduced: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduced && query === '(prefers-reduced-motion: reduce)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function report(isIntersecting: boolean) {
  act(() => observers[0].callback([{ isIntersecting }]));
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      disconnect = vi.fn();
      constructor(callback: ObserverCallback, options?: IntersectionObserverInit) {
        observers.push({ callback, options, disconnect: this.disconnect });
      }
      observe() {}
      unobserve() {}
    },
  );
  stubMotion(false);
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.revealReady;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Reveal', () => {
  it('adds is-in on first intersection, keeps it, and disconnects', () => {
    const { container } = render(<Reveal>hello</Reveal>);
    const el = container.firstElementChild as HTMLElement;

    expect(el.classList.contains('reveal')).toBe(true);
    expect(el.classList.contains('is-in')).toBe(false);
    expect(observers[0].options?.threshold).toBe(0.15);

    report(false);
    expect(el.classList.contains('is-in')).toBe(false);

    report(true);
    expect(el.classList.contains('is-in')).toBe(true);
    expect(observers[0].disconnect).toHaveBeenCalled();

    report(false);
    expect(el.classList.contains('is-in')).toBe(true);
  });

  it('marks content already on screen as in before the hide state can apply', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      bottom: 300,
    } as DOMRect);
    const { container } = render(<Reveal>hello</Reveal>);

    expect(container.firstElementChild!.classList.contains('is-in')).toBe(true);
    expect(document.documentElement.dataset.revealReady).toBe('true');
    expect(observers).toHaveLength(0);
  });

  it('keeps content below the fold hidden until it intersects', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: window.innerHeight + 50,
      bottom: window.innerHeight + 250,
    } as DOMRect);
    const { container } = render(<Reveal>hello</Reveal>);

    expect(container.firstElementChild!.classList.contains('is-in')).toBe(false);
    expect(observers).toHaveLength(1);
  });

  it('flags the document as reveal-ready once mounted, even under reduced motion', () => {
    expect(document.documentElement.dataset.revealReady).toBeUndefined();
    render(<Reveal>hello</Reveal>);
    expect(document.documentElement.dataset.revealReady).toBe('true');

    delete document.documentElement.dataset.revealReady;
    stubMotion(true);
    render(<Reveal>again</Reveal>);
    expect(document.documentElement.dataset.revealReady).toBe('true');
  });

  it('renders the requested tag, class and stagger index', () => {
    const { container } = render(
      <Reveal as="h2" delayIndex={3} className="lede">
        title
      </Reveal>,
    );
    const el = container.firstElementChild as HTMLElement;

    expect(el.tagName).toBe('H2');
    expect(el.classList.contains('lede')).toBe(true);
    expect(el.style.getPropertyValue('--i')).toBe('3');
  });

  it('shows content immediately when IntersectionObserver is unavailable', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const { container } = render(<Reveal>hello</Reveal>);

    expect((container.firstElementChild as HTMLElement).classList.contains('is-in')).toBe(true);
  });

  it('is already in, with no observer, under reduced motion', () => {
    stubMotion(true);
    const { container } = render(<Reveal>hello</Reveal>);

    expect((container.firstElementChild as HTMLElement).classList.contains('is-in')).toBe(true);
    expect(observers).toHaveLength(0);
  });
});
