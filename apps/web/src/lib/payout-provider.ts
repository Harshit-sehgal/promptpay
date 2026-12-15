const PROVIDER_LABELS: Record<string, string> = {
  paypal_email: 'PayPal',
  paypal_payouts: 'PayPal Payouts',
  stripe_connect: 'Stripe Connect',
  dodo_payments: 'Dodo Payments',
  wise: 'Wise',
  payoneer: 'Payoneer',
  razorpay: 'Razorpay',
  manual: 'Manual',
};

/** Formats a backend payout provider enum value for display in web views. */
export function formatPayoutProvider(provider: string | null | undefined): string {
  const key = (provider ?? '').trim().toLowerCase();
  if (!key) return 'Unknown';
  const known = PROVIDER_LABELS[key];
  if (known) return known;
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
