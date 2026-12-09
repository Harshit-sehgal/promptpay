import type { Metadata } from 'next';
import { LegalDocument, LegalHeading } from '@/components/legal-document';

export const metadata: Metadata = {
  title: 'Advertiser Policy - Ateva',
  description:
    'Ateva advertiser policy: eligibility, sponsored-content guidelines, campaign billing, verified delivery, and fraud prevention.',
};

export default function AdvertiserPolicyPage() {
  return (
    <LegalDocument
      title="Advertiser policy"
      notice="Campaign tooling can be reviewed during the private beta. Live advertiser billing and reward payouts stay off until they are approved for production."
    >
      <LegalHeading>
        <span className="mr-1.5 tabular-nums">1.</span>Eligibility
      </LegalHeading>
      <p>
        Advertisers must provide accurate information and comply with applicable laws and Ateva
        content rules. Ateva may reject or remove campaigns that fail review.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">2.</span>Sponsored content
      </LegalHeading>
      <p>
        Sponsored units must be truthful, non-deceptive, relevant to approved developer-tool
        environments, and visibly labelled as sponsored content. Creatives are reviewed before
        activation.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">3.</span>Campaign billing
      </LegalHeading>
      <p>
        When live billing is approved, an advertiser purchases campaign delivery from Ateva. Dodo
        Payments processes the advertiser transaction and the payment is settled to Ateva. Dodo
        Payments does not split that transaction with participants and does not maintain participant
        reward balances.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">4.</span>Participant compensation
      </LegalHeading>
      <p>
        Any future participant compensation is calculated independently by Ateva after eligible
        activity is verified. It is paid from Ateva through a separate payout provider. The
        participant reward schedule is not an ownership percentage of an individual advertiser
        payment.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">5.</span>Verified delivery and fraud
      </LegalHeading>
      <p>
        Advertiser reporting uses eligible rendered impressions and clicks that pass the applicable
        session, visibility, duplicate, budget, and fraud controls. Invalid or duplicate activity is
        excluded from qualified delivery.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">6.</span>Account suspension
      </LegalHeading>
      <p>
        Ateva may suspend advertiser accounts or campaigns for policy violations, fraudulent
        activity, deceptive creatives, or attempts to bypass platform controls.
      </p>
    </LegalDocument>
  );
}
