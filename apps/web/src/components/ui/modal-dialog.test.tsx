// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import ModalDialog from './modal-dialog';

function Harness({ onCloseSpy }: { onCloseSpy: () => void }) {
  const [text, setText] = useState('');
  return (
    <ModalDialog open onClose={() => onCloseSpy()} labelledBy="modal-heading">
      <h2 id="modal-heading">Reason</h2>
      <label htmlFor="modal-reason-input">Reason input</label>
      <input id="modal-reason-input" value={text} onChange={(e) => setText(e.target.value)} />
    </ModalDialog>
  );
}

describe('ModalDialog', () => {
  afterEach(() => cleanup());

  it('preserves input focus across keystrokes when parent passes inline onClose', () => {
    const onCloseSpy = vi.fn();
    render(<Harness onCloseSpy={onCloseSpy} />);

    const input = screen.getByLabelText('Reason input') as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'a' } });
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'ab' } });
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
  });
});
