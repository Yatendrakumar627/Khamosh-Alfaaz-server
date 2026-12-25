import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, Footer, PageNumber } from "docx";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FONTS_DIR = path.resolve(__dirname, "../../assets/fonts");

const FONT_FILES = {
  regular: path.join(FONTS_DIR, "NotoSans-Regular.ttf"),
  bold: path.join(FONTS_DIR, "NotoSans-Bold.ttf"),
  italic: path.join(FONTS_DIR, "NotoSans-Italic.ttf"),
  devanagari: path.join(FONTS_DIR, "NotoSansDevanagari-Regular.ttf"),
  arabic: path.join(FONTS_DIR, "NotoSansArabic-Regular.ttf"),
};

const DEVANAGARI_RE = /[\u0900-\u097F\uA8E0-\uA8FF]/;
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const URDU_SPECIFIC_RE = /[\u0679\u067E\u0686\u0688\u0691\u0698\u06AF\u06BA\u06BE\u06C1\u06C2\u06C3\u06CC\u06D2\u06D3]/;

/**
 * Registers bundled Noto Unicode TTF fonts on a PDFDocument instance.
 * Falls back cleanly to built-in Helvetica variants if any file is unavailable.
 */
export function registerPdfFonts(doc) {
  const fonts = {
    regular: "Helvetica",
    bold: "Helvetica-Bold",
    italic: "Helvetica-Oblique",
    devanagari: "Helvetica",
    urdu: "Helvetica",
    arabic: "Helvetica",
  };

  if (existsSync(FONT_FILES.regular)) {
    doc.registerFont("NotoSans", FONT_FILES.regular);
    fonts.regular = "NotoSans";
  }
  if (existsSync(FONT_FILES.bold)) {
    doc.registerFont("NotoSans-Bold", FONT_FILES.bold);
    fonts.bold = "NotoSans-Bold";
  }
  if (existsSync(FONT_FILES.italic)) {
    doc.registerFont("NotoSans-Italic", FONT_FILES.italic);
    fonts.italic = "NotoSans-Italic";
  }
  if (existsSync(FONT_FILES.devanagari)) {
    doc.registerFont("NotoSansDevanagari", FONT_FILES.devanagari);
    fonts.devanagari = "NotoSansDevanagari";
  }
  if (existsSync(FONT_FILES.arabic)) {
    doc.registerFont("NotoSansArabic", FONT_FILES.arabic);
    fonts.arabic = "NotoSansArabic";
    // NotoSansArabic includes full Urdu glyph coverage and avoids fontkit OOM crashes
    // triggered by NotoNastaliqUrdu's massive GPOS/GSUB tables in PDFKit 0.15.x.
    fonts.urdu = "NotoSansArabic";
  }

  return fonts;
}

/**
 * Detects the best registered font key for a given text string or line.
 */
export function detectScript(text = "") {
  const str = String(text || "");
  if (DEVANAGARI_RE.test(str)) return "devanagari";
  if (ARABIC_RE.test(str)) {
    return URDU_SPECIFIC_RE.test(str) ? "urdu" : "arabic";
  }
  return "latin";
}

/**
 * Splits a single line of text into contiguous script runs so mixed-script lines
 * (e.g., English + Hindi + Urdu) render each script with its proper Unicode font.
 */
export function splitIntoScriptRuns(line = "") {
  const str = String(line || "");
  if (!str) return [];

  const isLineUrdu = URDU_SPECIFIC_RE.test(str);
  const runs = [];
  let currentScript = null;
  let buffer = "";

  for (const ch of str) {
    let chScript;
    if (DEVANAGARI_RE.test(ch)) {
      chScript = "devanagari";
    } else if (ARABIC_RE.test(ch)) {
      chScript = isLineUrdu ? "urdu" : "arabic";
    } else if (/\s/.test(ch) && currentScript) {
      // Keep spaces inside the active run so ligatures/word spacing stay natural
      chScript = currentScript;
    } else {
      chScript = "latin";
    }

    if (currentScript === null) {
      currentScript = chScript;
      buffer = ch;
    } else if (chScript === currentScript) {
      buffer += ch;
    } else {
      runs.push({ script: currentScript, text: buffer });
      currentScript = chScript;
      buffer = ch;
    }
  }

  if (buffer) {
    runs.push({ script: currentScript || "latin", text: buffer });
  }
  return runs;
}

function writeUnicodeText(doc, text, fonts, { fontSize = 10.5, fillColor = "#241C15", baseStyle = "regular", align = "left", lineGap = 4.5, paragraphGap = 6 } = {}) {
  const lines = String(text || "").split(/\r?\n/);
  const baseFont = fonts[baseStyle] || fonts.regular;

  const fontForScript = (script) => {
    if (script === "devanagari") return fonts.devanagari;
    if (script === "urdu") return fonts.urdu;
    if (script === "arabic") return fonts.arabic;
    return baseFont;
  };

  lines.forEach((line) => {
    if (!line) {
      doc.moveDown(0.5);
      return;
    }
    const runs = splitIntoScriptRuns(line);
    if (runs.length <= 1) {
      const script = runs[0]?.script || "latin";
      const isRtl = script === "urdu" || script === "arabic";
      doc.font(fontForScript(script))
        .fontSize(fontSize)
        .fillColor(fillColor)
        .text(line, {
          align: isRtl && align === "left" ? "right" : align,
          lineGap: script === "urdu" ? Math.max(lineGap, 8) : lineGap,
          paragraphGap,
        });
      return;
    }

    runs.forEach((run, i) => {
      const isLast = i === runs.length - 1;
      const isRtl = run.script === "urdu" || run.script === "arabic";
      doc.font(fontForScript(run.script))
        .fontSize(fontSize)
        .fillColor(fillColor)
        .text(run.text, {
          continued: !isLast,
          align: i === 0 ? align : undefined,
          lineGap: isRtl ? Math.max(lineGap, 8) : lineGap,
          paragraphGap: isLast ? paragraphGap : 0,
        });
    });
  });
}

/**
 * Normalizes and sorts entries date-wise:
 * - "newest" (default): Recent date first -> Oldest date last (descending)
 * - "oldest": Oldest date first -> Recent date last (ascending)
 * Primary sort: entryDate (fallback to createdAt)
 * Secondary tie-breaker: createdAt
 */
export function normalizeAndSortEntries(entries = [], sortOrder = "newest") {
  if (!Array.isArray(entries)) return [];
  const isOldestFirst =
    String(sortOrder).toLowerCase() === "oldest" ||
    String(sortOrder).toLowerCase() === "asc";

  return [...entries].sort((a, b) => {
    const timeA = new Date(a?.entryDate || a?.createdAt || 0).getTime();
    const timeB = new Date(b?.entryDate || b?.createdAt || 0).getTime();
    if (timeB !== timeA) {
      return isOldestFirst ? timeA - timeB : timeB - timeA;
    }
    const createdA = new Date(a?.createdAt || 0).getTime();
    const createdB = new Date(b?.createdAt || 0).getTime();
    return isOldestFirst ? createdA - createdB : createdB - createdA;
  });
}

function formatEntryDate(dateVal) {
  if (!dateVal) return "";
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  try {
    return d.toLocaleDateString("en-IN", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  } catch {
    return d.toISOString().split("T")[0];
  }
}

function formatShortDate(dateVal) {
  if (!dateVal) return "";
  const d = new Date(dateVal);
  if (isNaN(d.getTime())) return String(dateVal);
  try {
    return d.toLocaleDateString("en-IN", {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return d.toISOString().split("T")[0];
  }
}

export async function buildDocxBuffer({ title, entries, visitorName, sortOrder = "newest" }) {
  const sorted = normalizeAndSortEntries(entries, sortOrder);
  const vName = visitorName || "Anonymous Writer";
  const exportDate = formatShortDate(new Date());
  const isOldestFirst =
    String(sortOrder).toLowerCase() === "oldest" ||
    String(sortOrder).toLowerCase() === "asc";
  const sortLabel = isOldestFirst ? "Oldest to Recent" : "Recent to Oldest";

  const children = [
    new Paragraph({
      children: [
        new TextRun({
          text: "Khamosh Alfaaz",
          bold: true,
          size: 36,
          font: "Playfair Display",
          color: "2C1E14",
        }),
      ],
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `A quiet diary of ${vName}`,
          italics: true,
          size: 22,
          font: "Playfair Display",
          color: "8B6F47",
        }),
      ],
      alignment: AlignmentType.CENTER,
      spacing: { after: 100 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `${sorted.length} ${sorted.length === 1 ? "entry" : "entries"}  •  Exported on ${exportDate}  •  ${sortLabel}`,
          size: 18,
          color: "9E9284",
          font: "Inter",
        }),
      ],
      alignment: AlignmentType.CENTER,
      spacing: { after: 360 },
    }),

    new Paragraph({
      children: [
        new TextRun({
          text: "—  ✦  —",
          size: 20,
          color: "D8CEBE",
        }),
      ],
      alignment: AlignmentType.CENTER,
      spacing: { after: 360 },
    }),
  ];

  sorted.forEach((entry, idx) => {
    // Entry Heading / Title
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        children: [
          new TextRun({
            text: entry.title || "Untitled Entry",
            bold: true,
            size: 28,
            font: "Playfair Display",
            color: "2C1E14",
          }),
        ],
        spacing: { before: idx === 0 ? 120 : 360, after: 80 },
      }),
    );

    // Date & Type
    const dateFormatted = formatEntryDate(entry.entryDate || entry.createdAt);
    const typeLabel = entry.type ? `  •  ${entry.type.toUpperCase()}` : "";
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: `${dateFormatted}${typeLabel}`,
            italics: true,
            size: 20,
            color: "8B6F47",
            font: "Inter",
          }),
        ],
        spacing: { after: 80 },
      }),
    );

    // Tags
    if (entry.tags?.length) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({ text: "Tags: ", bold: true, size: 18, color: "6E6259" }),
            new TextRun({
              text: entry.tags.map((t) => `#${t.replace(/^#/, "")}`).join("  "),
              size: 18,
              color: "8C7E72",
              italics: true,
            }),
          ],
          spacing: { after: 160 },
        }),
      );
    } else {
      children.push(new Paragraph({ spacing: { after: 80 } }));
    }

    // Content paragraphs
    const lines = String(entry.content || "").split(/\r?\n/);
    lines.forEach((line) => {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: line || "",
              size: 22,
              font: "Georgia",
              color: "241C15",
            }),
          ],
          spacing: { line: 280, after: line ? 120 : 60 },
        }),
      );
    });

    // Divider between entries
    if (idx < sorted.length - 1) {
      children.push(
        new Paragraph({
          children: [
            new TextRun({
              text: "—  ✦  —",
              size: 20,
              color: "D8CEBE",
            }),
          ],
          alignment: AlignmentType.CENTER,
          spacing: { before: 240, after: 240 },
        }),
      );
    }
  });

  const doc = new Document({
    sections: [
      {
        properties: {},
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({ text: "Khamosh Alfaaz  •  Page ", size: 16, color: "9E9284" }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16, color: "9E9284" }),
                  new TextRun({ text: " of ", size: 16, color: "9E9284" }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: "9E9284" }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}

export async function buildPdfBuffer({ title, entries, visitorName, sortOrder = "newest" }) {
  const sorted = normalizeAndSortEntries(entries, sortOrder);
  const vName = visitorName || "Anonymous Writer";
  const exportDate = formatShortDate(new Date());
  const isOldestFirst =
    String(sortOrder).toLowerCase() === "oldest" ||
    String(sortOrder).toLowerCase() === "asc";
  const sortLabel = isOldestFirst ? "Oldest to Recent" : "Recent to Oldest";

  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 54, bottom: 54, left: 54, right: 54 },
    bufferPages: true,
  });

  const fonts = registerPdfFonts(doc);

  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  // Top header banner
  doc.font(fonts.bold).fontSize(24).fillColor("#2C1E14").text("Khamosh Alfaaz", { align: "center" });
  doc.moveDown(0.2);
  writeUnicodeText(doc, `A quiet diary of ${vName}`, fonts, {
    fontSize: 12,
    fillColor: "#8B6F47",
    baseStyle: "italic",
    align: "center",
    lineGap: 2,
    paragraphGap: 0,
  });
  doc.moveDown(0.3);
  doc.font(fonts.regular).fontSize(9).fillColor("#9E9284").text(
    `${sorted.length} ${sorted.length === 1 ? "entry" : "entries"}  •  Exported on ${exportDate}  •  ${sortLabel}`,
    { align: "center" },
  );
  doc.moveDown(0.8);

  // Decorative hairline divider under header
  const startX = doc.page.margins.left;
  const endX = doc.page.width - doc.page.margins.right;
  doc.strokeColor("#D8CEBE").lineWidth(0.75).moveTo(startX, doc.y).lineTo(endX, doc.y).stroke();
  doc.moveDown(1.2);

  sorted.forEach((entry, idx) => {
    // Prevent orphan heading near bottom of page
    if (doc.y > doc.page.height - 130) {
      doc.addPage();
    }

    // Title
    writeUnicodeText(doc, entry.title || "Untitled Entry", fonts, {
      fontSize: 15,
      fillColor: "#2C1E14",
      baseStyle: "bold",
      lineGap: 2,
      paragraphGap: 0,
    });
    doc.moveDown(0.25);

    // Date & Type
    const dateFormatted = formatEntryDate(entry.entryDate || entry.createdAt);
    const typeLabel = entry.type ? `  •  [${entry.type.toUpperCase()}]` : "";
    doc.font(fonts.regular).fontSize(10).fillColor("#8B6F47").text(`${dateFormatted}${typeLabel}`);

    // Tags
    if (entry.tags?.length) {
      doc.moveDown(0.2);
      const tagStr = entry.tags.map((t) => `#${t.replace(/^#/, "")}`).join("  ");
      writeUnicodeText(doc, `Tags: ${tagStr}`, fonts, {
        fontSize: 9,
        fillColor: "#6E6259",
        baseStyle: "italic",
        lineGap: 2,
        paragraphGap: 0,
      });
    }

    doc.moveDown(0.6);

    // Body content (script-aware Unicode rendering for Latin, Devanagari, Urdu, Arabic)
    writeUnicodeText(doc, String(entry.content || ""), fonts, {
      fontSize: 10.5,
      fillColor: "#241C15",
      baseStyle: "regular",
      lineGap: 4.5,
      paragraphGap: 6,
    });

    doc.moveDown(1);

    // Divider between entries (if not last)
    if (idx < sorted.length - 1) {
      if (doc.y <= doc.page.height - 80) {
        const midX = doc.page.width / 2;
        doc.strokeColor("#E5DDCF").lineWidth(0.5).moveTo(midX - 100, doc.y).lineTo(midX + 100, doc.y).stroke();
        doc.moveDown(1.2);
      }
    }
  });

  // Stamp footers on all pages without triggering auto-pagination
  const range = doc.bufferedPageRange();
  const totalPages = range.count;
  for (let i = range.start; i < range.start + totalPages; i++) {
    doc.switchToPage(i);
    const prevBottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(fonts.regular).fontSize(8).fillColor("#9E9284").text(
      `Khamosh Alfaaz  •  Page ${i + 1} of ${totalPages}`,
      doc.page.margins.left,
      doc.page.height - 30,
      {
        align: "center",
        width: doc.page.width - doc.page.margins.left - doc.page.margins.right,
        lineBreak: false,
      },
    );
    doc.page.margins.bottom = prevBottomMargin;
  }

  doc.end();
  return done;
}

export function buildTxtBuffer({ entries, visitorName, sortOrder = "newest" }) {
  const sorted = normalizeAndSortEntries(entries, sortOrder);
  const vName = visitorName || "Anonymous Writer";
  const exportDate = formatEntryDate(new Date());
  const isOldestFirst =
    String(sortOrder).toLowerCase() === "oldest" ||
    String(sortOrder).toLowerCase() === "asc";
  const sortLabel = isOldestFirst ? "Oldest date first" : "Recent date first";

  let out = "";
  out += "================================================================================\n";
  out += "                                 KHAMOSH ALFAAZ\n";
  out += `                          A quiet diary of ${vName}\n`;
  out += "================================================================================\n";
  out += `Exported on: ${exportDate}\n`;
  out += `Total Entries: ${sorted.length} (Chronological: ${sortLabel})\n`;
  out += "================================================================================\n\n";

  sorted.forEach((entry, idx) => {
    const dateFormatted = formatEntryDate(entry.entryDate || entry.createdAt);
    out += `[${idx + 1}] ${entry.title || "Untitled Entry"}\n`;
    out += `${"-".repeat(80)}\n`;
    out += `Date:     ${dateFormatted}\n`;
    if (entry.type) out += `Type:     ${entry.type}\n`;
    if (entry.tags?.length) out += `Tags:     ${entry.tags.map((t) => `#${t.replace(/^#/, "")}`).join(", ")}\n`;
    out += `${"-".repeat(80)}\n\n`;
    out += `${String(entry.content || "").trim()}\n\n`;
    if (idx < sorted.length - 1) {
      out += `\n${"=".repeat(80)}\n\n`;
    }
  });

  return Buffer.from(out, "utf-8");
}

export function buildMdBuffer({ entries, visitorName, sortOrder = "newest" }) {
  const sorted = normalizeAndSortEntries(entries, sortOrder);
  const vName = visitorName || "Anonymous Writer";
  const exportDate = formatEntryDate(new Date());
  const isOldestFirst =
    String(sortOrder).toLowerCase() === "oldest" ||
    String(sortOrder).toLowerCase() === "asc";
  const sortLabel = isOldestFirst ? "Oldest date to recent date" : "Recent date to oldest date";

  let out = "";
  out += `# Khamosh Alfaaz\n\n`;
  out += `*A quiet diary of ${vName}*\n\n`;
  out += `> **Exported:** ${exportDate}  \n`;
  out += `> **Total Entries:** ${sorted.length}  \n`;
  out += `> **Order:** ${sortLabel}  \n\n`;
  out += `---\n\n`;

  sorted.forEach((entry) => {
    const dateFormatted = formatEntryDate(entry.entryDate || entry.createdAt);
    out += `## ${entry.title || "Untitled Entry"}\n\n`;
    out += `**Date:** ${dateFormatted}`;
    if (entry.type) out += ` | **Type:** \`${entry.type}\``;
    out += `  \n`;
    if (entry.tags?.length) {
      out += `**Tags:** ${entry.tags.map((t) => `\`#${t.replace(/^#/, "")}\``).join(" ")}  \n`;
    }
    out += `\n${String(entry.content || "").trim()}\n\n`;
    out += `---\n\n`;
  });

  return Buffer.from(out, "utf-8");
}

export async function writeTemp(buffer, ext) {
  const file = path.join(tmpdir(), `khamosh-alfaaz-export-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`);
  await writeFile(file, buffer);
  return { file, cleanup: () => rm(file, { force: true }) };
}