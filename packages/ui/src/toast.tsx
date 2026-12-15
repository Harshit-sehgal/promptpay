'use client';

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

export type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
}

interface ToastContextValue {
  toast: (message: string, variant?: ToastVariant) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

const MAX_TOASTS = 5;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const nextIdRef = useRef(0);
  const orderRef = useRef<number[]>([]);

  const remove = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    orderRef.current = orderRef.current.filter((entry) => entry !== id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, variant: ToastVariant = 'info') => {
      const id = ++nextIdRef.current;
      let evictedId: number | undefined;
      while (orderRef.current.length >= MAX_TOASTS) {
        evictedId = orderRef.current.shift();
        if (evictedId !== undefined) {
          const evictedTimer = timersRef.current.get(evictedId);
          if (evictedTimer) {
            clearTimeout(evictedTimer);
            timersRef.current.delete(evictedId);
          }
        }
      }
      orderRef.current.push(id);
      const timer = setTimeout(() => remove(id), 3500);
      timersRef.current.set(id, timer);
      setToasts((prev) => [...prev, { id, message, variant }].slice(-MAX_TOASTS));
    },
    [remove],
  );

  useEffect(() => {
    const timers = timersRef.current;
    const order = orderRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      order.length = 0;
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      toast,
      success: (m) => toast(m, 'success'),
      error: (m) => toast(m, 'error'),
      info: (m) => toast(m, 'info'),
    }),
    [toast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.variant === 'error' ? 'alert' : 'status'}
            className={`flex items-start justify-between gap-3 min-w-[200px] max-w-sm rounded-lg px-4 py-3 text-left text-sm font-medium shadow-lg border transition-colors ${
              t.variant === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/95 dark:border-emerald-800 dark:text-emerald-200'
                : t.variant === 'error'
                  ? 'bg-red-50 border-red-200 text-red-700 dark:bg-red-950/95 dark:border-red-800 dark:text-red-200'
                  : 'bg-white border-gray-200 text-gray-700 dark:bg-neutral-900 dark:border-neutral-700 dark:text-neutral-100'
            }`}
          >
            <span>{t.message}</span>
            <button
              type="button"
              onClick={() => remove(t.id)}
              aria-label="Dismiss notification"
              className="shrink-0 opacity-70 hover:opacity-100"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within a ToastProvider');
  return ctx;
}
