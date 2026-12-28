import { ReportFormatError, type PageText, type TextItem } from "./types";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjs: Promise<PdfJs> | null = null;

/**
 * The add-on sandbox allows neither Web Workers nor network access. pdf.js runs
 * on the calling thread when its worker module is already on globalThis.
 */
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= (async () => {
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return import("pdfjs-dist/legacy/build/pdf.mjs");
  })();
  return pdfjs;
}

/** Reads the selectable text of a PDF, locally, and when the file says it was made, such as 2030-03-01T14:35:40. */
export async function readPdfText(bytes: Uint8Array): Promise<{ pages: PageText[]; madeAt: string | null }> {
  const { getDocument } = await loadPdfJs();
  const task = getDocument({
    data: bytes.slice(), // pdf.js detaches the buffer it is given
    verbosity: 0,
    useSystemFonts: false,
    disableFontFace: true,
  });
  const doc = await task.promise.catch((e: Error) => {
    throw new ReportFormatError(e.name === "PasswordException" ? "This PDF has a password. Save it without one, then try again"
      : e.name === "InvalidPDFException" ? "This is not a PDF, or it is damaged. Export the report from NDEX as PDF" : e.message);
  });
  try {
    const { CreationDate } = (await doc.getMetadata()).info as { CreationDate?: string };
    const [, ...made] = /^D:(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(CreationDate ?? "") ?? [];
    const pages: PageText[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        items.push({ x: item.transform[4], y: item.transform[5], width: item.width, text: item.str });
      }
      pages.push({ pageNumber: n, items });
      page.cleanup();
    }
    return { pages, madeAt: made.length ? `${made.slice(0, 3).join("-")}T${made.slice(3).join(":")}` : null };
  } finally {
    await task.destroy();
  }
}
