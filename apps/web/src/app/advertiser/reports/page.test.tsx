// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advertiserApi } from '@/lib/api/services';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import AdvertiserReportsPage from './page';

vi.mock('@/lib/api/services', () => ({
  advertiserApi: { getReports: vi.fn(), exportReportsCsv: vi.fn() },
}));

const ROWS = [
  {
    campaignId: 'c1',
    campaignName: 'Spring launch',
    status: 'active',
    impressions: 10,
    clicks: 1,
    ctr: 0.1,
    spendMinor: 100n,
    currency: 'USD',
  },
  {
    campaignId: 'c2',
    campaignName: 'Summer push',
    status: 'active',
    impressions: 20,
    clicks: 2,
    ctr: 0.1,
    spendMinor: 200n,
    currency: 'USD',
  },
];

function report(rows: typeof ROWS) {
  return {
    data: {
      rows,
      dailyTrend: [],
      summary: {
        totalImpressions: 0,
        totalClicks: 0,
        totalSpendMinor: 0n,
        avgCtr: 0,
        totalCampaigns: rows.length,
      },
    },
  };
}

const campaignSelect = () => screen.getByRole('combobox');

describe('AdvertiserReportsPage', () => {
  beforeEach(() => {
    vi.mocked(advertiserApi.getReports).mockImplementation(async (params) => {
      const id = (params as { campaignId?: string } | undefined)?.campaignId;
      return report(id ? ROWS.filter((r) => r.campaignId === id) : ROWS) as never;
    });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps every campaign in the filter after one is picked', async () => {
    render(<AdvertiserReportsPage />);
    await screen.findByRole('option', { name: 'Summer push' });

    fireEvent.change(campaignSelect(), { target: { value: 'c1' } });
    await waitFor(() =>
      expect(advertiserApi.getReports).toHaveBeenLastCalledWith(
        expect.objectContaining({ campaignId: 'c1' }),
      ),
    );

    expect(within(campaignSelect()).getByRole('option', { name: 'Summer push' })).toBeTruthy();
  });

  it('refuses a custom range that ends before it starts', async () => {
    render(<AdvertiserReportsPage />);
    await screen.findByRole('option', { name: 'Summer push' });
    const calls = vi.mocked(advertiserApi.getReports).mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-03-10' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-03-01' } });

    expect(await screen.findByText('The end date is before the start date.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(vi.mocked(advertiserApi.getReports).mock.calls.length).toBe(calls);
  });

  it('shows an export failure instead of saving it as a CSV file', async () => {
    // The client decodes a Blob error body to JSON (see client.spec.ts).
    vi.mocked(advertiserApi.exportReportsCsv).mockRejectedValue({
      response: { status: 403, data: { message: 'Advertiser access required' } },
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<AdvertiserReportsPage />);
    await screen.findByRole('option', { name: 'Summer push' });

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect((await screen.findByRole('alert')).textContent).toContain('Advertiser access required');
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });
});
