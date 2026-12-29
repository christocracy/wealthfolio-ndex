/** Just enough of a web page for React to draw into and for a test to click in. */
type Listener = { type: string; fn: (e: any) => void; capture: boolean };

class MiniNode {
  childNodes: MiniNode[] = [];
  parentNode: MiniNode | null = null;
  listeners: Listener[] = [];
  nodeValue: string | null = null;
  constructor(readonly nodeType: number, readonly nodeName: string, public ownerDocument: any) {}
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): MiniNode | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): MiniNode | null { const s = this.parentNode?.childNodes; return s ? s[s.indexOf(this) + 1] ?? null : null; }
  appendChild(c: MiniNode) { c.parentNode?.removeChild(c); this.childNodes.push(c); c.parentNode = this; return c; }
  insertBefore(c: MiniNode, ref: MiniNode | null) {
    if (!ref) return this.appendChild(c);
    c.parentNode?.removeChild(c);
    this.childNodes.splice(this.childNodes.indexOf(ref), 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c: MiniNode) { this.childNodes.splice(this.childNodes.indexOf(c), 1); c.parentNode = null; return c; }
  contains(o: MiniNode | null) { for (let n = o; n; n = n.parentNode) if (n === this) return true; return false; }
  addEventListener(type: string, fn: Listener["fn"], o?: boolean | { capture?: boolean }) { this.listeners.push({ type, fn, capture: o === true || (typeof o === "object" && !!o.capture) }); }
  removeEventListener(type: string, fn: Listener["fn"]) { this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn); }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue ?? "" : this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v: string) {
    if (this.nodeType === 3) { this.nodeValue = v; return; }
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v) this.appendChild(text(v, this.ownerDocument));
  }
}
const text = (v: string, doc: any) => { const t = new MiniNode(3, "#text", doc); t.nodeValue = v; return t; };

export class MiniElement extends MiniNode {
  attributes = new Map<string, string>();
  style: Record<string, any> = { setProperty(k: string, v: string) { (this as any)[k] = v; } };
  namespaceURI = "http://www.w3.org/1999/xhtml";
  value = ""; defaultValue = ""; checked = false; disabled = false; type = ""; name = ""; files: unknown = null;
  get tagName() { return this.nodeName; }
  get localName() { return this.nodeName.toLowerCase(); }
  get options() { return elements(this).filter((e) => e.localName === "option"); }
  setAttribute(k: string, v: string) { this.attributes.set(k, String(v)); if (k === "disabled") this.disabled = true; if (k === "type") this.type = String(v); }
  getAttribute(k: string) { return this.attributes.get(k) ?? null; }
  hasAttribute(k: string) { return this.attributes.has(k); }
  removeAttribute(k: string) { this.attributes.delete(k); if (k === "disabled") this.disabled = false; }
  scrollIntoView() {}
  focus() {}
  click() { fire(this, "click"); }
  closest(selector: string) {
    const names = selector.split(",").map((s) => s.trim());
    for (let n: MiniNode | null = this; n; n = n.parentNode) if (n instanceof MiniElement && names.includes(n.localName)) return n;
    return null;
  }
}

export function fire(target: MiniNode, type: string, over: object = {}) {
  let stopped = false;
  const event: any = {
    type, target, bubbles: true, cancelable: true, timeStamp: Date.now(), defaultPrevented: false, button: 0, detail: 1,
    preventDefault() { event.defaultPrevented = true; }, stopPropagation() { stopped = true; }, ...over,
  };
  const path: MiniNode[] = [];
  for (let n: MiniNode | null = target; n; n = n.parentNode) path.push(n);
  (globalThis as any).window.event = event;
  for (const capture of [true, false])
    for (const n of capture ? [...path].reverse() : path) {
      if (stopped) break;
      event.currentTarget = n;
      for (const l of [...n.listeners]) if (l.type === type && l.capture === capture) l.fn(event);
    }
  (globalThis as any).window.event = undefined;
  return event;
}

export function installDom() {
  const doc: any = new MiniNode(9, "#document", null);
  doc.ownerDocument = null;
  doc.createElement = (t: string) => { const e = new MiniElement(1, t.toUpperCase(), doc); if (t === "input") e.type = "text"; return e; };
  doc.createElementNS = (ns: string, t: string) => { const e = new MiniElement(1, t, doc); e.namespaceURI = ns; return e; };
  doc.createTextNode = (v: string) => text(v, doc);
  doc.createComment = () => new MiniNode(8, "#comment", doc);
  doc.oninput = null;
  doc.documentElement = doc.createElement("html");
  doc.body = doc.createElement("body");
  doc.documentElement.appendChild(doc.body);
  doc.appendChild(doc.documentElement);
  doc.activeElement = doc.body;
  const win: any = new MiniNode(0, "window", doc);
  Object.assign(win, {
    document: doc, event: undefined, HTMLIFrameElement: class {}, HTMLElement: MiniElement,
    location: { protocol: "http:" }, getSelection: () => null, setTimeout, clearTimeout,
    // New browsers return a promise, which an effect must not hand to React.
    scrollY: 0, scrollTo: async (_: number, y: number) => { win.scrollY = y; },
  });
  doc.parentNode = win;
  win.window = win; win.self = win; win.top = win;
  doc.defaultView = win;
  (globalThis as any).ResizeObserver = class { observe() {} disconnect() {} };
  (globalThis as any).window = win;
  (globalThis as any).document = doc;
  (globalThis as any).Element = MiniElement;
  return { doc, win };
}

export const elements = (n: MiniNode): MiniElement[] => n.childNodes.flatMap((c) => (c instanceof MiniElement ? [c, ...elements(c)] : []));
