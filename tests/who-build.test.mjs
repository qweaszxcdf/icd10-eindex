import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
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
    const original = build(["--original"]);
    assert.equal(original.length, plan.counts.original);
    assert.ok(original.every(row => !row.who));
    assert.equal(merged.length, plan.counts.active + plan.counts.retired);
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
