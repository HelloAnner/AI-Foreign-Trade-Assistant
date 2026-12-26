#!/usr/bin/env python3
"""
Generate 30 realistic, skewed, exhibition-lit, desensitized multilingual business card JPGs
for D3.4 end-to-end multimodal vision verification & D6/D7 high-DPI screen-recording demos.

Includes:
- 2 cards matching real D2 B-tier customers (bernd-armaturenbau.de, ewe-armaturen.de)
  to verify 100% accurate automatic domain merge & B->A (+15) monotonic upgrade.
- 28 realistic multilingual cards across EN/DE/FR/ES/IT/JA/KO/NL/TR/PT/AR (11 languages).
- 5 cards omitting printed website URL to verify Tier-1 email-domain auto-completion.
- Diverse tabletop textures, exhibition glare gradients, realistic rotation (-14° to +14°),
  drop shadows, and multi-column/dark/light card layouts.
"""

from __future__ import annotations

import json
import math
import os
import random
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT_DIR = Path(__file__).resolve().parents[1] / "docs" / "assets" / "expo-cards-30"
OUT_DIR.mkdir(parents=True, exist_ok=True)

CARDS = [
    # --- 2 D2 Existing B-tier Customer Merge Cards (B -> A +15 Upgrade Verification) ---
    {
        "id": "card_01",
        "fileName": "01-bernd-armaturenbau-de-skew.jpg",
        "fullName": "Stefan Bernd",
        "title": "Technical Procurement Director",
        "company": "Bernd Armaturenbau GmbH",
        "email": "s.bernd@bernd-armaturenbau.de",
        "phone": "+49 231 5584 210",
        "website": "www.bernd-armaturenbau.de",
        "countryCode": "DE",
        "language": "de",
        "address": "Industriestraße 18, 44147 Dortmund, Germany",
        "boothNo": "Hall 5 · B14",
        "d2ExistingDomain": "bernd-armaturenbau.de",
        "theme": "industrial_white",
        "angle": -9.5,
        "glare": 0.14,
        "bg": "wood",
    },
    {
        "id": "card_02",
        "fileName": "02-ewe-armaturen-de-skew.jpg",
        "fullName": "Sabine Hoffmann",
        "title": "Head of Global Sourcing",
        "company": "EWE-Armaturen GmbH & Co. KG",
        "email": "s.hoffmann@ewe-armaturen.de",
        "phone": "+49 531 37005 42",
        "website": "https://ewe-armaturen.de",
        "countryCode": "DE",
        "language": "de",
        "address": "Volkmaroder Str. 19, 38104 Braunschweig, Germany",
        "boothNo": "Hall 5 · C08",
        "d2ExistingDomain": "ewe-armaturen.de",
        "theme": "navy_gold",
        "angle": 11.0,
        "glare": 0.16,
        "bg": "slate",
    },
    # --- English (US / GB / CA / AU / SG) ---
    {
        "id": "card_03",
        "fileName": "03-vortex-fluid-us-skew.jpg",
        "fullName": "Marcus Gallagher",
        "title": "VP of Supply Chain & Valves",
        "company": "Vortex Fluid Systems Inc.",
        "email": "m.gallagher@vortexfluidsys.example.com",
        "phone": "+1 713 555 0194",
        "website": "www.vortexfluidsys.example.com",
        "countryCode": "US",
        "language": "en",
        "address": "4820 Westpark Dr, Houston, TX 77027, USA",
        "boothNo": "Hall 4 · A22",
        "theme": "cobalt_split",
        "angle": -7.0,
        "glare": 0.12,
        "bg": "linen",
    },
    {
        "id": "card_04",
        "fileName": "04-kestrel-valves-uk-noweb.jpg",
        "fullName": "Jonathan Thornton",
        "title": "Purchasing Manager",
        "company": "Kestrel Flow Engineering Ltd",
        "email": "j.thornton@kestrelflow.example.co.uk",
        "phone": "+44 121 496 0418",
        "website": "",  # Omitted intentionally to test Tier-1 email-domain backfill
        "countryCode": "GB",
        "language": "en",
        "address": "Unit 7, Aston Industrial Park, Birmingham B6 5RQ, UK",
        "boothNo": "Hall 5 · D19",
        "theme": "minimal_warm",
        "angle": 12.5,
        "glare": 0.15,
        "bg": "wood",
    },
    {
        "id": "card_05",
        "fileName": "05-pacific-process-au-skew.jpg",
        "fullName": "Chloe MacAllister",
        "title": "Senior Procurement Specialist",
        "company": "Pacific Process Controls Pty Ltd",
        "email": "chloe.m@pacificprocess.example.com.au",
        "phone": "+61 2 9012 4480",
        "website": "pacificprocess.example.com.au",
        "countryCode": "AU",
        "language": "en",
        "address": "24 Foundry Rd, Seven Hills NSW 2147, Australia",
        "boothNo": "Hall 6 · E04",
        "theme": "forest_stripe",
        "angle": -13.0,
        "glare": 0.10,
        "bg": "cloth",
    },
    {
        "id": "card_06",
        "fileName": "06-meridian-marine-sg-skew.jpg",
        "fullName": "Raymond Tan",
        "title": "Procurement Director",
        "company": "Meridian Marine & Offshore Pte Ltd",
        "email": "raymond.tan@meridianmarine.example.sg",
        "phone": "+65 6555 8319",
        "website": "www.meridianmarine.example.sg",
        "countryCode": "SG",
        "language": "en",
        "address": "18 Tuas South Link 1, Singapore 636902",
        "boothNo": "Hall 3 · F11",
        "theme": "dark_charcoal",
        "angle": 6.5,
        "glare": 0.18,
        "bg": "slate",
    },
    {
        "id": "card_07",
        "fileName": "07-borealis-piping-ca-skew.jpg",
        "fullName": "Natalie Deschamps",
        "title": "Director of Strategic Sourcing",
        "company": "Borealis Energy Piping Corp.",
        "email": "ndeschamps@borealispiping.example.ca",
        "phone": "+1 403 555 0147",
        "website": "www.borealispiping.example.ca",
        "countryCode": "CA",
        "language": "en",
        "address": "715 5 Ave SW, Calgary, AB T2P 2X6, Canada",
        "boothNo": "Hall 4 · B09",
        "theme": "clay_accent",
        "angle": -5.5,
        "glare": 0.11,
        "bg": "linen",
    },
    {
        "id": "card_08",
        "fileName": "08-summit-epc-us-noweb.jpg",
        "fullName": "David Morales",
        "title": "Lead Valve Buyer",
        "company": "Summit Petrochem EPC LLC",
        "email": "dmorales@summitepc.example.com",
        "phone": "+1 281 555 0172",
        "website": "",  # Tier-1 email-domain backfill
        "countryCode": "US",
        "language": "en",
        "address": "11400 Katy Freeway, Houston, TX 77043, USA",
        "boothNo": "Hall 4 · C31",
        "theme": "industrial_white",
        "angle": 8.5,
        "glare": 0.13,
        "bg": "wood",
    },
    {
        "id": "card_09",
        "fileName": "09-albion-water-uk-skew.jpg",
        "fullName": "Gareth Owen",
        "title": "Category Manager - Valves",
        "company": "Albion Waterworks Supply Ltd",
        "email": "g.owen@albionwater.example.co.uk",
        "phone": "+44 161 496 0883",
        "website": "www.albionwater.example.co.uk",
        "countryCode": "GB",
        "language": "en",
        "address": "Trafford Park Rd, Manchester M17 1AB, UK",
        "boothNo": "Hall 5 · A16",
        "theme": "cobalt_split",
        "angle": -11.5,
        "glare": 0.12,
        "bg": "cloth",
    },
    # --- German (DE / AT / CH) ---
    {
        "id": "card_10",
        "fileName": "10-rhein-fluid-de-skew.jpg",
        "fullName": "Lukas Müller",
        "title": "Einkaufsleiter Industriearmaturen",
        "company": "Rhein-Fluid Armaturentechnik GmbH",
        "email": "l.mueller@rhein-fluid.example.de",
        "phone": "+49 211 9421 800",
        "website": "www.rhein-fluid.example.de",
        "countryCode": "DE",
        "language": "de",
        "address": "Hansaallee 201, 40549 Düsseldorf, Deutschland",
        "boothNo": "Hall 5 · B28",
        "theme": "navy_gold",
        "angle": 9.0,
        "glare": 0.15,
        "bg": "wood",
    },
    {
        "id": "card_11",
        "fileName": "11-schwab-ventil-de-noweb.jpg",
        "fullName": "Katrin Schäfer",
        "title": "Leiterin Strategischer Einkauf",
        "company": "Schwäbische Ventilbau GmbH",
        "email": "k.schaefer@schwaebische-ventil.example.de",
        "phone": "+49 711 8904 312",
        "website": "",  # Tier-1 email-domain backfill
        "countryCode": "DE",
        "language": "de",
        "address": "Neckarstraße 84, 70190 Stuttgart, Deutschland",
        "boothNo": "Hall 5 · D03",
        "theme": "minimal_warm",
        "angle": -8.0,
        "glare": 0.12,
        "bg": "linen",
    },
    {
        "id": "card_12",
        "fileName": "12-alpen-hydraulik-at-skew.jpg",
        "fullName": "Andreas Gruber",
        "title": "Geschäftsführer Einkauf",
        "company": "Alpen Hydraulik & Armaturen GmbH",
        "email": "a.gruber@alpenhydraulik.example.at",
        "phone": "+43 316 8210 55",
        "website": "www.alpenhydraulik.example.at",
        "countryCode": "AT",
        "language": "de",
        "address": "Triester Straße 240, 8055 Graz, Österreich",
        "boothNo": "Hall 5 · E17",
        "theme": "clay_accent",
        "angle": 13.5,
        "glare": 0.14,
        "bg": "slate",
    },
    {
        "id": "card_13",
        "fileName": "13-helvetia-flow-ch-skew.jpg",
        "fullName": "Beatrice Keller",
        "title": "Head of Technical Sourcing",
        "company": "Helvetia Flow Controls AG",
        "email": "b.keller@helvetiaflow.example.ch",
        "phone": "+41 44 580 2910",
        "website": "www.helvetiaflow.example.ch",
        "countryCode": "CH",
        "language": "de",
        "address": "Technoparkstrasse 1, 8005 Zürich, Schweiz",
        "boothNo": "Hall 5 · F02",
        "theme": "industrial_white",
        "angle": -6.0,
        "glare": 0.10,
        "bg": "cloth",
    },
    {
        "id": "card_14",
        "fileName": "14-nordsee-rohr-de-skew.jpg",
        "fullName": "Henrik Brandt",
        "title": "Abteilungsleiter Beschaffung",
        "company": "Nordsee Rohrleitungssysteme GmbH",
        "email": "h.brandt@nordsee-rohr.example.de",
        "phone": "+49 40 7312 640",
        "website": "www.nordsee-rohr.example.de",
        "countryCode": "DE",
        "language": "de",
        "address": "Billbrookdeich 142, 22113 Hamburg, Deutschland",
        "boothNo": "Hall 6 · A11",
        "theme": "forest_stripe",
        "angle": 10.5,
        "glare": 0.16,
        "bg": "wood",
    },
    # --- French (FR / BE) ---
    {
        "id": "card_15",
        "fileName": "15-valves-lyon-fr-skew.jpg",
        "fullName": "François Lefèvre",
        "title": "Directeur des Achats Industriels",
        "company": "Robinetterie Industrielle de Lyon SAS",
        "email": "f.lefevre@robinetterie-lyon.example.fr",
        "phone": "+33 4 72 55 81 20",
        "website": "www.robinetterie-lyon.example.fr",
        "countryCode": "FR",
        "language": "fr",
        "address": "42 Rue de la Technologie, 69100 Villeurbanne, France",
        "boothNo": "Hall 6 · B06",
        "theme": "cobalt_split",
        "angle": -10.0,
        "glare": 0.12,
        "bg": "linen",
    },
    {
        "id": "card_16",
        "fileName": "16-athena-fluides-fr-noweb.jpg",
        "fullName": "Claire Beaumont",
        "title": "Responsable Approvisionnement",
        "company": "Athéna Fluides & Vannes SARL",
        "email": "c.beaumont@athena-fluides.example.fr",
        "phone": "+33 1 48 92 33 17",
        "website": "",  # Tier-1 email-domain backfill
        "countryCode": "FR",
        "language": "fr",
        "address": "15 Avenue des Nations, 93420 Villepinte, France",
        "boothNo": "Hall 6 · C14",
        "theme": "minimal_warm",
        "angle": 7.5,
        "glare": 0.11,
        "bg": "wood",
    },
    {
        "id": "card_17",
        "fileName": "17-antwerp-flow-be-skew.jpg",
        "fullName": "Pieter Peeters",
        "title": "Procurement Lead",
        "company": "Antwerp Process Valves NV",
        "email": "p.peeters@antwerpvalves.example.be",
        "phone": "+32 3 290 4418",
        "website": "www.antwerpvalves.example.be",
        "countryCode": "BE",
        "language": "fr",
        "address": "Noorderlaan 139, 2030 Antwerpen, Belgium",
        "boothNo": "Hall 6 · D09",
        "theme": "dark_charcoal",
        "angle": -12.0,
        "glare": 0.17,
        "bg": "slate",
    },
    # --- Spanish (ES / MX) ---
    {
        "id": "card_18",
        "fileName": "18-iberica-valvulas-es-skew.jpg",
        "fullName": "Carlos Fernández",
        "title": "Director de Compras",
        "company": "Válvulas Industriales Ibérica S.L.",
        "email": "c.fernandez@valvulasiberica.example.es",
        "phone": "+34 94 422 8910",
        "website": "www.valvulasiberica.example.es",
        "countryCode": "ES",
        "language": "es",
        "address": "Pol. Ind. Ugaldeguren 3, 48170 Zamudio, España",
        "boothNo": "Hall 3 · A18",
        "theme": "clay_accent",
        "angle": 8.0,
        "glare": 0.13,
        "bg": "cloth",
    },
    {
        "id": "card_19",
        "fileName": "19-catalunya-fluid-es-skew.jpg",
        "fullName": "Elena Martínez",
        "title": "Jefa de Aprovisionamiento",
        "company": "Catalunya Fluid Control S.A.",
        "email": "e.martinez@catfluid.example.es",
        "phone": "+34 93 381 4520",
        "website": "www.catfluid.example.es",
        "countryCode": "ES",
        "language": "es",
        "address": "Carrer del Metall 12, 08940 Cornellà, España",
        "boothNo": "Hall 3 · B05",
        "theme": "industrial_white",
        "angle": -7.5,
        "glare": 0.11,
        "bg": "linen",
    },
    {
        "id": "card_20",
        "fileName": "20-monterrey-valves-mx-skew.jpg",
        "fullName": "Alejandro Ramírez",
        "title": "Gerente de Compras Internacionales",
        "company": "Sistemas de Flujo Monterrey S.A. de C.V.",
        "email": "a.ramirez@flujomonterrey.example.mx",
        "phone": "+52 81 8340 7721",
        "website": "www.flujomonterrey.example.mx",
        "countryCode": "MX",
        "language": "es",
        "address": "Av. Industrial 450, Apodaca, N.L. 66600, México",
        "boothNo": "Hall 3 · C22",
        "theme": "navy_gold",
        "angle": 11.5,
        "glare": 0.15,
        "bg": "wood",
    },
    # --- Italian (IT) ---
    {
        "id": "card_21",
        "fileName": "21-lombardia-valvole-it-skew.jpg",
        "fullName": "Marco Rossi",
        "title": "Responsabile Acquisti Tecnici",
        "company": "Lombardia Valvole Industriali S.r.l.",
        "email": "m.rossi@lombardiavalvole.example.it",
        "phone": "+39 02 9841 330",
        "website": "www.lombardiavalvole.example.it",
        "countryCode": "IT",
        "language": "it",
        "address": "Via Meccanica 27, 20017 Rho (MI), Italia",
        "boothNo": "Hall 3 · D14",
        "theme": "forest_stripe",
        "angle": -9.0,
        "glare": 0.12,
        "bg": "slate",
    },
    {
        "id": "card_22",
        "fileName": "22-veneto-flow-it-noweb.jpg",
        "fullName": "Giulia Conti",
        "title": "Export & Sourcing Director",
        "company": "Veneto Hydro Systems S.p.A.",
        "email": "g.conti@venetohydro.example.it",
        "phone": "+39 049 870 2195",
        "website": "",  # Tier-1 email-domain backfill
        "countryCode": "IT",
        "language": "it",
        "address": "Corso Stati Uniti 14, 35127 Padova, Italia",
        "boothNo": "Hall 3 · E07",
        "theme": "minimal_warm",
        "angle": 6.0,
        "glare": 0.10,
        "bg": "linen",
    },
    # --- Japanese (JP, Bilingual) ---
    {
        "id": "card_23",
        "fileName": "23-osaka-valve-jp-skew.jpg",
        "fullName": "Kenta Takahashi",
        "nativeName": "高橋 健太",
        "title": "Global Procurement Manager",
        "nativeTitle": "海外購買部 部長",
        "company": "Osaka Precision Valve Co., Ltd.",
        "nativeCompany": "大阪精密バルブ株式会社",
        "email": "k.takahashi@osakavalve.example.jp",
        "phone": "+81 6 6555 2940",
        "website": "www.osakavalve.example.jp",
        "countryCode": "JP",
        "language": "ja",
        "address": "2-4-11 Honmachi, Chuo-ku, Osaka 541-0053, Japan",
        "boothNo": "Hall 2 · A08",
        "theme": "jp_clean",
        "angle": -6.5,
        "glare": 0.11,
        "bg": "wood",
    },
    {
        "id": "card_24",
        "fileName": "24-nagoya-fluid-jp-skew.jpg",
        "fullName": "Haruka Sato",
        "nativeName": "佐藤 遥",
        "title": "Senior Sourcing Engineer",
        "nativeTitle": "調達技術課 課長",
        "company": "Chubu Fluid Engineering Corp.",
        "nativeCompany": "中部流体エンジニアリング株式会社",
        "email": "h.sato@chubufluid.example.jp",
        "phone": "+81 52 555 8812",
        "website": "www.chubufluid.example.jp",
        "countryCode": "JP",
        "language": "ja",
        "address": "3-18-5 Meieki, Nakamura-ku, Nagoya 450-0002, Japan",
        "boothNo": "Hall 2 · B12",
        "theme": "jp_clean",
        "angle": 10.0,
        "glare": 0.13,
        "bg": "cloth",
    },
    # --- Korean (KR, Bilingual) ---
    {
        "id": "card_25",
        "fileName": "25-busan-valve-kr-skew.jpg",
        "fullName": "Min-Soo Kim",
        "nativeName": "김민수",
        "title": "Procurement Team Leader",
        "nativeTitle": "구매팀 팀장",
        "company": "Busan Heavy Valve Industries Co., Ltd.",
        "nativeCompany": "(주)부산중공업밸브",
        "email": "ms.kim@busanvalve.example.kr",
        "phone": "+82 51 740 3319",
        "website": "www.busanvalve.example.kr",
        "countryCode": "KR",
        "language": "ko",
        "address": "48 Noksansandan 382-ro, Gangseo-gu, Busan, Korea",
        "boothNo": "Hall 2 · C04",
        "theme": "kr_modern",
        "angle": -11.0,
        "glare": 0.14,
        "bg": "slate",
    },
    {
        "id": "card_26",
        "fileName": "26-seoul-plant-kr-skew.jpg",
        "fullName": "Ji-Hoon Park",
        "nativeName": "박지훈",
        "title": "EPC Material Sourcing Manager",
        "nativeTitle": "플랜트 자재구매 과장",
        "company": "Hanbit Plant & Piping Inc.",
        "nativeCompany": "한빛플랜트배관(주)",
        "email": "jh.park@hanbitplant.example.kr",
        "phone": "+82 2 555 6190",
        "website": "www.hanbitplant.example.kr",
        "countryCode": "KR",
        "language": "ko",
        "address": "152 Teheran-ro, Gangnam-gu, Seoul 06236, Korea",
        "boothNo": "Hall 2 · D19",
        "theme": "kr_modern",
        "angle": 8.5,
        "glare": 0.12,
        "bg": "linen",
    },
    # --- Dutch (NL) ---
    {
        "id": "card_27",
        "fileName": "27-rotterdam-flow-nl-skew.jpg",
        "fullName": "Willem van der Meer",
        "title": "Inkoopdirecteur / Purchasing Director",
        "company": "Rotterdam Flow & Valve Stockists B.V.",
        "email": "w.vandermeer@rotterdamflow.example.nl",
        "phone": "+31 10 489 7200",
        "website": "www.rotterdamflow.example.nl",
        "countryCode": "NL",
        "language": "nl",
        "address": "Waalhaven Oostzijde 85, 3087 BM Rotterdam, Netherlands",
        "boothNo": "Hall 6 · E21",
        "theme": "cobalt_split",
        "angle": -8.5,
        "glare": 0.13,
        "bg": "wood",
    },
    # --- Turkish (TR) ---
    {
        "id": "card_28",
        "fileName": "28-marmara-vana-tr-skew.jpg",
        "fullName": "Mehmet Kaya",
        "title": "Satın Alma Müdürü",
        "company": "Marmara Endüstriyel Vana A.Ş.",
        "email": "m.kaya@marmaravana.example.tr",
        "phone": "+90 216 593 4180",
        "website": "www.marmaravana.example.tr",
        "countryCode": "TR",
        "language": "tr",
        "address": "Tuzla Organize Sanayi Bölgesi, 34959 İstanbul, Türkiye",
        "boothNo": "Hall 7 · A12",
        "theme": "clay_accent",
        "angle": 12.0,
        "glare": 0.15,
        "bg": "cloth",
    },
    # --- Portuguese (BR) ---
    {
        "id": "card_29",
        "fileName": "29-paulista-valvulas-br-skew.jpg",
        "fullName": "Rafael Oliveira",
        "title": "Diretor de Suprimentos",
        "company": "Paulista Válvulas e Automação Ltda.",
        "email": "r.oliveira@paulistavalvulas.example.br",
        "phone": "+55 11 3290 4815",
        "website": "www.paulistavalvulas.example.br",
        "countryCode": "BR",
        "language": "pt",
        "address": "Av. das Nações Unidas 12901, São Paulo - SP, Brasil",
        "boothNo": "Hall 7 · B08",
        "theme": "forest_stripe",
        "angle": -13.5,
        "glare": 0.14,
        "bg": "wood",
    },
    # --- UAE / Arabic-English Bilingual (AE) ---
    {
        "id": "card_30",
        "fileName": "30-gulf-energy-ae-skew.jpg",
        "fullName": "Tariq Al-Mansoori",
        "nativeName": "طارق المنصوري",
        "title": "VP Procurement - Oil & Gas Valves",
        "company": "Gulf Horizon Energy Equipment LLC",
        "email": "t.almansoori@gulfhorizon.example.ae",
        "phone": "+971 4 881 5920",
        "website": "www.gulfhorizon.example.ae",
        "countryCode": "AE",
        "language": "ar",
        "address": "Jebel Ali Free Zone (JAFZA), Plot S204, Dubai, UAE",
        "boothNo": "Hall 7 · C15",
        "theme": "navy_gold",
        "angle": 7.0,
        "glare": 0.17,
        "bg": "slate",
    },
]

assert len(CARDS) == 30, f"Expected 30 cards, got {len(CARDS)}"


def load_font(paths: list[str], size: int) -> ImageFont.FreeTypeFont:
    for p in paths:
        if os.path.exists(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


LATIN_BOLD = [
    "/System/Library/Fonts/HelveticaNeue.ttc",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
]
LATIN_REG = [
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
]
LATIN_MONO = [
    "/System/Library/Fonts/SFNSMono.ttf",
    "/System/Library/Fonts/Supplemental/Andale Mono.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
]
CJK_JP = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
]
CJK_KR = [
    "/System/Library/Fonts/AppleSDGothicNeo.ttc",
    "/Library/Fonts/Arial Unicode.ttf",
]
ARABIC = [
    "/System/Library/Fonts/GeezaPro.ttc",
    "/System/Library/Fonts/SFArabic.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
]

THEMES = {
    "industrial_white": {
        "bg": (250, 249, 246),
        "accent": (217, 119, 87),
        "ink": (24, 24, 23),
        "muted": (92, 89, 84),
        "bar": "left",
    },
    "navy_gold": {
        "bg": (22, 34, 54),
        "accent": (212, 169, 90),
        "ink": (247, 246, 242),
        "muted": (182, 194, 212),
        "bar": "top",
    },
    "cobalt_split": {
        "bg": (252, 252, 250),
        "accent": (46, 107, 198),
        "ink": (20, 26, 38),
        "muted": (90, 99, 115),
        "bar": "right",
    },
    "minimal_warm": {
        "bg": (244, 239, 230),
        "accent": (150, 82, 54),
        "ink": (28, 25, 23),
        "muted": (102, 95, 86),
        "bar": "top",
    },
    "forest_stripe": {
        "bg": (249, 250, 247),
        "accent": (66, 116, 86),
        "ink": (23, 30, 26),
        "muted": (88, 100, 92),
        "bar": "left",
    },
    "dark_charcoal": {
        "bg": (31, 31, 34),
        "accent": (90, 162, 224),
        "ink": (245, 245, 247),
        "muted": (175, 180, 190),
        "bar": "left",
    },
    "clay_accent": {
        "bg": (253, 251, 248),
        "accent": (196, 98, 66),
        "ink": (26, 24, 22),
        "muted": (98, 92, 86),
        "bar": "bottom",
    },
    "jp_clean": {
        "bg": (252, 252, 251),
        "accent": (184, 58, 58),
        "ink": (22, 22, 22),
        "muted": (94, 94, 94),
        "bar": "left",
    },
    "kr_modern": {
        "bg": (248, 250, 253),
        "accent": (40, 92, 170),
        "ink": (22, 28, 38),
        "muted": (90, 98, 112),
        "bar": "top",
    },
}


def make_tabletop_bg(w: int, h: int, kind: str, rng: random.Random) -> Image.Image:
    base_colors = {
        "wood": (166, 134, 102),
        "slate": (78, 84, 92),
        "linen": (205, 198, 186),
        "cloth": (122, 132, 144),
    }
    r0, g0, b0 = base_colors.get(kind, (175, 168, 158))
    img = Image.new("RGB", (w, h), (r0, g0, b0))
    draw = ImageDraw.Draw(img)
    # Subtle grain/texture lines
    for y in range(0, h, 3):
        delta = rng.randint(-7, 7)
        c = (max(0, min(255, r0 + delta)), max(0, min(255, g0 + delta)), max(0, min(255, b0 + delta)))
        draw.line([(0, y), (w, y)], fill=c, width=2)
    return img.filter(ImageFilter.GaussianBlur(radius=1.0))


def render_card(spec: dict, idx: int) -> Path:
    rng = random.Random(1000 + idx)
    cw, ch = 960, 560
    theme = THEMES[spec["theme"]]

    card = Image.new("RGBA", (cw, ch), (*theme["bg"], 255))
    draw = ImageDraw.Draw(card)

    # Subtle border
    draw.rectangle([0, 0, cw - 1, ch - 1], outline=(180, 175, 168, 180), width=2)

    # Theme accent geometry
    bar = theme["bar"]
    acc = (*theme["accent"], 255)
    if bar == "left":
        draw.rectangle([0, 0, 26, ch], fill=acc)
        lx = 62
    elif bar == "top":
        draw.rectangle([0, 0, cw, 22], fill=acc)
        lx = 54
    elif bar == "right":
        draw.rectangle([cw - 34, 0, cw, ch], fill=acc)
        lx = 54
    else:
        draw.rectangle([0, ch - 22, cw, ch], fill=acc)
        lx = 54

    # Minimal geometric logo mark (top-right)
    logo_x, logo_y = cw - 120, 48
    draw.rounded_rectangle([logo_x, logo_y, logo_x + 56, logo_y + 56], radius=10, outline=acc, width=4)
    draw.ellipse([logo_x + 14, logo_y + 14, logo_x + 42, logo_y + 42], fill=acc)

    # Fonts
    f_comp = load_font(LATIN_BOLD, 30)
    f_name = load_font(LATIN_BOLD, 38)
    f_title = load_font(LATIN_REG, 22)
    f_meta = load_font(LATIN_MONO, 21)
    f_addr = load_font(LATIN_REG, 18)

    native_font = None
    if spec["language"] == "ja":
        native_font = load_font(CJK_JP, 28)
    elif spec["language"] == "ko":
        native_font = load_font(CJK_KR, 28)
    elif spec["language"] == "ar":
        native_font = load_font(ARABIC, 26)

    ink = (*theme["ink"], 255)
    muted = (*theme["muted"], 255)

    # Company header
    y = 52
    draw.text((lx, y), spec["company"], font=f_comp, fill=acc)
    y += 42
    if spec.get("nativeCompany") and native_font:
        draw.text((lx, y), spec["nativeCompany"], font=native_font, fill=muted)
        y += 38

    # Divider
    draw.line([(lx, y + 6), (cw - 140, y + 6)], fill=(*theme["muted"], 95), width=2)
    y += 28

    # Person name & title
    if spec.get("nativeName") and native_font:
        if spec["language"] == "ar":
            draw.text((lx, y), spec["fullName"], font=f_name, fill=ink)
            draw.text((lx + 360, y + 6), spec["nativeName"], font=native_font, fill=muted)
            y += 48
        else:
            draw.text((lx, y), f"{spec['nativeName']}  /  {spec['fullName']}", font=native_font, fill=ink)
            y += 44
    else:
        draw.text((lx, y), spec["fullName"], font=f_name, fill=ink)
        y += 48

    title_line = spec["title"]
    if spec.get("nativeTitle") and native_font:
        f_nt = load_font(CJK_JP if spec["language"] == "ja" else CJK_KR, 20)
        draw.text((lx, y), f"{spec['nativeTitle']} · {title_line}", font=f_nt, fill=muted)
    else:
        draw.text((lx, y), title_line, font=f_title, fill=muted)
    y += 52

    # Contact block (high contrast, realistic B2B layout)
    draw.text((lx, y), f"E: {spec['email']}", font=f_meta, fill=ink)
    y += 34
    draw.text((lx, y), f"T: {spec['phone']}", font=f_meta, fill=ink)
    y += 34
    if spec["website"]:
        draw.text((lx, y), f"W: {spec['website']}", font=f_meta, fill=acc)
        y += 34
    draw.text((lx, y + 6), spec["address"], font=f_addr, fill=muted)

    # Small booth stamp in bottom-right corner
    if spec.get("boothNo"):
        f_booth = load_font(LATIN_MONO, 16)
        draw.text((cw - 210, ch - 56), spec["boothNo"], font=f_booth, fill=muted)

    # Soft exhibition spotlight glare overlay
    glare = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glare)
    gx = rng.randint(int(cw * 0.55), int(cw * 0.85))
    gy = rng.randint(int(ch * 0.10), int(ch * 0.35))
    max_alpha = int(255 * spec.get("glare", 0.12))
    for radius in range(280, 20, -25):
        alpha = int(max_alpha * (1 - radius / 280.0))
        gdraw.ellipse([gx - radius, gy - radius, gx + radius, gy + radius], fill=(255, 252, 240, alpha))
    card = Image.alpha_composite(card, glare)

    # Place rotated card onto exhibition tabletop with soft drop shadow
    canvas_w, canvas_h = 1280, 860
    bg = make_tabletop_bg(canvas_w, canvas_h, spec["bg"], rng).convert("RGBA")

    angle = spec["angle"]
    rotated_card = card.rotate(angle, resample=Image.BICUBIC, expand=True)

    # Drop shadow
    shadow = Image.new("RGBA", rotated_card.size, (0, 0, 0, 0))
    alpha_mask = rotated_card.getchannel("A")
    shadow.paste((18, 16, 14, 105), (0, 0), alpha_mask)
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=14))

    px = (canvas_w - rotated_card.width) // 2 + rng.randint(-18, 18)
    py = (canvas_h - rotated_card.height) // 2 + rng.randint(-14, 14)

    bg.alpha_composite(shadow, (px + 10, py + 14))
    bg.alpha_composite(rotated_card, (px, py))

    out_path = OUT_DIR / spec["fileName"]
    bg.convert("RGB").save(out_path, "JPEG", quality=90, optimize=True)
    return out_path


def main() -> None:
    manifest = []
    for idx, spec in enumerate(CARDS, start=1):
        out_path = render_card(spec, idx)
        manifest.append(
            {
                "index": idx,
                "id": spec["id"],
                "fileName": spec["fileName"],
                "relativePath": f"docs/assets/expo-cards-30/{spec['fileName']}",
                "skewAngleDeg": spec["angle"],
                "d2ExistingDomain": spec.get("d2ExistingDomain"),
                "omitsWebsite": not bool(spec["website"]),
                "groundTruth": {
                    "fullName": spec["fullName"],
                    "title": spec["title"],
                    "company": spec["company"],
                    "email": spec["email"],
                    "phone": spec["phone"],
                    "website": spec["website"],
                    "countryCode": spec["countryCode"],
                    "language": spec["language"],
                    "boothNo": spec.get("boothNo", ""),
                },
                "fileSizeBytes": out_path.stat().st_size,
            }
        )

    gt_path = OUT_DIR / "ground-truth.json"
    gt_path.write_text(json.dumps({"count": len(manifest), "cards": manifest}, ensure_ascii=False, indent=2))
    print(f"Generated {len(manifest)} skewed multilingual business card images in {OUT_DIR}")
    print(f"Ground truth written to {gt_path}")


if __name__ == "__main__":
    main()
