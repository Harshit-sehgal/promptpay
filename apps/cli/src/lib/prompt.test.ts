import { afterEach, describe, expect, it, vi } from 'vitest';

const readlineMock = vi.hoisted(() => ({
  createInterface: vi.fn(),
}));

vi.mock('readline', () => ({
  default: readlineMock,
  ...readlineMock,
}));

import { prompt } from './prompt';

describe('prompt', () => {
  const originalStdinIsTTY = process.stdin.isTTY;
  const originalStdoutIsTTY = process.stdout.isTTY;

  afterEach(() => {
    vi.restoreAllMocks();
    readlineMock.createInterface.mockReset();
    Object.defineProperty(process.stdin, 'isTTY', {
      value: originalStdinIsTTY,
      configurable: true,
    });
    Object.defineProperty(process.stdout, 'isTTY', {
      value: originalStdoutIsTTY,
      configurable: true,
    });
  });

  it('enables readline terminal mode for silent TTY prompts so passwords are not echoed', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const closeMock = vi.fn();
    readlineMock.createInterface.mockImplementation(() => ({
      close: closeMock,
      on: vi.fn(),
      question: (_q: string, cb: (answer: string) => void) => cb(' secret-pass '),
    }));

    const result = await prompt('Password: ', { silent: true });

    expect(result).toBe('secret-pass');
    expect(readlineMock.createInterface).toHaveBeenCalledWith(
      expect.objectContaining({ terminal: true }),
    );
    expect(stdoutWrite).toHaveBeenCalledWith('Password: ');
    expect(stdoutWrite).toHaveBeenCalledWith('\n');
    expect(closeMock).toHaveBeenCalledOnce();
  });

  it('respects stdout TTY state for visible prompts', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    readlineMock.createInterface.mockImplementation(() => ({
      close: vi.fn(),
      on: vi.fn(),
      question: (_q: string, cb: (answer: string) => void) => cb('visible-answer'),
    }));

    const result = await prompt('Email: ');

    expect(result).toBe('visible-answer');
    expect(readlineMock.createInterface).toHaveBeenCalledWith(
      expect.objectContaining({ terminal: false }),
    );
  });
});
