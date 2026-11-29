import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { PAGE_TRANSITION_CLASS, resolvePageTransition } from "../lib/transitions";

const ALL_TRANSITION_CLASSES = Object.values(PAGE_TRANSITION_CLASS);

export function PageTransition({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const containerRef = useRef<HTMLDivElement>(null);
  const prevPathRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const kind = resolvePageTransition(
      prevPathRef.current,
      location.pathname,
      navigationType,
    );
    prevPathRef.current = location.pathname;

    el.classList.remove(...ALL_TRANSITION_CLASSES);
    void el.offsetWidth;
    el.classList.add(PAGE_TRANSITION_CLASS[kind]);
  }, [location.pathname, navigationType]);

  return <div ref={containerRef}>{children}</div>;
}
