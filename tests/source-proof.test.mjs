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
