// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { TrayDemo } from './tray-demo';

const tasks = () => screen.getAllByRole('listitem').map((li) => li.textContent);

describe('TrayDemo', () => {
  afterEach(() => cleanup());

  it('adds a task on Return and labels the sponsor card', () => {
    render(<TrayDemo />);
    fireEvent.change(screen.getByRole('textbox', { name: 'New task' }), {
      target: { value: 'Write the release notes' },
    });
    fireEvent.submit(screen.getByRole('textbox', { name: 'New task' }).closest('form')!);

    expect(tasks().some((t) => t?.includes('Write the release notes'))).toBe(true);
    expect(screen.getByRole('complementary', { name: 'Sponsored' }).textContent).toContain(
      'Sponsored',
    );
  });

  it('deletes without asking and restores with Undo or Ctrl+Z', () => {
    render(<TrayDemo />);
    const first = tasks()[0]!;

    fireEvent.click(screen.getByRole('button', { name: /^Delete / }));
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(tasks()).toEqual([first]);

    fireEvent.click(screen.getByRole('button', { name: /^Delete / }));
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(tasks()).toEqual([first]);
  });

  it('starts and pauses the focus timer', () => {
    vi.useFakeTimers();
    try {
      render(<TrayDemo />);
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
      act(() => vi.advanceTimersByTime(2000));
      fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
      expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
      expect(document.querySelector('.tray-hero')?.textContent).toBe('24:58');
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts at the full length, not a second over, between ticks', () => {
    vi.useFakeTimers();
    try {
      render(<TrayDemo />);
      act(() => vi.advanceTimersByTime(600)); // mid-second: the clock tick is 0.6 s old
      fireEvent.click(screen.getByRole('button', { name: '50' }));
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      expect(document.querySelector('.tray-hero')?.textContent).toBe('50:00');
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces presence changes, never the per-second countdown', () => {
    render(<TrayDemo />);
    const live = screen.getAllByRole('status').map((el) => el.textContent ?? '');
    expect(live.some((t) => /here|away/i.test(t))).toBe(true);
    expect(live.some((t) => /\d+\s*s\b/.test(t))).toBe(false);
  });
});
