// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '@/lib/api/services';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import AdminAuditPage from './page';

vi.mock('@/lib/api/services', () => ({
  adminApi: { getAuditLog: vi.fn() },
}));

describe('AdminAuditPage', () => {
  afterEach(cleanup);

  it('can filter to actions taken by a super admin', async () => {
    vi.mocked(adminApi.getAuditLog).mockResolvedValue({ data: { items: [], total: 0 } } as never);
    render(<AdminAuditPage />);
    fireEvent.change(screen.getByLabelText('Actor role'), { target: { value: 'super_admin' } });
    await waitFor(() =>
      expect(adminApi.getAuditLog).toHaveBeenLastCalledWith(
        expect.objectContaining({ actorRole: 'super_admin' }),
      ),
    );
  });
});
