import { ChevronDown } from 'lucide-react';
import { SiteHeader } from '@/components/site-header';

const FAQS = [
  {
    question: 'What can I do in the Ateva beta?',
    answer:
      'Join the waitlist. When we invite you, install the VS Code extension or the CLI and sign in to help test wait-state detection. Rewards are off during the beta, and the client tells you so.',
  },
  {
    question: 'What payout methods are supported?',
    answer:
      'None yet. Rewards and payouts are off during the private beta. The plan for launch is manual payouts and PayPal by email; other payout providers stay off until they have been reviewed.',
  },
  {
    question: 'How is participant compensation determined?',
    answer:
      'Rewards are off during the private beta. If they launch, you get 60% of the qualifying bid for each verified impression and Ateva keeps 40%. Ateva pays it, not any single advertiser.',
  },
  {
    question: 'Will Ateva collect my code or private information?',
    answer:
      'No. Ateva never reads, sends or stores your code, prompts, completions or file names. Beta telemetry is limited to what is needed to test wait-state detection.',
  },
  {
    question: 'Can I choose what ads are shown to me?',
    answer:
      'Not yet, because sponsored cards are off during the beta. When they are on, you will be able to set how often they appear, cap them per hour and per day, set quiet hours and block advertiser categories in your settings.',
  },
];

export default function FAQPage() {
  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div className="mb-12 max-w-2xl">
          <h1 className="font-serif text-4xl md:text-[44px] font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 mb-4">
            Frequently asked questions
          </h1>
          <p className="text-surface-600 text-base leading-7">
            Answers about the private beta and the planned rewards.
          </p>
        </div>

        <div className="faq-list">
          {FAQS.map((item) => (
            <details key={item.question} className="faq-item">
              <summary>
                <span>{item.question}</span>
                <ChevronDown aria-hidden="true" className="faq-item__chevron" size={18} />
              </summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </div>
      </main>
    </div>
  );
}
