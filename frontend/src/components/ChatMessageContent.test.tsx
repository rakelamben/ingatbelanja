import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChatMessageContent } from "./ChatMessageContent";

describe("ChatMessageContent", () => {
  it("renders paragraphs with inline bold formatting", () => {
    render(
      <ChatMessageContent content={"Total belanja bulan ini adalah **Rp 125.000**.\n\nData dari **Buku Pribadi**."} />,
    );

    const boldAmount = screen.getByText("Rp 125.000");
    expect(boldAmount.tagName).toBe("STRONG");
    expect(screen.getByText("Buku Pribadi").tagName).toBe("STRONG");
  });

  it("renders bullet lists cleanly", () => {
    render(
      <ChatMessageContent content={"Rincian:\n- **Makanan**: Rp 50.000\n- **Transportasi**: Rp 20.000"} />,
    );

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toContain("Makanan");
  });

  it("renders markdown tables as styled HTML tables", () => {
    render(
      <ChatMessageContent
        content={
          "Perbandingan:\n| Periode | Total |\n| --- | --- |\n| Bulan ini | **Rp 50.000** |\n| Bulan lalu | Rp 75.000 |"
        }
      />,
    );

    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Periode" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Total" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Rp 50.000" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Rp 75.000" })).toBeTruthy();
  });

  it("renders italic, inline code, and strips legacy verifier prefix", () => {
    render(
      <ChatMessageContent
        content={"Ini data yang kutemukan:\nBelum ada pengeluaran di *Liburan ke Sumatra 2* (`IDR`)."}
      />,
    );

    expect(screen.queryByText(/Ini data yang kutemukan/i)).toBeNull();
    expect(screen.getByText("Liburan ke Sumatra 2").tagName).toBe("EM");
    expect(screen.getByText("IDR").tagName).toBe("CODE");
  });
});
