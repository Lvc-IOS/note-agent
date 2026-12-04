import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { haptic } from './haptics';

type ToastKind = 'error' | 'info' | 'success';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  push: (kind: ToastKind, message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const idRef = useRef(1);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string) => {
      if (kind === 'error') haptic('error');

      const id = idRef.current++;
      setToasts((prev) => {
        const next = [...prev, { id, kind, message }];
        return next.slice(-3);
      });

      const duration = kind === 'error' ? 6000 : 4000;
      window.setTimeout(() => removeToast(id), duration);
    },
    [removeToast]
  );

  const value = { push };

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toast-region" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="toast"
            data-kind={toast.kind}
            role="status"
            onClick={() => removeToast(toast.id)}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
}
