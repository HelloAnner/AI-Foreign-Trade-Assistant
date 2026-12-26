import fs from "node:fs/promises";
import path from "node:path";
import type { CompanyAsset, CompanyProfile } from "@fta/shared";
import { ensureDir } from "@fta/core";
import { buildWhatsappLink } from "./post-validator.js";

function sanitizePdfAscii(input: string): string {
  // Replace common Unicode punctuation & Latin accents with clean PDF WinAnsi/ASCII equivalents
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[—–]/g, "-")
    .replace(/•/g, "*")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapePdfString(str: string): string {
  return sanitizePdfAscii(str)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = sanitizePdfAscii(text);
  if (!clean) return [];
  const words = clean.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxChars) {
      current = `${current} ${w}`;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Pure-TypeScript single-page A4 PDF 1.4 generator (<20ms, zero Playwright/Chromium).
 * Produces a clean, valid, standards-compliant personalized Booth Proposal PDF
 * under data/companies/<rootDomain>/expo/proposal-<cardId>.pdf (PDF #3 VDGS9D6Q §2.1).
 */
export async function generateBoothProposalPdf(params: {
  outputPath: string;
  expoName: string;
  expoDate: string;
  buyerCompany: string;
  buyerName: string;
  buyerTitle?: string;
  buyerDomain?: string;
  boothNotes?: string;
  supplier: CompanyProfile;
  assets: CompanyAsset[];
}): Promise<{ filePath: string; byteLength: number; matchedProducts: string[] }> {
  const supplierName =
    params.supplier.factoryCapacity.englishName ||
    params.supplier.factoryCapacity.companyName ||
    "Export Manufacturing Partner";
  const matchedProducts =
    params.supplier.categoriesAndProcess.flagshipModels.length > 0
      ? params.supplier.categoriesAndProcess.flagshipModels.slice(0, 3)
      : params.supplier.categoriesAndProcess.coreCategories.slice(0, 3);
  const certs = [
    ...params.supplier.certificationsAndAudits.productCerts,
    ...params.supplier.certificationsAndAudits.managementSystems,
  ].slice(0, 6);
  const catalogs = params.assets.slice(0, 3).map((a) => a.filename);

  const ops: string[] = [];
  // Warm editorial top banner (#1E293B)
  ops.push("0.118 0.161 0.231 rg");
  ops.push("0 742 595 100 re f");
  // Subtle terracotta accent bar (#D97757)
  ops.push("0.851 0.467 0.341 rg");
  ops.push("0 738 595 4 re f");

  // Header text in white
  ops.push("1 1 1 rg");
  ops.push(`BT /F2 18 Tf 48 804 Td (${escapePdfString(supplierName)}) Tj ET`);
  ops.push(
    `BT /F1 10 Tf 48 784 Td (${escapePdfString(`Prepared Exclusively for ${params.buyerCompany} | ${params.expoName} (${params.expoDate})`)}) Tj ET`,
  );
  ops.push(
    `BT /F1 9 Tf 48 764 Td (${escapePdfString(`Attention: ${params.buyerName || "Purchasing Team"}${params.buyerTitle ? ` - ${params.buyerTitle}` : ""}${params.buyerDomain ? ` (${params.buyerDomain})` : ""}`)}) Tj ET`,
  );

  // Body ink (#141413)
  ops.push("0.078 0.078 0.075 rg");
  let y = 706;

  const drawSection = (title: string, lines: string[]) => {
    ops.push("0.851 0.467 0.341 rg");
    ops.push(`BT /F2 12 Tf 48 ${y} Td (${escapePdfString(title)}) Tj ET`);
    y -= 6;
    ops.push("0.88 0.87 0.84 RG 0.8 w 48 " + y + " m 547 " + y + " l S");
    y -= 18;
    ops.push("0.078 0.078 0.075 rg");
    for (const rawLine of lines) {
      for (const wrapped of wrapText(rawLine, 82)) {
        if (y < 70) break;
        ops.push(`BT /F1 10 Tf 48 ${y} Td (${escapePdfString(wrapped)}) Tj ET`);
        y -= 15;
      }
    }
    y -= 10;
  };

  drawSection("1. Trade Show Meeting Summary", [
    `Thank you for meeting with us at ${params.expoName}. This tailored technical brief summarizes our matching production capabilities, certifications, and fast-track sample delivery options for ${params.buyerCompany}.`,
    ...(params.boothNotes ? [`Discussion Focus: ${params.boothNotes}`] : []),
  ]);

  const moq = params.supplier.tradeAndFlexibility.moq;
  const lead = params.supplier.tradeAndFlexibility.bulkLeadTimeDays;
  const mats = params.supplier.categoriesAndProcess.materialsAndSpecs.slice(0, 3).join(", ");
  const productLines =
    matchedProducts.length > 0
      ? matchedProducts.map((model, idx) => {
          const spec = [mats, moq ? `MOQ: ${moq}` : "", lead ? `Lead Time: ${lead}d` : ""]
            .filter(Boolean)
            .join(" | ");
          return `${idx + 1}. ${model}${spec ? ` - ${spec}` : ""}`;
        })
      : [
          "1. Custom OEM / Private-Label Manufacturing - Flexible MOQ & rapid prototyping",
          "2. Industrial Precision Components - Full material traceability & QC documentation",
        ];

  drawSection("2. Recommended Advantage Models & Production Capacity", productLines);

  const modes = params.supplier.tradeAndFlexibility.cooperationModes.join("/");
  const capacity = params.supplier.factoryCapacity.monthlyCapacity;
  drawSection("3. Quality Certifications & Factory Readiness", [
    certs.length > 0
      ? `Certified Compliance: ${certs.join(", ")}`
      : "Certified Compliance: ISO 9001 Quality Management & Full Material Test Reports (MTR / EN 10204 3.1)",
    `Cooperation Modes: ${modes || "OEM/ODM"}${capacity ? ` | Monthly Capacity: ${capacity}` : ""}${params.supplier.tradeAndFlexibility.supportedIncoterms.length ? ` | Incoterms: ${params.supplier.tradeAndFlexibility.supportedIncoterms.join(", ")}` : ""}`,
    ...(catalogs.length > 0 ? [`Available Technical Catalogs: ${catalogs.join(", ")}`] : []),
  ]);

  drawSection("4. Next Step & Direct Factory Contact", [
    `Website: ${params.supplier.factoryCapacity.websiteUrl || "Available on request"} | Export Contact: ${params.supplier.senderPersona.senderName || supplierName} (${params.supplier.senderPersona.senderTitle || "Export Director"})`,
    "Reply directly on WhatsApp or Email with your drawing / target specs to receive sample lead time and FOB/CIF quotation within 24 hours.",
  ]);

  // Footer
  ops.push("0.45 0.45 0.43 rg");
  ops.push(
    `BT /F1 8 Tf 48 36 Td (${escapePdfString(`Generated by AI Foreign Trade Assistant (A4 Booth Agent) | ${params.expoName}`)}) Tj ET`,
  );

  const streamContent = ops.join("\n");
  const streamBytes = Buffer.byteLength(streamContent, "utf8");

  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
    `6 0 obj\n<< /Length ${streamBytes} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const buf = Buffer.from(pdf, "utf8");
  await ensureDir(path.dirname(params.outputPath));
  await fs.writeFile(params.outputPath, buf);

  return {
    filePath: params.outputPath,
    byteLength: buf.byteLength,
    matchedProducts,
  };
}

/**
 * Generates a natural 2-3 sentence (<=260 chars) conversational WhatsApp follow-up script
 * in the buyer's native language + canonical https://wa.me/<digits>?text=... link (VDGS9D6Q §4.1).
 */
export function buildBoothWhatsappScript(params: {
  buyerName: string;
  buyerCompany: string;
  expoName: string;
  language: string;
  supplierName: string;
  topProduct?: string;
  whatsappE164?: string;
}): { script: string; whatsappLink?: string } {
  const firstName = (params.buyerName || "").trim().split(/\s+/)[0] || "there";
  const prod = params.topProduct || "our OEM product lineup";
  const lang = (params.language || "en").toLowerCase();

  let script: string;
  if (lang.startsWith("de")) {
    script = `Hallo ${firstName}, danke fuer das Gespraech auf der ${params.expoName} (${params.supplierName}). Ich habe die passende Kurzuebersicht zu ${prod} fuer ${params.buyerCompany} vorbereitet. Darf ich Ihnen das PDF hier direkt senden?`;
  } else if (lang.startsWith("fr")) {
    script = `Bonjour ${firstName}, ravi de notre echange a ${params.expoName} (${params.supplierName}). J'ai prepare la fiche PDF sur ${prod} pour ${params.buyerCompany}. Puis-je vous l'envoyer ici?`;
  } else if (lang.startsWith("es")) {
    script = `Hola ${firstName}, un gusto saludarle en ${params.expoName} (${params.supplierName}). Prepare el resumen tecnico PDF de ${prod} para ${params.buyerCompany}. Se lo puedo compartir por aqui?`;
  } else if (lang.startsWith("zh")) {
    script = `${firstName}您好，刚刚在${params.expoName}很高兴与您交流（${params.supplierName}）。我已按${params.buyerCompany}的需求整理好${prod}定制介绍书，方便直接发您参考吗？`;
  } else {
    script = `Hi ${firstName}, great meeting you at ${params.expoName} (${params.supplierName}). I put together a quick 1-page spec PDF on ${prod} tailored for ${params.buyerCompany}. Mind if I send it over here?`;
  }

  if (script.length > 260) {
    script = `${script.slice(0, 257)}...`;
  }

  return {
    script,
    whatsappLink: buildWhatsappLink(params.whatsappE164, script),
  };
}
