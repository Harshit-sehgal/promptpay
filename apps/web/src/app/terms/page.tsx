import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalDocument, LegalHeading } from '@/components/legal-document';

export const metadata: Metadata = {
  title: 'Terms of Service - Ateva',
  description:
    'Ateva terms of service: developer and advertiser obligations, fraud policy, and payout terms.',
};

export default function TermsPage() {
  return (
    <LegalDocument
      title="Terms of service"
      lastUpdated="July 2026"
      notice="Advertiser billing and participant rewards are off during the private beta. The compensation and payout sections below describe the planned launch policy, not an active entitlement."
    >
      <LegalHeading>
        <span className="mr-1.5 tabular-nums">1.</span>Acceptance
      </LegalHeading>
      <p>By using Ateva, you agree to these terms. If you do not agree, do not use the service.</p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">2.</span>Service description
      </LegalHeading>
      <p>
        Ateva is in private beta. It verifies when an AI coding tool is waiting. Rewards and
        advertiser billing are disabled during the beta. If rewards are approved and enabled,
        developers may receive compensation for verified eligible activity under a separately
        published schedule, and advertisers may reach a high-intent developer audience.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">3.</span>Developer obligations
      </LegalHeading>
      <ul className="list-disc pl-6 space-y-1">
        <li>Do not artificially inflate impressions or clicks.</li>
        <li>Do not use automated tools, bots, or scripts to simulate ad interactions.</li>
        <li>Do not click on your own advertiser campaigns.</li>
        <li>Report suspicious activity through the extension.</li>
      </ul>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">4.</span>Advertiser obligations
      </LegalHeading>
      <ul className="list-disc pl-6 space-y-1">
        <li>Ads must not contain malware, phishing, or deceptive content.</li>
        <li>Destination URLs must match the displayed domain.</li>
        <li>Budget commitments are binding once a campaign is activated.</li>
      </ul>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">5.</span>Fraud policy
      </LegalHeading>
      <p>
        Fraudulent activity will result in earnings reversal, account restriction, and potential
        legal action. We use automated detection and manual review to protect platform integrity.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">6.</span>Participant compensation
      </LegalHeading>
      <p>
        Participant rewards are disabled during the private beta. If rewards launch, the rate is 60%
        of the qualifying bid for a verified impression, with the remaining 40% retained by Ateva.
        That amount is calculated and owed by Ateva; it is not a claim on any individual advertiser
        payment. An advertiser transaction settles in full to Ateva, and participant compensation is
        a separate Ateva obligation discharged through a different provider. See the{' '}
        <Link href="/payout-policy" className="text-brand-700 font-medium hover:underline">
          Payout policy
        </Link>{' '}
        for the full schedule.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">7.</span>Payout terms
      </LegalHeading>
      <p>
        No payouts are processed during the private beta. Under the planned launch policy, confirmed
        eligible rewards must reach the published minimum threshold, new accounts are subject to a
        30-day hold period, and processing times vary by the approved payout provider. Dodo Payments
        processes advertiser transactions only and is not used to distribute participant rewards.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">8.</span>Disclaimer
      </LegalHeading>
      <p>
        Ateva is provided “as is” without warranty. We are not liable for any losses from service
        interruptions, fraud, or payment processing delays.
      </p>
    </LegalDocument>
  );
}
