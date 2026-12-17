import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const html = readFileSync(new URL("../dist/index.html", import.meta.url), "utf8");
const rows = JSON.parse(html.match(/const DATA = (\[.*?\]);\s*\(\(\) =>/u)[1]);
function row(page, name, code) {
  const hits = rows.filter(r => r.page === page && r.name_en === name && (code === undefined || r.code === code));
  assert.equal(hits.length, 1, `${page} / ${name} / ${code}`);
  return hits[0];
}

test("source lines retain the verified order, codes and real ancestry", () => {
  const police = row(1478, "by law-enforcement agent, police (on duty)", "Y35.6");
  assert.equal(row(1478, "blunt object", "Y35.3").parent, police.index);
  const scissors = row(1499, "scissors", "W27");
  assert(scissors.children.length >= 2);
  assert(scissors.children.every(i => i > scissors.index && rows[i].parent === scissors.index));
  const driver = row(1546, "driver", "V29.4");
  assert.equal(rows[driver.parent].code, "V29.6");
  assert(row(1546, "pedal cycle", "V21"));
});

test("stray punctuation and the range correction do not alter the code field", () => {
  assert.equal(row(1469, "ignition of highly flammable material", "X04").name_zh, "高度易燃物质着火");
  assert(rows.some(r => r.page === 1489 && r.code === "Y88.1" && r.name_zh.includes("Y60-Y69")));
  assert(!rows.some(r => r.page === 1489 && r.code === "Y88.1" && r.name_zh.includes("Y60-T69")));
});

test("printed pedestrian continuation restores intermediate ancestry and verified text", () => {
  const pedestrian = row(1510, "pedestrian (conveyance)", "W51");
  const and = rows.find(r => r.page === 1511 && r.name_en === "and" && r.parent === pedestrian.index);
  assert.ok(and);
  assert.deepEqual(and.children.map(i => rows[i].code), ["W52", "W22"]);
  assert.equal(rows[and.children[0]].name_en, "crowd or human stampede (with fall)");
  assert.equal(rows[rows[and.children[1]].children[0]].code, "W18");
  assert(rows.some(r => r.page === 1477 && r.code === "Y60.9" && r.name_zh.startsWith("穿孔，在医疗和手术治疗期间的意外[医疗]事故")));
  assert(rows.some(r => r.page === 1553 && r.name_zh === "描述为" && r.name_en === "stated as"));
  assert(rows.some(r => r.page === 1553 && r.code === "W80" && r.name_zh === "粘液(吸入)，非新生儿"));
});

test("printed Fall rows retain paired English, code, and parent (1548 / PDF 1556)", () => {
  const fall = row(1556, "Fall", "");
  for (const [zh, en, code] of [
    ["泥土(伴有窒息(被压迫))(另见泥土坠落)", "earth (with asphyxia or suffocation (by pressure)) (see also Earth falling)", "W77"],
    ["石头", "stone", "W20"],
    ["树(闪电引起的)", "tree (caused by lightning)", "W20"],
    ["物体(另见击中被，物体，坠落)", "object (see also Struck by, object, falling)", "W20"],
    ["岩石", "rock", "W20"],
  ]) {
    const record = row(1556, en, code);
    assert.equal(record.name_zh, zh);
    assert.equal(record.parent, fall.index);
  }
});

test("incline and ramp fall wording retains the printed qualifier", () => {
  const record = row(1481, "incline, ramp (involving ice or snow)", "W10");
  assert.equal(record.name_zh, "斜坡、斜道(涉及冰或雪)");
  assert.equal(record.level, 2);
});

test("restored machinery and submersion entries retain their parent and sibling order", () => {
  for (const [page, name, code, parent, before, after] of [
    [1501, "machinery", "X17", "heat, hot NEC", "kettle", "household appliance NEC"],
    [1522, "submersion", "Y21", "undetermined whether accidentally or purposely inflicted (by)", "explosive(s) (missile)", "puncture, stab (any part of body)"],
  ]) {
    const item = row(page, name, code);
    assert.equal(rows[item.parent].name_en, parent);
    assert.equal(rows[item.index - 1].name_en, before);
    assert.equal(rows[item.index + 1].name_en, after);
  }
});
