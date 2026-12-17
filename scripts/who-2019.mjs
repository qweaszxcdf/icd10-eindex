import { createHash } from "node:crypto";

const SECTION = {
  external: {
    name: "english", page: "image_page",
    fields: { chinese: "name_zh", english: "name_en", code: "code" },
  },
  drug: {
    name: "name_en", page: "page",
    fields: Object.fromEntries([
      "name_zh", "name_en", "poisoning_chapter19", "accidental",
      "intentional_self_harm", "undetermined_intent", "treatment_adverse_effect",
    ].map((key) => [key, key])),
  },
};
const str = (value) => String(value ?? "").trim();
const isSource = (value) => /^(?:cumulative|effective2019|matrix):[\d:]+$/.test(value);
const isDate = (value) => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);

function hierarchy(rows, name) {
  const stack = [];
  const ends = Array(rows.length).fill(rows.length);
  const paths = rows.map((row, i) => {
    const level = Number(row.level);
    if (!Number.isInteger(level) || level < 0) throw new Error(`Invalid WHO input level at ${i}`);
    while (stack.length > level) ends[stack.pop()] = i;
    if (stack.length !== level) throw new Error(`Missing WHO input ancestor at ${i}`);
    const path = [...stack.map((j) => str(rows[j][name])), str(row[name])];
    stack.push(i);
    return path;
  });
  return { ends, paths };
}

export function applyWho2019(rows, csvText, manifest, section) {
  if (manifest.format !== "who-v3-overlay-v1" || manifest.section !== section || !SECTION[section]) {
    throw new Error("Unexpected WHO overlay");
  }
  const { name, page, fields } = SECTION[section];
  const sum = createHash("sha256").update(csvText, "utf8").digest("hex");
  if (sum !== manifest.base.sha256 || rows.length !== manifest.counts.original) {
    throw new Error("WHO overlay source CSV differs from audited input");
  }
  const supported = ["append", "remove", "replace"];
  const counts = new Map();
  for (const { op } of manifest.operations) {
    if (!supported.includes(op)) throw new Error(`Unknown WHO operation: ${op}`);
    counts.set(op, (counts.get(op) ?? 0) + 1);
  }
  if (Object.keys(manifest.counts.operations).some((op) => !supported.includes(op)) ||
      supported.some((op) => (counts.get(op) ?? 0) !== (manifest.counts.operations[op] ?? 0))) {
    throw new Error("WHO manifest operation count mismatch");
  }
  const { ends, paths } = hierarchy(rows, name);
  const edits = new Map();
  const appended = new Map();
  const anchor = ({ row_index: i, before, path }) => {
    if (!Number.isInteger(i) || !rows[i] ||
        Object.keys(before).length !== Object.keys(rows[i]).length ||
        Object.entries(before).some(([key, value]) => !Object.hasOwn(rows[i], key) || str(rows[i][key]) !== str(value)) ||
        JSON.stringify(path.map(str)) !== JSON.stringify(paths[i])) {
      throw new Error(`WHO source row or path differs at ${i}`);
    }
    return i;
  };

  for (const op of manifest.operations) {
    if (!isDate(op.date) || !isSource(op.source)) {
      throw new Error("WHO operation lacks provenance");
    }
    const who = { action: "append", date: op.date, source: op.source };
    if (op.op === "append") {
      const parent = op.parent ? anchor(op.parent) : null;
      const end = parent === null ? rows.length : ends[parent];
      const baseLevel = parent === null ? 0 : Number(rows[parent].level) + 1;
      const pack = [op.after_fields, ...(op.descendants || [])];
      if (Number(pack[0].level) !== baseLevel || pack.some((r, i) => r[page] !== null ||
          (i > 0 && Number(r.level) <= baseLevel))) throw new Error("Invalid WHO appended subtree");
      hierarchy(pack.map((r) => ({ ...r, level: Number(r.level) - baseLevel })), name);
      const groups = appended.get(end) || [];
      groups.push({ parent, baseLevel, pack: pack.map((row, i) => ({
        ...row, who: i === 0 || op.dateDescendants === true ? who : { action: "append", source: who.source },
      })) });
      appended.set(end, groups);
      continue;
    }
    const i = anchor(op);
    if (edits.has(i)) throw new Error(`Overlapping WHO edits at ${i}`);
    if (op.op === "remove") {
      if (ends[i] !== i + 1) throw new Error("WHO deletion must have no children");
      edits.set(i, { ...rows[i], who: { ...who, action: "delete" } });
    } else if (op.op === "replace") {
      const previous = {};
      const fieldDates = {};
      for (const [key, value] of Object.entries(op.after_fields)) {
        if (!Object.hasOwn(fields, key)) throw new Error(`Unexpected WHO edited field: ${key}`);
        if (str(rows[i][key]) === str(value)) continue;
        previous[fields[key]] = rows[i][key];
        if (op.fieldDates?.[key]) {
          if (!isDate(op.fieldDates[key])) throw new Error("Invalid WHO field implementation date");
          fieldDates[fields[key]] = op.fieldDates[key];
        }
      }
      if (op.priorSource !== undefined && !isSource(op.priorSource)) {
        throw new Error("Invalid WHO prior source");
      }
      for (const key of Object.keys(op.fieldDates ?? {})) {
        if (!Object.hasOwn(fields, key) || !Object.hasOwn(fieldDates, fields[key])) {
          throw new Error(`WHO implementation date lacks a changed field: ${key}`);
        }
      }
      if (!Object.keys(previous).length) throw new Error(`WHO edit at ${i} changes nothing`);
      edits.set(i, { ...rows[i], ...op.after_fields, who: {
        ...who, action: "revise", previous,
        ...(Object.keys(fieldDates).length ? { fieldDates, priorSource: op.priorSource } : {}),
      } });
    } else {
      throw new Error(`Unknown WHO operation: ${op.op}`);
    }
  }

  const output = [];
  for (let i = 0; i <= rows.length; i += 1) {
    for (const group of (appended.get(i) || []).sort((a, b) => b.baseLevel - a.baseLevel)) {
      if (edits.get(group.parent)?.who.action === "delete") throw new Error("Cannot append to a retired parent");
      output.push(...group.pack);
    }
    if (i < rows.length) output.push(edits.get(i) || rows[i]);
  }
  hierarchy(output, name);
  const retired = output.filter((row) => row.who?.action === "delete").length;
  if (retired !== manifest.counts.retired || output.length - retired !== manifest.counts.active) {
    throw new Error("WHO projection count mismatch");
  }
  return output;
}
