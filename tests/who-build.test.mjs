import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyWho2019 } from "../scripts/who-2019.mjs";

const root = new URL("../", import.meta.url);
const plan = JSON.parse(readFileSync(new URL("data/who-2019-overlay.json", root), "utf8"));
const csv = new URL(plan.base.file, root);
const csvBefore = readFileSync(csv);
function build(args = []) {
  execFileSync(process.execPath, ["scripts/build.mjs", ...args], { cwd: root });
  const html = readFileSync(new URL("dist/index.html", root), "utf8");
  // The one-line JSON literal ends just before the app's IIFE in both index templates.
  const record = html.match(/const DATA = (\[.*?\]);\s*\(\(\) =>/u);
  assert.ok(record, "root page should inline its index data");
  return JSON.parse(record[1]);
}
test("the real root build applies the audited changes, preserves the source and supports --original", () => {
  const merged = build();
  try {
    // WHO V3 rows 5, 39 and 45 underline the new subterms. Row 4 only revises the lead term.
    const dated = merged.filter(row => row.who?.action === "append" &&
      ["cumulative:2:5", "cumulative:2:39", "cumulative:2:45"].includes(row.who.source));
    assert.equal(dated.length, plan.operations.filter(op => op.op === "append" &&
      ["cumulative:2:5", "cumulative:2:39", "cumulative:2:45"].includes(op.source)).length + 38);
    assert.ok(dated.every(row => row.who.date === "2019-01"));
    const aspiration = merged.filter(row => row.who?.action === "append" && row.who.source === "cumulative:2:4");
    assert.equal(aspiration.length, 6);
    assert.equal(aspiration[0].who.date, "2016-01");
    assert.ok(aspiration.slice(1).every(row => !row.who.date));
    const original = build(["--original"]);
    assert.equal(original.length, plan.counts.original);
    for (const rows of [original, merged]) {
      const riders=rows.filter(r=>r.name_en.includes("being ridden"));
      assert.equal(riders.length,23);
      for (const r of riders) {
        assert.ok(r.name_zh.includes(r.name_en.includes("not being ridden") ? "无人骑乘" : "有人骑乘"));
        assert.doesNotMatch(r.name_zh,/驱赶/u);
      }
    }
    // Printed p1504 and p1547: right-column bleed and 一 mistaken for a dash.
    for (const rows of [original, merged]) {
      // Chinese p. 1535 prints the cable car under passenger car. Correct the
      // hierarchy using the p. 1534 entry and WHO 2016, and retain both print witnesses.
      const cableCars = rows.filter(r => r.name_en === "cable car (on rails)" && r.code === "V82.9");
      assert.deepEqual(cableCars.map(r => [r.page, r.level]), [[1542, 3], [1543, 3]]);
      const [direct, repeated] = cableCars;
      assert.equal(rows[direct.parent].name_en, "occupant (of)");
      assert.equal(repeated.parent, direct.parent);
      for (const cable of cableCars) {
        assert.deepEqual(cable.children.map(i => [rows[i].name_en, rows[i].code, rows[i].level, rows[i].parent]),
          [["not on rails", "V98", cable.level + 1, cable.index]]);
      }
      assert(rows.some(r => r.page === 1543 && r.parent === direct.parent && r.name_zh === "人力车-另见意外事故，运输，骑脚踏车人员"));
      // Printed pp1536, 1542 and 1544: code fragments are not labels, and Y20 spans two lines.
      for (const [page, level, zh, en, code] of [
        [1544, 2, "工业车辆(非交通性)", "industrial vehicle (nontraffic)", "V83.9"],
        [1550, 4, "小汽车、轻型货车或篷车", "car, pick-up truck or van", "V63"],
        [1552, 1, "描述为不能确定是意外还是故意造成的", "stated as undetermined whether accidentally or purposely inflicted", "Y20"],
      ]) {
        const matches = rows.filter(row => row.page === page && row.level === level && row.code === code && row.name_zh === zh && row.name_en === en);
        assert.equal(matches.length, 1, code);
        assert.equal(matches[0].who, undefined);
      }
      const cut = rows.filter(row => row.page === 1512 && row.name_en.startsWith("Cut, cutting"));
      assert.equal(cut.length, 1);
      assert.equal(cut[0].name_zh, "切割(身体任何部位)(意外的)(被)(另见接触,与,被物体或机器)");
      assert.equal(cut[0].code, rows === original ? "W49" : "W26.9");
      const carbon = rows.filter(row => row.page === 1555 && row.level === 1 && row.name_en.startsWith("carbon monoxide"));
      assert.equal(carbon.length, 1);
      assert.equal(carbon[0].name_zh, rows === original ? "一氧化碳" : "一氧化碳NEC");
      assert.equal(carbon[0].code, rows === original ? "" : "X47.4");
      if (rows === merged) {
        assert.equal(carbon[0].who.previous.name_zh, "一氧化碳");
        assert.equal(carbon[0].who.date, "2019-01");
      }
    }
    assert.ok(original.every(row => !row.who));
    const added = merged.filter(row => row.who?.action === "append");
    assert.equal(added.length, 84);
    assert.ok(added.every(row => row.confidence === null));
    const nonAppended = merged.filter(row => row.who?.action !== "append" && !row.editionOnly);
    const moved = new Set([0.9716626405715942, 0.9526557922363281, 0.9774422645568848, 0.9096864461898804]);
    for (const src of [original,nonAppended]) assert.equal(src.filter(r=>moved.has(r.confidence)).length,4);
    const stable = src => src.filter(r=>!moved.has(r.confidence)).map(r=>r.confidence);
    assert.deepEqual(stable(nonAppended),stable(original));
    assert.equal(merged.filter(row => row.editionOnly).length, 1);
    assert.equal(merged.length, plan.counts.active + plan.counts.retired + 1);
    assert.equal(merged.filter(row => row.who?.action === "delete").length, plan.counts.retired);
    assert.ok(merged.some(row => row.who?.action === "append" && row.page === null && row.who.date));
    for (const op of plan.operations.filter(op => op.op !== "append")) {
      const expectedAction = op.op === "remove" ? "delete" : "revise";
      const before = original[op.row_index];
      assert.ok(merged.some(row => row.who?.action === expectedAction && row.who.source === op.source &&
        row.page === before.page && row.level === before.level && row.who.date === op.date));
    }
    assert.deepEqual(readFileSync(csv), csvBefore);
  } finally { build(); }
});
test("the overlay rejects unaudited source bytes", () => {
  assert.throws(() => applyWho2019([], "different bytes", plan, plan.section), /audited input/);
});

test("a truncated amendment list cannot pass on unchanged active/retired totals", () => {
  const { operations, ...rest } = plan;
  const replace = operations.findIndex(op => op.op === "replace");
  const truncated = { ...rest, operations: operations.filter((_, i) => i !== replace) };
  const rows = Array.from({ length: plan.counts.original }, () => ({}));
  assert.throws(() => applyWho2019(rows, csvBefore.toString("utf8"), truncated, plan.section), /operation count mismatch/);
});

test("a measured confidence of zero is distinct from a missing score", () => {
  const dir = mkdtempSync(join(tmpdir(), "external-confidence-"));
  try {
    for (const name of ["template", "target_page_1541.jpg"]) {
      cpSync(new URL(name, root), join(dir, name), { recursive: true });
    }
    mkdirSync(join(dir, "data"));
    for (const file of ["index-rules.json", "edition-notes.json"])
      cpSync(new URL("data/" + file, root), join(dir, "data", file));
    writeFileSync(join(dir, "data/reference-rules.json"), "[]");
    writeFileSync(join(dir, "data/eindex.csv"),
      "image_page,level,chinese,english,code,confidence\n1467,0,甲,A,W94,0\n1467,0,乙,B,W94,\n");
    execFileSync(process.execPath, [new URL("scripts/build.mjs", root).pathname, "--original"], { cwd: dir });
    const html = readFileSync(join(dir, "dist/index.html"), "utf8");
    const rows = JSON.parse(html.match(/const DATA = (\[.*?\]);\s*\(\(\) =>/u)[1]);
    assert.deepEqual(rows.map(row => row.confidence), [0, null]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
