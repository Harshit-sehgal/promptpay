'use client';

import { useEffect, useRef, useState } from 'react';
import { Notice, Panel, PanelHeader, Pill } from '@/components/dash';
import { getErrorMessage } from '@/lib/api/errors';
import { authApi } from '@/lib/api/services';

interface GoogleAccountLinkProps {
  initiallyLinked?: boolean;
}

interface GoogleCredentialResponse {
  credential: string;
}

/**
 * Explicitly link the signed-in account to Google after password
 * reauthentication. The ID token is received by GIS and sent directly to the
 * same-origin proxy; it is never stored in React state or browser storage.
 */
export function GoogleAccountLink({ initiallyLinked = false }: GoogleAccountLinkProps) {
  const [linked, setLinked] = useState(initiallyLinked);
  const [currentPassword, setCurrentPassword] = useState('');
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const buttonRef = useRef<HTMLDivElement>(null);
  const passwordRef = useRef('');
  const googleInitialized = useRef(false);

  useEffect(() => {
    setLinked(initiallyLinked);
  }, [initiallyLinked]);

  useEffect(() => {
    passwordRef.current = currentPassword;
  }, [currentPassword]);

  useEffect(() => {
    let cancelled = false;

    const loadConfig = async () => {
      try {
        const response = await fetch('/api/auth/config');
        if (!response.ok) return;
        const data = (await response.json()) as { googleClientId?: unknown };
        if (!cancelled && typeof data.googleClientId === 'string' && data.googleClientId) {
          setGoogleClientId(data.googleClientId);
          setGoogleEnabled(true);
        }
      } catch {
        // The account remains usable if Google configuration is unavailable.
      }
    };

    void loadConfig();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (linked || !googleEnabled || !googleClientId || googleInitialized.current) return;

    let cancelled = false;
    const initializeGoogle = () => {
      if (cancelled || googleInitialized.current || !window.google?.accounts?.id) return;
      const button = buttonRef.current;
      if (!button) return;

      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (response: GoogleCredentialResponse) => {
          const password = passwordRef.current;
          if (!password) {
            setError('Enter your current password before linking Google.');
            return;
          }
          setBusy(true);
          setError(null);
          setSuccess(null);
          try {
            await authApi.linkGoogle(response.credential, password);
            setLinked(true);
            setCurrentPassword('');
            setSuccess('Google is now linked to this account.');
          } catch (err: unknown) {
            setError(getErrorMessage(err, 'Failed to link Google'));
          } finally {
            setBusy(false);
          }
        },
        auto_select: false,
      });
      window.google.accounts.id.renderButton(button, {
        type: 'standard',
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        // Match the email field above it; Google caps the button at 400px.
        width: Math.min(400, button.clientWidth || 320),
        logo_alignment: 'left',
      });
      googleInitialized.current = true;
    };

    if (window.google?.accounts?.id) {
      initializeGoogle();
      return () => {
        cancelled = true;
      };
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existingScript) {
      existingScript.addEventListener('load', initializeGoogle);
      return () => {
        cancelled = true;
        existingScript.removeEventListener('load', initializeGoogle);
      };
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = initializeGoogle;
    document.body.appendChild(script);

    return () => {
      cancelled = true;
      if (script.parentNode) script.parentNode.removeChild(script);
    };
  }, [googleClientId, googleEnabled, linked]);

  return (
    <Panel>
      <PanelHeader title="Google sign-in" />
      {linked ? (
        <Pill tone="ok">Google is linked to this account.</Pill>
      ) : (
        <>
          <p className="mb-5 text-sm text-[var(--copy)]">
            Add Google sign-in after confirming your current account password. The Google email must
            match this account.
          </p>
          {googleEnabled ? (
            <div className="max-w-sm space-y-3">
              <input
                id="google-link-current-password"
                type="password"
                autoComplete="current-password"
                placeholder="Current password"
                aria-label="Current password for Google linking"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                disabled={busy}
                className="w-full px-4 py-3 text-sm"
              />
              <div ref={buttonRef} className="min-h-[44px] w-full" />
            </div>
          ) : (
            <p className="text-sm text-[var(--copy)]">Google linking is currently unavailable.</p>
          )}
          {error && (
            <div className="mt-4">
              <Notice tone="bad" role="alert">
                {error}
              </Notice>
            </div>
          )}
        </>
      )}
      {success && (
        <div className="mt-4">
          <Notice tone="ok" role="status">
            {success}
          </Notice>
        </div>
      )}
    </Panel>
  );
}
