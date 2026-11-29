export type PageTransitionKind = "fade" | "forward" | "back" | "sheet";

const TAB_ROUTES = new Set(["/home", "/analytic", "/app/books", "/app/chat", "/chatbot"]);

function isFullscreenFixedRoute(pathname: string): boolean {
  return (
    pathname.endsWith("/scan/capture") ||
    pathname === "/app/chat" ||
    pathname === "/chatbot" ||
    pathname.endsWith("/chat")
  );
}

function isSheetRoute(pathname: string): boolean {
  return (
    pathname === "/app/scan" ||
    pathname === "/app/books/create" ||
    pathname.endsWith("/scan") ||
    pathname.endsWith("/manual") ||
    pathname.endsWith("/budget") ||
    /\/receipts\/[^/]+$/.test(pathname)
  );
}

function routeDepth(pathname: string): number {
  if (TAB_ROUTES.has(pathname)) return 0;
  if (/^\/app\/books\/[^/]+$/.test(pathname)) return 1;
  if (pathname === "/app/account") return 1;
  if (pathname.endsWith("/history")) return 1;
  if (/\/receipts\/[^/]+\/detail$/.test(pathname)) return 2;
  return pathname.split("/").filter(Boolean).length;
}

export function resolvePageTransition(
  prevPath: string | null,
  nextPath: string,
  navigationType: string,
): PageTransitionKind {
  if (!prevPath || prevPath === nextPath) {
    return "fade";
  }

  if (isFullscreenFixedRoute(nextPath)) {
    return "fade";
  }

  if (TAB_ROUTES.has(prevPath) && TAB_ROUTES.has(nextPath)) {
    return "fade";
  }

  if (navigationType === "POP") {
    return "back";
  }

  if (isSheetRoute(nextPath) && !isSheetRoute(prevPath)) {
    return "sheet";
  }

  if (routeDepth(nextPath) < routeDepth(prevPath)) {
    return "back";
  }

  return "forward";
}

export const PAGE_TRANSITION_CLASS: Record<PageTransitionKind, string> = {
  fade: "page-transition-fade",
  forward: "page-transition-forward",
  back: "page-transition-back",
  sheet: "page-transition-sheet",
};
