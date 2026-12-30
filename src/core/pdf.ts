import type { PdfLine, PdfCell } from "./model";

export async function extractPdf(bytes: Uint8Array): Promise<PdfLine[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Without this, pdf.js looks for its worker in a file next to the server's bundle.
  Object.assign(globalThis, { pdfjsWorker: await import("pdfjs-dist/legacy/build/pdf.worker.mjs") });
  const task = pdfjs.getDocument({ data: bytes, useSystemFonts: true });
  const lines: PdfLine[] = [];
  try {
    const pdf = await task.promise;
    for (let p = 1; p <= pdf.numPages; p++) {
      const content = await (await pdf.getPage(p)).getTextContent();
      const groups: { y: number; cells: PdfCell[] }[] = [];
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [x, y] = [item.transform[4], item.transform[5]];
        let group = groups.find((g) => Math.abs(g.y - y) < 2);
        if (!group) groups.push(group = { y, cells: [] });
        if (!group.cells.some((c) => c.text === item.str && Math.abs(c.x - x) < 0.1))
          group.cells.push({ text: item.str, x, width: item.width });
      }
      groups.sort((a, b) => b.y - a.y).forEach(({ y, cells }, row) => {
        cells.sort((a, b) => a.x - b.x);
        // Separate cells with a space when the PDF leaves a visible gap between them.
        const text = cells.map((c, i) => (i && c.x - (cells[i - 1].x + cells[i - 1].width) > 1.5 ? " " : "") + c.text).join("");
        lines.push({ text: text.replace(/[\x00-\x1f]/g, "").replace(/\s+/g, " ").trim(), cells, page: p, row: row + 1, y });
      });
    }
    return lines;
  } finally {
    await task.destroy();
  }
}
