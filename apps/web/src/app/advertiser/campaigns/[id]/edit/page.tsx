'use client';

import { useParams, useRouter } from 'next/navigation';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { LoadingSpinner } from '@/components';
import { ActionLink, Notice, PageHeader, Panel, PanelHeader } from '@/components/dash';
import { getErrorMessage } from '@/lib/api/errors';
import { advertiserApi, campaignApi } from '@/lib/api/services';

import { campaignMinimumBudgetMinor, minorToMajorInputValue } from '@ateva/shared';

import { campaignCategoryLabel } from '../../campaign-categories';
import { campaignMoneyInputPolicy, parseCampaignAmountMinor } from '../../campaign-money';
import {
  FREQUENCY_CAPS,
  frequencyCapValueToInput,
  parseFrequencyCapInput,
} from '../../frequency-caps';

interface LoadedCampaign {
  id: string;
  name: string;
  status: string;
  bidType: string;
  bidAmountMinor: bigint;
  budgetTotalMinor: bigint;
  currency: string;
  category?: string;
  rejectionReason?: string | null;
  frequencyCapPerHour?: number;
  frequencyCapPerDay?: number;
}

export default function EditCampaignPage() {
  const params = useParams<{ id: string }>();
  const campaignId = params.id;
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) clearTimeout(redirectTimerRef.current);
    };
  }, []);

  // Campaign basics (editable subset supported by UpdateCampaignDto)
  const [name, setName] = useState('');
  const [bidType, setBidType] = useState<string>('cpm');
  const [bidAmount, setBidAmount] = useState('2.00');
  const [budgetTotal, setBudgetTotal] = useState('100.00');
  const [currency, setCurrency] = useState('USD');
  const [fundedCurrencies, setFundedCurrencies] = useState<string[]>(['USD']);
  const [category, setCategory] = useState<string>('developer_tools');
  const [status, setStatus] = useState<string>('draft');
  const [campaignRejectionReason, setCampaignRejectionReason] = useState<string | null>(null);
  const [freqCapPerHour, setFreqCapPerHour] = useState('');
  const [freqCapPerDay, setFreqCapPerDay] = useState('');

  // Creative (first creative prefilled when present)
  const [creativeId, setCreativeId] = useState<string | null>(null);
  const [headline, setHeadline] = useState('');
  const [message, setMessage] = useState('');
  const [ctaText, setCtaText] = useState('Learn more');
  const [ctaUrl, setCtaUrl] = useState('');
  const [creativeRejectionReason, setCreativeRejectionReason] = useState<string | null>(null);

  // Targeting (optional; only sent when the advertiser changes it)
  const [targetCountries, setTargetCountries] = useState('');
  const moneyPolicy = campaignMoneyInputPolicy(currency);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        let found: LoadedCampaign;
        try {
          const res = await advertiserApi.getCampaign(campaignId);
          found = res.data as LoadedCampaign;
        } catch (err: unknown) {
          const status = (err as { response?: { status?: number } })?.response?.status;
          if (status === 404) {
            setNotFound(true);
          } else {
            setError(getErrorMessage(err, 'Failed to load campaign'));
          }
          return;
        }
        setStatus(found.status);
        setCampaignRejectionReason(found.rejectionReason ?? null);
        setName(found.name);
        setBidType(found.bidType);
        setBidAmount(minorToMajorInputValue(found.bidAmountMinor, found.currency));
        setBudgetTotal(minorToMajorInputValue(found.budgetTotalMinor, found.currency));
        setCurrency(found.currency);
        if (found.category) setCategory(found.category);

        // A-081: derive selectable currencies — funded deposit balances plus
        // the current currency and USD — so a non-USD deposit is spendable.
        try {
          const billingRes = await advertiserApi.getBilling();
          const balances = (billingRes.data?.balances ?? []) as Array<{
            currency: string;
            balanceMinor: bigint;
          }>;
          const funded = balances
            .filter((b) => (b.balanceMinor ?? 0) > 0)
            .map((b) => b.currency.toUpperCase());
          setFundedCurrencies(
            Array.from(new Set(['USD', found.currency.toUpperCase(), ...funded].filter(Boolean))),
          );
        } catch {
          setFundedCurrencies(Array.from(new Set(['USD', found.currency.toUpperCase()])));
        }
        setFreqCapPerHour(frequencyCapValueToInput(found.frequencyCapPerHour));
        setFreqCapPerDay(frequencyCapValueToInput(found.frequencyCapPerDay));

        try {
          const creativesRes = await campaignApi.getCreatives(campaignId);
          const creatives = (creativesRes.data ?? []) as Array<{
            id: string;
            title: string;
            sponsoredMessage: string;
            destinationUrl: string;
            ctaText?: string | null;
            rejectionReason?: string | null;
          }>;
          const creative = creatives[0];
          if (creative) {
            setCreativeId(creative.id);
            setHeadline(creative.title);
            setMessage(creative.sponsoredMessage);
            setCtaUrl(creative.destinationUrl);
            setCtaText(creative.ctaText || 'Learn more');
            setCreativeRejectionReason(creative.rejectionReason ?? null);
          }
        } catch {
          // Creative is optional to prefill; the user can still submit one.
        }
      } catch (err: unknown) {
        setError(getErrorMessage(err, 'Failed to load campaign'));
      } finally {
        setLoading(false);
      }
    };
    void load();
  }, [campaignId]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    const bidAmountMinor = parseCampaignAmountMinor(bidAmount, currency);
    const budgetTotalMinor = parseCampaignAmountMinor(budgetTotal, currency);

    if (bidAmountMinor === null || bidAmountMinor <= 0n) {
      setError('Enter a valid bid amount');
      setSubmitting(false);
      return;
    }
    if (budgetTotalMinor === null || budgetTotalMinor < campaignMinimumBudgetMinor(currency)) {
      setError(`Minimum budget is ${moneyPolicy.minimumBudgetLabel}`);
      setSubmitting(false);
      return;
    }
    const hourCap = parseFrequencyCapInput(freqCapPerHour, FREQUENCY_CAPS.perHour);
    if (hourCap.error) {
      setError(hourCap.error);
      setSubmitting(false);
      return;
    }
    const dayCap = parseFrequencyCapInput(freqCapPerDay, FREQUENCY_CAPS.perDay);
    if (dayCap.error) {
      setError(dayCap.error);
      setSubmitting(false);
      return;
    }

    try {
      // A-021: a rejected campaign must be reset to draft before it can be
      // edited and resubmitted.
      if (status === 'rejected') {
        await advertiserApi.resetCampaign(campaignId);
        setStatus('draft');
      }

      const updatePayload: Record<string, unknown> = {
        name,
        bidAmountMinor,
        budgetTotalMinor,
      };
      if (status === 'draft') updatePayload.currency = currency;
      if (hourCap.value !== undefined) updatePayload.frequencyCapPerHour = hourCap.value;
      if (dayCap.value !== undefined) updatePayload.frequencyCapPerDay = dayCap.value;
      await advertiserApi.updateCampaign(campaignId, updatePayload);

      const finalCtaUrl = ctaUrl;
      let displayDomain = 'example.com';
      try {
        const urlObj = new URL(finalCtaUrl);
        displayDomain = urlObj.hostname;
      } catch {
        // fallback
      }

      if (creativeId) {
        await campaignApi.updateCreative(creativeId, {
          title: headline,
          sponsoredMessage: message,
          destinationUrl: finalCtaUrl,
          displayDomain,
          ctaText: ctaText?.trim() || undefined,
        });
      } else {
        const created = await campaignApi.createCreative(campaignId, {
          title: headline,
          sponsoredMessage: message,
          destinationUrl: finalCtaUrl,
          displayDomain,
          ctaText: ctaText?.trim() || undefined,
        });
        setCreativeId(created.data.id);
      }

      if (targetCountries.trim()) {
        const countries = targetCountries
          .split(',')
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean);
        if (countries.length > 0) {
          const payload = countries.map((code) => ({ countryCode: code, include: true }));
          await campaignApi.setCountryTargeting(campaignId, payload);
        }
      }

      await advertiserApi.submitCampaign(campaignId);

      setSuccess(true);
      redirectTimerRef.current = setTimeout(() => router.push('/advertiser/campaigns'), 1500);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to update campaign'));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <LoadingSpinner />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="dash-bar flex min-h-[50vh] flex-col items-center justify-center gap-4">
        <p className="text-[var(--copy)]">Campaign not found.</p>
        <ActionLink href="/advertiser/campaigns" variant="text">
          Back to campaigns
        </ActionLink>
      </div>
    );
  }

  return (
    <>
      <div>
        <ActionLink href="/advertiser/campaigns" variant="text">
          Back to campaigns
        </ActionLink>
      </div>
      <PageHeader
        title="Edit campaign"
        lede={
          status === 'rejected'
            ? 'This campaign was rejected. Updating it will reset to draft and resubmit for review.'
            : 'Update your campaign details and resubmit for review.'
        }
      />

      {error && (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      )}
      {success && <Notice tone="ok">Campaign updated and submitted for review!</Notice>}
      {status === 'rejected' && (campaignRejectionReason || creativeRejectionReason) && (
        <Notice tone="warn" title="Rejection reason">
          {campaignRejectionReason && <p>Campaign: {campaignRejectionReason}</p>}
          {creativeRejectionReason && <p>Creative: {creativeRejectionReason}</p>}
        </Notice>
      )}

      <form onSubmit={handleSubmit} className="grid max-w-3xl gap-5">
        {/* Campaign details */}
        <Panel>
          <PanelHeader title="Campaign details" />
          <div className="space-y-4">
            <div>
              <label htmlFor="edit-campaign-name" className="mb-1.5 block">
                Campaign name
              </label>
              <input
                id="edit-campaign-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                placeholder="Campaign name"
                autoComplete="off"
                className="w-full"
              />
            </div>
            {status === 'draft' && (
              <div>
                <label htmlFor="edit-campaign-currency" className="mb-1.5 block">
                  Campaign currency
                </label>
                <select
                  id="edit-campaign-currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  className="w-full"
                >
                  {fundedCurrencies.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  Spend comes from the deposit balance in this currency.
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="edit-campaign-bid-type" className="mb-1.5 block">
                  Bid type
                </label>
                <input
                  id="edit-campaign-bid-type"
                  value={bidType.toUpperCase()}
                  disabled
                  className="w-full"
                />
              </div>
              <div>
                <label htmlFor="edit-campaign-bid-amount" className="mb-1.5 block">
                  Bid amount ({currency})
                </label>
                <input
                  id="edit-campaign-bid-amount"
                  type="number"
                  step={moneyPolicy.minorUnitStep}
                  min={moneyPolicy.minimumBid}
                  value={bidAmount}
                  onChange={(e) => setBidAmount(e.target.value)}
                  required
                  inputMode="decimal"
                  className="w-full"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="edit-campaign-budget-total" className="mb-1.5 block">
                  Total budget ({currency})
                </label>
                <input
                  id="edit-campaign-budget-total"
                  type="number"
                  step={moneyPolicy.minorUnitStep}
                  min={moneyPolicy.minimumBudget}
                  value={budgetTotal}
                  onChange={(e) => setBudgetTotal(e.target.value)}
                  required
                  inputMode="decimal"
                  className="w-full"
                />
                <p className="mt-1 text-xs text-[var(--muted)]">
                  Minimum {moneyPolicy.minimumBudgetLabel}
                </p>
              </div>
              <div>
                <label htmlFor="edit-campaign-category" className="mb-1.5 block">
                  Category
                </label>
                <input
                  id="edit-campaign-category"
                  value={campaignCategoryLabel(category)}
                  disabled
                  className="w-full"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="edit-campaign-freq-hour" className="mb-1.5 block">
                  Frequency cap / hour
                </label>
                <input
                  id="edit-campaign-freq-hour"
                  type="number"
                  min={FREQUENCY_CAPS.perHour.min}
                  max={FREQUENCY_CAPS.perHour.max}
                  step="1"
                  value={freqCapPerHour}
                  onChange={(e) => setFreqCapPerHour(e.target.value)}
                  placeholder="Leave unchanged"
                  inputMode="numeric"
                  className="w-full"
                />
                <p className="mt-1 text-xs text-[var(--muted)]">
                  1-30. Blank leaves the current cap unchanged.
                </p>
              </div>
              <div>
                <label htmlFor="edit-campaign-freq-day" className="mb-1.5 block">
                  Frequency cap / day
                </label>
                <input
                  id="edit-campaign-freq-day"
                  type="number"
                  min={FREQUENCY_CAPS.perDay.min}
                  max={FREQUENCY_CAPS.perDay.max}
                  step="1"
                  value={freqCapPerDay}
                  onChange={(e) => setFreqCapPerDay(e.target.value)}
                  placeholder="Leave unchanged"
                  inputMode="numeric"
                  className="w-full"
                />
                <p className="mt-1 text-xs text-[var(--muted)]">
                  1-100. Blank leaves the current cap unchanged.
                </p>
              </div>
            </div>
          </div>
        </Panel>

        {/* Ad creative */}
        <Panel>
          <PanelHeader title="Ad creative" />
          <div className="space-y-4">
            <div>
              <label htmlFor="edit-campaign-headline" className="mb-1.5 block">
                Headline
              </label>
              <input
                id="edit-campaign-headline"
                type="text"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                required
                maxLength={50}
                placeholder="What you are offering, in a few words"
                className="w-full"
              />
              <p className="mt-1 text-xs text-[var(--muted)]">{headline.length}/50 characters</p>
            </div>

            <div>
              <label htmlFor="edit-campaign-message" className="mb-1.5 block">
                Message
              </label>
              <textarea
                id="edit-campaign-message"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                required
                maxLength={80}
                rows={2}
                placeholder="One sentence shown on the card"
                className="w-full"
              />
              <p className="mt-1 text-xs text-[var(--muted)]">{message.length}/80 characters</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="edit-campaign-cta-text" className="mb-1.5 block">
                  CTA text
                </label>
                <input
                  id="edit-campaign-cta-text"
                  type="text"
                  value={ctaText}
                  onChange={(e) => setCtaText(e.target.value)}
                  required
                  maxLength={25}
                  placeholder="Learn more"
                  className="w-full"
                />
              </div>
              <div>
                <label htmlFor="edit-campaign-cta-url" className="mb-1.5 block">
                  CTA URL
                </label>
                <input
                  id="edit-campaign-cta-url"
                  type="url"
                  value={ctaUrl}
                  onChange={(e) => setCtaUrl(e.target.value)}
                  required
                  placeholder="https://your-product.com"
                  className="w-full"
                />
              </div>
            </div>

            <div className="rounded-xl border border-[var(--hair)] bg-[var(--page)] p-4">
              <p className="dash-eyebrow mb-2">Preview</p>
              <div className="flex items-center justify-between">
                {headline || message ? (
                  <>
                    <div>
                      <p className="text-sm font-medium text-[var(--ink)]">
                        {headline || 'Headline'}
                      </p>
                      <p className="text-sm text-[var(--copy)]">{message || 'Ad message text'}</p>
                    </div>
                    <span className="text-xs font-medium text-[var(--focal)]">
                      {ctaText || 'Learn more'}
                    </span>
                  </>
                ) : (
                  <p className="text-sm text-[var(--muted)]">Your ad appears here as you type.</p>
                )}
              </div>
            </div>
          </div>
        </Panel>

        {/* Targeting */}
        <Panel>
          <PanelHeader title="Targeting" />
          <div>
            <label htmlFor="edit-target-countries" className="mb-1.5 block">
              Countries
            </label>
            <input
              id="edit-target-countries"
              aria-describedby="edit-target-countries-hint"
              type="text"
              value={targetCountries}
              onChange={(e) => setTargetCountries(e.target.value)}
              placeholder="US, GB, DE"
              className="w-full"
            />
            <p id="edit-target-countries-hint" className="mt-1 text-xs text-[var(--muted)]">
              Two-letter country codes, separated by commas. Leave empty to keep the current
              countries.
            </p>
          </div>
        </Panel>

        <div className="flex items-center gap-4">
          <button
            type="submit"
            disabled={submitting || success}
            className="dash-btn dash-btn--primary dash-btn--lg"
          >
            {submitting ? 'Saving…' : status === 'rejected' ? 'Update & resubmit' : 'Save & submit'}
          </button>
          {submitting && <LoadingSpinner size="sm" />}
        </div>
      </form>
    </>
  );
}
