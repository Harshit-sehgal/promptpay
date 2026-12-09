import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalDocument, LegalTable } from '@/components/legal-document';

export const metadata: Metadata = {
  title: 'Data Retention Schedule - Ateva',
  description: 'How long Ateva retains each category of personal data, and why.',
};

const RETENTION_ROWS: string[][] = [
  [
    'Account and profile',
    'Duration of account; purged on account erasure',
    'Soft-deleted, then purged per the erasure job',
  ],
  [
    'Authentication sessions',
    'Access token 15 minutes; refresh token 30 days',
    'Refresh tokens are revocable server-side',
  ],
  [
    'Consent records',
    'Indefinite (audit)',
    'Append-only; reflects each version you accepted or declined',
  ],
  [
    'Ad and wait-state events',
    'Rolling retention by the scheduled retention job',
    'Aggregated, de-identified analytics may be kept longer',
  ],
  [
    'Ledger and payout records',
    'Retained for financial and regulatory compliance',
    'Immutable financial ledger',
  ],
  [
    'Feedback and false-positive flags',
    'Retained to improve detection quality',
    'Associated with the originating wait event',
  ],
];

export default function DataRetentionPage() {
  return (
    <LegalDocument title="Data retention schedule" lastUpdated="2026-07-19">
      <p>
        Ateva retains personal data only as long as necessary for the purposes described in the
        privacy policy and applicable law.
      </p>

      <LegalTable
        head={['Data', 'Retention', 'Notes']}
        rows={RETENTION_ROWS}
        label="Data retention schedule"
      />

      <p>
        For data-subject requests (access, deletion, portability), submit a request through the
        in-app <Link href="/feedback">feedback form</Link>. See the{' '}
        <Link href="/legal/gdpr-dpa">GDPR data processing agreement</Link> for EU processing terms.
      </p>
    </LegalDocument>
  );
}
