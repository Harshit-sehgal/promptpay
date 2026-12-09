import type { Metadata } from 'next';
import { LegalDocument, LegalHeading } from '@/components/legal-document';

import { CURRENCY_POLICY, formatMinorUnits, payoutMinimumMinor } from '@ateva/shared';

export const metadata: Metadata = {
  title: 'Payout Policy - Ateva',
  description:
    'How Ateva plans to pay participants if rewards launch. Rewards are off during the private beta.',
};

export default function PayoutPolicyPage() {
  const minPayout = formatMinorUnits(payoutMinimumMinor('USD'), 'USD');
  const supportedCurrencies = Object.keys(CURRENCY_POLICY);

  return (
    <LegalDocument
      title="Payout policy"
      notice="This is the planned launch policy, not active in the beta. Participant rewards and payouts are off during the private beta. No participant balance represents customer funds held by Dodo Payments or by an advertiser."
    >
      <LegalHeading>
        <span className="mr-1.5 tabular-nums">1.</span>Independent compensation
      </LegalHeading>
      <p>
        If rewards launch, Ateva will define a participant compensation schedule for verified
        eligible activity. The reward rate is independent from the price an advertiser pays for a
        campaign and is accounted for as an Ateva operating cost, not as a claim on a specific
        advertiser payment.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">2.</span>Fiat-only payout rail
      </LegalHeading>
      <p>
        The initial rewards launch, if approved, will use fiat payouts only through a separately
        approved payout provider. Dodo Payments is the advertiser money-in rail and is not used to
        distribute participant rewards or split customer transactions.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">3.</span>Release and fraud review
      </LegalHeading>
      <p>
        Eligible rewards can move through estimated, confirmed, held, and paid states. The current
        planned hold periods are 30 days for new accounts, 14 days for normal trust, and 7 days for
        high trust. Fraud flags or reconciliation exceptions can extend a hold or reverse an
        ineligible reward before payout.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">4.</span>Minimum payout
      </LegalHeading>
      <p>
        The planned minimum payout threshold is {minPayout} (or the configured currency equivalent)
        in confirmed eligible rewards. The current currency policy includes{' '}
        {supportedCurrencies.join(', ')}. Launch availability can be narrower based on the approved
        payout provider and country policy.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">5.</span>Separation of funds
      </LegalHeading>
      <p>
        Advertiser payment flow and participant payout flow are separate transactions: advertisers
        pay Ateva and, separately, Ateva pays eligible participants through a separate payout
        provider. Ateva does not instruct Dodo Payments to forward a portion of an advertiser
        transaction to a participant.
      </p>
    </LegalDocument>
  );
}
