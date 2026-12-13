'use client';

import { FormEvent, useState } from 'react';
import { SiteHeader } from '@/components/site-header';
import { Button } from '@/components/ui/button';
import api from '@/lib/api/client';
import { getErrorMessage } from '@/lib/api/errors';

import { useToast } from '@ateva/ui';

export default function FeedbackPage() {
  const { error: showError } = useToast();
  const [message, setMessage] = useState('');
  const [rating, setRating] = useState<number | null>(null);
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = message.trim();
    if (trimmed.length < 3) {
      showError('Please enter at least 3 characters.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/feedback', {
        message: trimmed,
        rating: rating ?? undefined,
        category: 'other',
      });
      setSent(true);
      setMessage('');
      setRating(null);
    } catch (err: unknown) {
      // A-078: a failed submit must NOT show the "recorded" success state and
      // must NOT discard the user's draft. Keep the message + rating so the
      // user can retry; only surface a retryable error.
      setSent(false);
      showError(getErrorMessage(err, 'Your message wasn’t sent. It’s still here, so try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="public-page public-page--utility min-h-screen bg-white">
      <SiteHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-5 py-20 sm:px-6 lg:py-24"
      >
        <div className="max-w-3xl">
          <h1 className="font-serif text-4xl md:text-[44px] font-normal leading-[1.15] tracking-[-0.015em] text-surface-950 mb-4">
            Feedback
          </h1>
          <p className="text-surface-600 text-base leading-7 mb-10">
            Tell us what works, what doesn&rsquo;t, or what you&rsquo;d like to see next.
          </p>

          {sent ? (
            <p role="status" className="text-surface-900 text-base">
              Thanks. We&rsquo;ve got your message.
            </p>
          ) : (
            <form onSubmit={submit} className="space-y-5">
              <fieldset>
                <legend className="text-surface-700 text-sm font-medium mb-1.5">
                  Rating (optional)
                </legend>
                <p className="mb-2 text-sm text-surface-500">1 is poor, 5 is great.</p>
                <div className="flex gap-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setRating((prev) => (prev === n ? null : n))}
                      aria-label={`Rate ${n} out of 5`}
                      aria-pressed={rating === n}
                      className={`w-11 h-11 rounded-xl text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:outline-none ${
                        rating === n
                          ? 'bg-brand-500 text-white'
                          : 'bg-surface-100 text-surface-600 hover:bg-surface-200'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </fieldset>
              <div>
                <label
                  htmlFor="feedback-message"
                  className="text-surface-700 text-sm font-medium mb-1.5 block"
                >
                  Your message
                </label>
                <textarea
                  id="feedback-message"
                  aria-describedby="feedback-message-hint"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  required
                  minLength={3}
                  maxLength={2000}
                  rows={5}
                  placeholder="What happened, or what would help?"
                  className="w-full rounded-lg border border-surface-300 bg-white px-4 py-3 text-sm text-surface-900 transition-all placeholder:text-surface-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 resize-none"
                />
                <p id="feedback-message-hint" className="mt-1.5 text-xs text-surface-500">
                  {message.length} / 2000 characters
                </p>
              </div>
              <Button
                type="submit"
                variant="brand"
                size="lg"
                disabled={submitting}
                isLoading={submitting}
                className="w-full rounded-xl text-sm md:w-auto md:px-8"
              >
                {submitting ? 'Sending…' : 'Send feedback'}
              </Button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
