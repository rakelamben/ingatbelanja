import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ToastTone = "default" | "success" | "error";

export type ToastOptions = {
  message: string;
  tone?: ToastTone;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
};

type ToastItem = ToastOptions & {
  id: string;
  tone: ToastTone;
  durationMs: number;
};

type ToastContextValue = {
  showToast: (options: ToastOptions) => string;
  dismissToast: (id: string) => void;
};

const noopContext: ToastContextValue = {
  showToast: () => "",
  dismissToast: () => {},
};

const ToastContext = createContext<ToastContextValue>(noopContext);

const MAX_VISIBLE_TOASTS = 3;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());
  const pausedRef = useRef(false);

  const dismissToast = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer != null) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const scheduleDismiss = useCallback(
    (id: string, durationMs: number) => {
      const existing = timersRef.current.get(id);
      if (existing != null) window.clearTimeout(existing);
      const handle = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((current) => current.filter((item) => item.id !== id));
      }, durationMs);
      timersRef.current.set(id, handle);
    },
    [],
  );

  const showToast = useCallback(
    (options: ToastOptions) => {
      const id =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `toast-${Date.now()}-${Math.random()}`;
      const durationMs =
        options.durationMs ?? (options.actionLabel ? 6000 : 4000);
      const item: ToastItem = {
        ...options,
        id,
        tone: options.tone ?? "default",
        durationMs,
      };
      setToasts((current) => [item, ...current].slice(0, MAX_VISIBLE_TOASTS));
      if (!pausedRef.current) {
        scheduleDismiss(id, durationMs);
      }
      return id;
    },
    [scheduleDismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach((handle) => window.clearTimeout(handle));
      timers.clear();
    };
  }, []);

  const pauseAll = () => {
    pausedRef.current = true;
    timersRef.current.forEach((handle) => window.clearTimeout(handle));
    timersRef.current.clear();
  };

  const resumeAll = () => {
    pausedRef.current = false;
    toasts.forEach((item) => scheduleDismiss(item.id, item.durationMs));
  };

  const value = useMemo(
    () => ({ showToast, dismissToast }),
    [showToast, dismissToast],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="fixed inset-x-0 bottom-20 z-50 pointer-events-none flex flex-col items-center gap-2 px-4"
        onMouseEnter={pauseAll}
        onMouseLeave={resumeAll}
      >
        {toasts.map((toast, index) => {
          const toneClass =
            toast.tone === "error"
              ? "bg-red-700 text-white"
              : toast.tone === "success"
                ? "bg-(--color-primary) text-white"
                : "bg-neutral-900 text-white";
          const scaleClass =
            index === 0 ? "scale-100 opacity-100" : index === 1 ? "scale-95 opacity-90" : "scale-90 opacity-80";

          return (
            <div
              key={toast.id}
              role="status"
              className={`pointer-events-auto w-full max-w-[356px] rounded-xl px-4 py-3 shadow-lg flex items-center justify-between gap-3 text-sm transition-all duration-150 ease-out motion-reduce:transition-none ${toneClass} ${scaleClass}`}
            >
              <span className="leading-snug">{toast.message}</span>
              <div className="flex items-center gap-2 shrink-0">
                {toast.actionLabel && toast.onAction && (
                  <button
                    type="button"
                    onClick={() => {
                      const fn = toast.onAction;
                      dismissToast(toast.id);
                      void fn?.();
                    }}
                    className="px-2.5 py-1 rounded-md bg-white/20 hover:bg-white/30 font-semibold text-xs text-white active:scale-[0.98] transition-transform duration-100"
                  >
                    {toast.actionLabel}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Tutup notifikasi"
                  onClick={() => dismissToast(toast.id)}
                  className="w-7 h-7 rounded-md grid place-items-center text-white/80 hover:text-white hover:bg-white/10"
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
