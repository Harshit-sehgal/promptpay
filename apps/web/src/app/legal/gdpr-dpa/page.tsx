import type { Metadata } from 'next';
import { LegalDocument, LegalHeading, LegalTable } from '@/components/legal-document';

export const metadata: Metadata = {
  title: 'GDPR Data Processing Agreement - Ateva',
  description:
    'Ateva GDPR DPA: roles, data categories, legal bases, data-subject rights, sub-processors, and retention.',
};

const LEGAL_BASIS_ROWS: string[][] = [
  ['Provide the service, including sponsored cards and rewards', 'Art. 6(1)(b), contract'],
  ['Fraud prevention and security', 'Art. 6(1)(f), legitimate interests'],
  ['Marketing communications (opt-in)', 'Art. 6(1)(a), consent'],
  ['Legal and tax retention', 'Art. 6(1)(c), legal obligation'],
];

export default function GdprDpaPage() {
  return (
    <LegalDocument title="GDPR data processing agreement" lastUpdated="2026-07-01">
      <p>
        <strong className="text-surface-900">Controller:</strong> Ateva, Inc. (&ldquo;Ateva&rdquo;,
        &ldquo;we&rdquo;, &ldquo;us&rdquo;)
        <br />
        <strong className="text-surface-900">Effective for:</strong> all users (developers,
        advertisers, and visitors) in the European Economic Area.
      </p>
      <p>
        This DPA forms part of, and is incorporated into, the Ateva terms of service. It explains
        how Ateva processes personal data on behalf of, and in relation to, its users, in compliance
        with the EU General Data Protection Regulation (GDPR, Regulation (EU) 2016/679).
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">1.</span>Roles of the parties
      </LegalHeading>
      <ul className="list-disc space-y-1 pl-6">
        <li>
          <strong className="text-surface-900">Developer, advertiser or visitor</strong>: the{' '}
          <strong className="text-surface-900">data subject</strong> and, where applicable, a{' '}
          <strong className="text-surface-900">controller</strong> of any end-user data they submit.
        </li>
        <li>
          <strong className="text-surface-900">Ateva</strong>: acts as a{' '}
          <strong className="text-surface-900">controller</strong> for account, billing, and service
          operational data, and as a <strong className="text-surface-900">processor</strong> when
          handling data on a customer&rsquo;s behalf under a separate written agreement.
        </li>
      </ul>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">2.</span>Categories of personal data
      </LegalHeading>
      <ul className="list-disc space-y-1 pl-6">
        <li>
          Identity: email, display name, country, authentication identifiers (Google or GitHub),
          payout destination.
        </li>
        <li>
          Service telemetry: hashed device fingerprints, hashed IP, ad interaction events, consent
          records.
        </li>
        <li>
          Financial: earnings ledger entries, payout requests (no raw card data is stored by Ateva).
        </li>
      </ul>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">3.</span>Purposes and legal bases
      </LegalHeading>
      <LegalTable
        head={['Purpose', 'Legal basis (GDPR Art.)']}
        rows={LEGAL_BASIS_ROWS}
        label="Legal basis for each processing purpose"
      />

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">4.</span>Data subject rights
      </LegalHeading>
      <p>You may exercise the following rights at any time:</p>
      <ul className="list-disc space-y-1 pl-6">
        <li>
          <strong className="text-surface-900">Access and portability</strong>: export your data
          from the developer dashboard, or by request.
        </li>
        <li>
          <strong className="text-surface-900">Rectification</strong>: update profile fields in
          settings.
        </li>
        <li>
          <strong className="text-surface-900">Erasure</strong>: delete your account; Ateva
          anonymizes personal data and revokes active sessions and API keys.
        </li>
        <li>
          <strong className="text-surface-900">Objection and restriction</strong>: raise it through
          the in-app{' '}
          <a href="/feedback" className="underline">
            feedback form
          </a>
          .
        </li>
      </ul>
      <p>
        We respond to verified requests within <strong className="text-surface-900">30 days</strong>{' '}
        as required by Art. 12.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">5.</span>Sub-processors
      </LegalHeading>
      <p>Ateva uses the following categories of sub-processors:</p>
      <ul className="list-disc space-y-1 pl-6">
        <li>
          <strong className="text-surface-900">Cloud hosting and database</strong>: PostgreSQL
          hosting provider (EU region).
        </li>
        <li>
          <strong className="text-surface-900">Transactional email</strong>: Resend.
        </li>
        <li>
          <strong className="text-surface-900">Payment processor</strong>: Dodo Payments (Merchant
          of Record for advertiser deposits).
        </li>
        <li>
          <strong className="text-surface-900">Payout providers</strong>: PayPal, Wise, Payoneer,
          Razorpay, as elected by the user. Stripe is currently inactive.
        </li>
      </ul>
      <p>
        Material changes to sub-processors are announced via the changelog and, where required, by
        email.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">6.</span>International transfers
      </LegalHeading>
      <p>
        Where data is transferred outside the EEA, Ateva relies on Standard Contractual Clauses
        (SCCs) and the recipient&rsquo;s adequacy status.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">7.</span>Security
      </LegalHeading>
      <p>
        Ateva applies encryption in transit (TLS), TOTP secrets are encrypted at rest, and access is
        guarded by role-based authorization and audit logging.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">8.</span>Retention
      </LegalHeading>
      <p>
        Data is retained per category on a schedule Ateva sets (for example, webhook events for 90
        days and audit logs for 365 days). Anonymized account records are retained only as required
        for legal and audit purposes.
      </p>

      <LegalHeading>
        <span className="mr-1.5 tabular-nums">9.</span>Contact
      </LegalHeading>
      <p>
        Data protection officer and privacy requests: submit through the in-app{' '}
        <a href="/feedback" className="underline">
          feedback form
        </a>
        ; a direct mailbox on an Ateva-controlled domain will be published before general
        availability.
      </p>
    </LegalDocument>
  );
}
