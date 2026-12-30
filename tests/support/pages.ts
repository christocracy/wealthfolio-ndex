/** Runs the real add-on, all three pages, in a small stand-in for Wealthfolio's frame. */
import { createElement as h, startTransition, type ReactNode } from "react";
import { vi } from "vitest";
import type { FakeHost } from "./fake-host";
import { elements, fire, installDom, MiniElement } from "./mini-dom";

type Props = Record<string, any> & { children?: ReactNode };
const box = (tag: string, role?: string) => ({ children }: Props) => h(tag, role ? { role } : null, children);
/** Wealthfolio supplies these components. Plain ones that behave the same are enough here. */
export const plainUi = () => ({
  Alert: ({ children, variant }: Props) => h("div", { role: "alert", "data-variant": variant }, children),
  AlertTitle: box("strong"), AlertDescription: box("div"), Badge: box("mark"),
  Button: ({ children, disabled, onClick }: Props) => h("button", { disabled, onClick }, children),
  Page: box("main"), PageContent: box("div"), PageHeader: ({ heading }: Props) => h("h1", null, heading),
  Table: box("table"), TableHeader: box("thead"), TableBody: box("tbody"), TableRow: box("tr"), TableHead: box("th"), TableCell: box("td"),
  Card: box("div"), CardContent: box("div"),
  Input: ({ value, onChange, onBlur, onFocus, placeholder, "aria-label": label }: Props) =>
    h("input", { value: value ?? "", onChange: onChange ?? (() => {}), onBlur, onFocus, placeholder, "aria-label": label }),
  Textarea: ({ value, onChange, "aria-label": label }: Props) => h("textarea", { value: value ?? "", onChange, "aria-label": label }),
  Checkbox: ({ checked, disabled, onCheckedChange, "aria-label": label }: Props) =>
    h("button", { role: "checkbox", "aria-checked": !!checked, disabled, onClick: () => onCheckedChange?.(!checked), "aria-label": label }),
  AlertDialog: ({ open, children }: Props) => (open ? h("div", { role: "alertdialog" }, children) : null),
  AlertDialogContent: box("div"), AlertDialogHeader: box("div"), AlertDialogFooter: box("div"), AlertDialogTitle: box("strong"), AlertDialogDescription: box("p"),
  AlertDialogAction: ({ children, onClick }: Props) => h("button", { onClick }, children), AlertDialogCancel: box("button"),
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
});

export type PageId = "ndex-importer" | "ndex-performance" | "ndex-retirement";
export type App = Awaited<ReturnType<typeof startApp>>;

/** A fresh frame, as Wealthfolio starts one when it opens and after a lock. */
export async function startApp(host: FakeHost) {
  const { doc } = installDom();
  vi.resetModules();
  const { createRoot } = await import("react-dom/client");
  const enable = (await import("../../src/addon")).default as (ctx: unknown) => void;
  const pages = new Map<string, (props: Props) => ReactNode>();
  let disable = () => {};
  enable({
    api: host, onDisable: (f: () => void) => { disable = f; },
    router: { add: (r: { id: string; component: (props: Props) => ReactNode }) => pages.set(r.id, r.component) },
  });
  const place = doc.createElement("div") as MiniElement;
  doc.body.appendChild(place);
  const root = createRoot(place as never);

  const text = () => place.textContent;
  const button = (label: string | RegExp) => elements(place).find((e) =>
    e.localName === "button" && (typeof label === "string" ? e.textContent === label : label.test(e.textContent)));
  const input = (label: string) => elements(place).find((e) => ["input", "select", "textarea"].includes(e.localName) && e.getAttribute("aria-label") === label)!;
  const choose = (label: string, files: object[]) => {
    input(label).files = files;
    fire(input(label), "change");
  };
  const settle = (ms = 20) => new Promise((done) => setTimeout(done, ms));
  const until = async (what: () => unknown) => {
    const end = performance.now() + 4000;
    while (!what()) {
      if (performance.now() > end) throw new Error(`Still waiting for ${what}. The page shows: ${text()}`);
      await settle(5);
    }
    await settle();
  };
  return {
    text, button, input, settle, until, place, disable,
    /** Opens a page, or comes back to it. Wealthfolio then draws it with a new location. */
    open: async (page: PageId) => {
      startTransition(() => root.render(h(pages.get(page)!, { location: { pathname: page } })));
      await settle();
    },
    active: (label: string | RegExp) => button(label)?.disabled === false,
    press: async (label: string | RegExp) => {
      await until(() => button(label)?.disabled === false);
      fire(button(label)!, "click");
      await settle();
    },
    type: (label: string, value: string) => {
      const field = input(label);
      fire(field, "focusin");
      field.value = value;
      fire(field, field.localName === "select" ? "change" : "input");
      fire(field, "focusout");
    },
    drop: (...files: Uint8Array[]) => choose("NDEX PDF reports", files.map((bytes) => ({ name: "a.pdf", arrayBuffer: async () => bytes.slice().buffer }))),
    loadPlan: (json: string) => choose("Retirement plan file", [{ text: async () => json }]),
  };
}
