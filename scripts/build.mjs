import { applyRiderTranslations } from "./rider-translations.mjs";
import { applyWho2019 } from "./who-2019.mjs";
import fs from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const original = process.argv.includes("--original");
const overlayPath = path.join(root, "data", "who-2019-overlay.json");
const csvPath = path.join(root, "data", "eindex.csv");
const templatePath = path.join(root, "template", "index.template.html");
const outputDir = path.join(root, "dist");
const outputPath = path.join(outputDir, "index.html");
const referenceImage = path.join(root, "target_page_1541.jpg");
const PLACEHOLDER = "__EINDEX_DATA__";
const REQUIRED_HEADERS = ["image_page", "level", "chinese", "english", "code", "confidence"];

function parseCsv(text) {
  const rows = [], errors = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ""; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (quoted) errors.push("CSV 存在未闭合引号");
  if (field || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  if (!rows.length) throw new Error("CSV 为空");
  const headers = rows.shift().map((v, i) => i === 0 ? v.replace(/^\uFEFF/, "") : v);
  const missing = REQUIRED_HEADERS.filter(h => !headers.includes(h));
  if (missing.length) throw new Error(`CSV 缺少字段：${missing.join(", ")}`);
  const data = rows.filter(r => r.some(Boolean)).map((r, i) => {
    if (r.length !== headers.length) errors.push(`第 ${i + 2} 行列数为 ${r.length}，应为 ${headers.length}`);
    return Object.fromEntries(headers.map((h, j) => [h, (r[j] ?? "").trim()]));
  });
  if (errors.length) throw new Error(errors.slice(0, 10).join("；"));
  return data;
}

function number(value, field, rowNumber, { integer = false, required = false, min = -Infinity, max = Infinity } = {}) {
  if (!required && (value === "" || value == null)) return null;
  const result = Number(value);
  if (!Number.isFinite(result) || (integer && !Number.isInteger(result)) || result < min || result > max) {
    throw new Error(`第 ${rowNumber} 行 ${field} 无效：${value}`);
  }
  return result;
}

function normalize(rows) {
  return rows.map((r, i) => ({
    index: i,
    page: r.image_page === null ? null : number(r.image_page, "image_page", i + 2, { integer: true, required: true, min: 1 }),
    level: number(r.level, "level", i + 2, { integer: true, required: true, min: 0, max: 10 }),
    name_zh: r.chinese, name_en: r.english, code: r.code,
    confidence: number(r.confidence, "confidence", i + 2, { min: 0, max: 1 }),
    parent: null, children: [],
    ...(r.who ? { who: r.who } : {}),
    ...(r.editionOnly ? { editionOnly: true } : {}),
    ...(r.editionPrior ? { editionPrior: r.editionPrior } : {}),
  }));
}

function hierarchy(records) {
  const last = new Map();
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (record.level > 0 && !last.has(record.level - 1)) {
      throw new Error(`第 ${i + 2} 行 level=${record.level} 缺少直接父级 level=${record.level - 1}`);
    }
    if (record.level > 0) {
      record.parent = last.get(record.level - 1);
      records[record.parent].children.push(i);
    }
    last.set(record.level, i);
    for (const level of last.keys()) if (level > record.level) last.delete(level);
  }
  return records;
}

// Display-only corrections for translation errors in the printed bilingual index.
function applyChineseDisplayCorrections(records) {
  for (const row of records) {
    const parent = records[row.parent];
    const root = records[parent?.parent];
    // WHO Vol. 3, Contact > with: "plane" is a hand tool (W27);
    // "overhead plane" is also indexed as its machinery child (W31).
    if (root?.name_en === "Contact (accidental)" && parent?.name_en === "with" && row.level === 2) {
      if (row.page === 1498 && row.code === "W27" && row.name_zh === "飞机(金属)(木制)" &&
          row.name_en === "plane (metal) (wood)") {
        row.display_zh = "刨子(金属)(木制)";
        for (const i of row.children) {
          const child = records[i];
          if (child.page === 1498 && child.code === "W31" && child.name_en === "overhead" &&
              child.name_zh === "在空中") child.display_zh = "上置式";
        }
      }
      if (row.page === 1503 && row.code === "W31" && row.name_zh === "在空中的飞机" &&
          row.name_en === "overhead plane") row.display_zh = "上置式刨机";
    }
    if (row.page === 1469 && row.level === 2 && row.code === "X01" &&
        row.name_zh === "地雷(无控制的)" && row.name_en === "mine (uncontrolled)" &&
        parent?.name_en.startsWith("fire (accidental)") && root?.name_en === "Exposure (to)") {
      row.display_zh = "矿井(无控制的)";
    }
    if (row.page === 1468 && row.level === 2 && row.code === "W22" &&
        row.name_zh === "地毯、勒马绳、街头的边石、旅行毯或(小)物体(另见撞在...上,物体)" &&
        row.name_en === "carpet, curb, kerb, rug or (small) object (see also Striking against, object)" &&
        parent?.name_en === "over" && root?.name_en === "Stumbling, Tripping") {
      row.display_zh = row.name_zh.replace("勒马绳、街头的边石", "路缘石");
    }
  }
}
// Printed Chinese p. 1522 leaves reservoir uncoded. WHO English fifth
// edition (2016), p. 685, prints W73 under the same drowning/in branch.
// This edition supplement is not a dated WHO amendment.
function supplementFifthEdition(records) {
  for (const row of records) {
    const parent = records[row.parent];
    const root = records[parent?.parent];
    if (row.page === 1497 && row.level === 2 && row.name_en === "bayonet (see also Bayonet wound)" &&
        parent?.name_en === "with" && root?.name_en.startsWith("Contact (accidental)") &&
        row.who?.date === "2016-01" && row.code === "W26.0") {
      row.editionSupplement = "bayonet-fifth-edition";
    }
    if (!row.who && row.name_en === "anesthetic gas in operating theatre" && row.code === "W40" &&
        ((row.page === 1471 && row.name_zh === "产生舞台效果的麻醉气体") ||
         (row.page === 1552 && row.name_zh === "麻醉性气体，操纵舞台效果的"))) {
      row.display_zh = "手术室内的麻醉气体";
    }
    if (!row.who && row.page === 1537 && row.level === 1 && row.name_en === "vehicle NEC" &&
        row.code === "V89.3" && parent?.name_en.startsWith("Accident (to)")) {
      row.code = "V89.9";
      row.editionSupplement = "vehicle-fifth-edition";
    }
    if (!row.who && row.page === 1543 && row.level === 3 && row.name_en.startsWith("rickshaw – see also Accident") &&
        row.code === "V09.9" && parent?.name_en === "occupant (of)") {
      row.code = "";
      row.editionSupplement = "rickshaw-fifth-edition";
    }
    if (row.page === 1498 && row.name_zh === "海蛰" && row.name_en === "jellyfish" && row.code === "X26") row.display_zh = "海蜇";
    if (row.page === 1499 && row.name_zh === "机动压力，金属" && row.name_en === "power press, metal" && row.code === "W31") row.display_zh = "金属加工用动力压力机";
    if (row.page === 1499 && row.name_zh === "推进器" && row.name_en === "prime mover" && row.code === "W31") row.display_zh = "原动机";
    if (row.page === 1502 && row.name_zh === "食物" && row.name_en === "meat" && row.code === "") row.display_zh = "肉类";
    if (row.page === 1500 && row.name_zh === "空气轮机" && row.name_en === "gas turbine" && row.code === "W31") row.display_zh = "燃气轮机";
    if (row.page === 1500 && row.name_zh === "喷沙机" && row.name_en === "sander" && row.code === "W29") row.display_zh = "砂光机";
    if (row.code === "W93" && row.page === 1503 && row.name_en === "liquefied gas, liquid air, hydrogen, nitrogen") {
      row.display_zh = "液化气体、液态空气、氢、氮";
    }
    if (row.code === "W93" && row.page === 1527 && row.name_en === "liquid air, hydrogen, nitrogen") {
      row.display_zh = "液态空气、氢、氮";
    }
    if (!row.who && row.page === 1531 && row.level === 1 && row.code === "X29" &&
        row.name_en === "venomous (see also Contact, with, by type of bite)" && parent?.name_en === "Bite, bitten by") {
      row.editionSupplement = "venomous-bite-fifth-edition";
    }
    if (!row.who && row.page === 1530 && row.level === 2 && row.name_zh === "水库" &&
        row.name_en === "reservoir" && row.code === "" &&
        parent?.page === 1530 && parent.name_en === "in" &&
        root?.page === 1529 && root.name_en === "Drowning (accidental)") {
      row.code = "W73";
      row.editionSupplement = "reservoir-fifth-edition";
    }
  }
}

function inline(value) { return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029"); }
const [csvText, template] = await Promise.all([fs.readFile(csvPath, "utf8"), fs.readFile(templatePath, "utf8")]);
if (!template.includes(PLACEHOLDER)) throw new Error(`模板缺少 ${PLACEHOLDER}`);
const parsed = parseCsv(csvText);
const rows = original ? parsed : applyWho2019(parsed, csvText, JSON.parse(await fs.readFile(overlayPath, "utf8")), "external");
// Explicitly undated discrepancies between the bilingual book and WHO fifth edition.
function applyFifthEditionStructure(rows) {
  // Four source lines were moved by a previous WHO-driven ordering pass.
  // Restore their printed locations in the CSV and apply only to the fifth-edition view.
  const placeBefore = (page, identity, anchor) => {
    const from = rows.findIndex(r => r.image_page === page && r.confidence === identity);
    if (from < 0) throw new Error("Missing printed row: " + identity);
    const [row] = rows.splice(from, 1);
    const to = rows.findIndex(r => r.image_page === page && r.confidence === anchor);
    if (to < 0) throw new Error("Missing fifth-edition anchor: " + anchor);
    rows.splice(to, 0, row);
  };
  placeBefore("1500", "0.9716626405715942", "0.9897661805152893");
  placeBefore("1514", "0.9526557922363281", "0.9838873147964478");
  placeBefore("1524", "0.9774422645568848", "0.9435755014419556");
  placeBefore("1558", "0.9096864461898804", "0.9755749702453613");
  const place = rows.findIndex(r => r.image_page === "1527" && r.level === "2" && r.english === "place (see also Heat)" && r.code === "X30");
  if (place < 1 || rows[place-1].english !== "heat (excessive) (see also Heat)" ||
      rows[place+1].english !== "weather" || rows[place+1].code !== "X30") throw new Error("Unmatched hot/place/weather source");
  rows.splice(place, 0, { image_page: null, level: 1, chinese: "热的", english: "hot", code: "", confidence: null, editionOnly: true });
  const food = rows.findIndex(r => r.image_page === "1533" && r.confidence === "0.9465116858482361" && r.level === "4" && r.english === "food" && r.code === "W79");
  if (food < 3 || rows[food-3].english !== "trachea" || rows[food-2].english !== "causing suffocation NEC" ||
      rows[food-1].english !== "vomitus") throw new Error("Unmatched trachea source");
  rows[food] = { ...rows[food], level: 3 };
  for (const r of rows) {
    const originalEn = r.english, originalZh = r.chinese;
    // Chinese printed p1534 says "tique"; WHO fifth p668 spells "téléférique".
    if (r.image_page === "1542" && r.confidence === "0.9587429165840149" && r.english === "tique" && r.code === "V98") r.english = "téléférique";
    if (r.image_page === "1489" && r.code === "Y88.1" && r.english.includes("Y60–Y69") && r.chinese.includes("Y60-T69")) {
      r.chinese = r.chinese.replace("Y60-T69", "Y60-Y69");
    }
    if (r.image_page === "1550" && r.code === "Y90.0" && r.english === "20mg/100ml") r.english = "under 20mg/100ml";
    if (r.image_page === "1550" && r.code === "Y90.8" && r.english === "240 mg/100ml") r.english = "240mg/100ml or more";
    if (r.chinese !== originalZh || r.english !== originalEn) r.editionPrior = {
      ...(r.chinese !== originalZh ? {name_zh: originalZh} : {}),
      ...(r.english !== originalEn ? {name_en: originalEn} : {}),
    };
  }
}
if (!original) applyFifthEditionStructure(rows);
const data = hierarchy(normalize(rows));
applyChineseDisplayCorrections(data);
if (!original) {
  const old = data.map(r => [r.display_zh || r.name_zh, r.code]);
  supplementFifthEdition(data); applyRiderTranslations(data);
  for (const [i, row] of data.entries()) {
    const [name_zh, code] = old[i];
    if ((row.display_zh || row.name_zh) !== name_zh || row.code !== code) {
      row.editionPrior = {...row.editionPrior,
        ...((row.display_zh || row.name_zh) !== name_zh ? {name_zh} : {}),
        ...(row.code !== code ? {code} : {}),
      };
    }
  }
}
const output = template.replace(PLACEHOLDER, inline(data));
const requiredTemplateMarkers = ["/api/feedback", "data-feedback-position", "locateReferenceTarget", "renderReferenceLinks"];
const missingTemplateMarkers = requiredTemplateMarkers.filter(marker => !output.includes(marker));
if (missingTemplateMarkers.length) {
  throw new Error(`模板缺少反馈或交叉索引功能：${missingTemplateMarkers.join(", ")}`);
}
await fs.mkdir(outputDir, { recursive: true });
await fs.writeFile(outputPath, output, "utf8");
await fs.copyFile(referenceImage, path.join(outputDir, "target_page_1541.jpg"));
const stat = await fs.stat(outputPath);
console.log(`Built ${data.length} records -> ${outputPath}`);
console.log(`Output size: ${(stat.size / 1024 / 1024).toFixed(2)} MiB`);
