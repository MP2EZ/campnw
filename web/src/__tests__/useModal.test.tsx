import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useRef, useState } from "react";
import { useModal } from "../hooks/useModal";

function Dialog({ onClose, escape = true }: { onClose: () => void; escape?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, { onClose: escape ? onClose : undefined });
  return (
    <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="t">
      <h2 id="t" tabIndex={-1} data-autofocus>Title</h2>
      <button>First</button>
      <button>Last</button>
    </div>
  );
}

function Page({ escape = true }: { escape?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <main>
        <button onClick={() => setOpen(true)}>Open</button>
        <a href="#x">Behind</a>
      </main>
      <section>{open && <Dialog onClose={() => setOpen(false)} escape={escape} />}</section>
    </>
  );
}

describe("useModal (item 21)", () => {
  test("moves focus into the dialog and makes everything else inert", () => {
    render(<Page />);
    const opener = screen.getByText("Open");
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByText("Title"));
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
    // The dialog's own ancestors stay live.
    expect(screen.getByRole("dialog").closest("section")!.hasAttribute("inert")).toBe(false);
  });

  test("Escape closes, focus goes back to the opener, the page is live again", () => {
    render(<Page />);
    const opener = screen.getByText("Open");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(false);
  });

  test("no Escape for a dialog without onClose (a question that must be answered)", () => {
    render(<Page escape={false} />);
    fireEvent.click(screen.getByText("Open"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  test("Tab wraps, and Shift+Tab from the title goes to the last control", () => {
    render(<Page />);
    fireEvent.click(screen.getByText("Open"));
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByText("Last"));
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByText("First"));
  });

  test("a dialog over a dialog: closing the top one leaves the lower one modal", () => {
    function Stack() {
      const [top, setTop] = useState(true);
      return (
        <>
          <main><button>Page</button></main>
          <Dialog onClose={vi.fn()} />
          {top && <div><TopDialog onClose={() => setTop(false)} /></div>}
        </>
      );
    }
    function TopDialog({ onClose }: { onClose: () => void }) {
      const ref = useRef<HTMLDivElement>(null);
      useModal(ref, { onClose });
      return <div ref={ref} role="alertdialog"><button>Top</button></div>;
    }
    render(<Stack />);
    const lower = screen.getByRole("dialog");
    expect(lower.hasAttribute("inert")).toBe(true);
    // Both opened in one render: the top one must not sit inside the inert
    // area the lower one set up.
    expect(screen.getByRole("alertdialog").closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("Top"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(lower.hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("main").hasAttribute("inert")).toBe(true);
  });
});
