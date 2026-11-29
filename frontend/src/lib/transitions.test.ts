import { describe, expect, it } from "vitest";
import { resolvePageTransition } from "./transitions";

describe("resolvePageTransition", () => {
  it("uses fade on initial render, fullscreen fixed routes, and when switching between top-level tabs", () => {
    expect(resolvePageTransition(null, "/home", "POP")).toBe("fade");
    expect(resolvePageTransition("/home", "/analytic", "PUSH")).toBe("fade");
    expect(resolvePageTransition("/analytic", "/app/books", "PUSH")).toBe("fade");
    expect(resolvePageTransition("/app/books", "/app/chat", "PUSH")).toBe("fade");
    expect(resolvePageTransition("/app/ledger/l1/scan", "/app/ledger/l1/scan/capture", "PUSH")).toBe("fade");
  });

  it("uses sheet when entering action flows like scan, manual, create book, or budget", () => {
    expect(resolvePageTransition("/home", "/app/scan", "PUSH")).toBe("sheet");
    expect(resolvePageTransition("/app/books", "/app/books/create", "PUSH")).toBe("sheet");
    expect(resolvePageTransition("/app/books/l1", "/app/ledger/l1/budget", "PUSH")).toBe("sheet");
    expect(resolvePageTransition("/home", "/app/ledger/l1/manual", "PUSH")).toBe("sheet");
  });

  it("uses forward when drilling down and back when popping or navigating up", () => {
    expect(resolvePageTransition("/app/books", "/app/books/l1", "PUSH")).toBe("forward");
    expect(resolvePageTransition("/home", "/app/ledger/l1/history", "PUSH")).toBe("forward");
    expect(
      resolvePageTransition("/app/ledger/l1/history", "/app/ledger/l1/receipts/r1/detail", "PUSH"),
    ).toBe("forward");

    expect(resolvePageTransition("/app/books/l1", "/app/books", "PUSH")).toBe("back");
    expect(resolvePageTransition("/app/books/l1", "/app/books", "POP")).toBe("back");
  });
});
