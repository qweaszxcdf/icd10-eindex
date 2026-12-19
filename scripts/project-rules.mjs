// Identity paths run from the root to the leaf. Positions belong to one build only.
function resolve(rows, path) {
  if (!Array.isArray(path) || !path.length) throw Error("Missing reference identity");
  let parent = null;
  for (const step of path) {
    const hits = [];
    rows.forEach((row, i) => {
      if (row.parent === parent && row.who?.action !== "delete" &&
          JSON.stringify([row.page, row.level, row.name_zh, row.name_en, row.code]) === JSON.stringify(step))
        hits.push(i);
    });
    if (hits.length !== 1) throw Error("Expected one active reference row: " + JSON.stringify(step));
    parent = hits[0];
  }
  return parent;
}

function addLabels(map, labels, prefix, value) {
  if (!Array.isArray(labels) || !labels.length) throw Error("Missing labels");
  for (const label of labels) {
    if (typeof label !== "string" || !label.trim()) throw Error("Invalid label");
    const key = prefix + label;
    if (map.has(key)) throw Error("Duplicate label: " + key);
    map.set(key, value);
  }
}

export function projectRules(rows, links, index, descriptions, original) {
  const references = [], keys = new Map(), tables = new Map(), notes = [];
  for (const rule of links) {
    const target = resolve(rows, rule.target);
    const source = rule.source === null ? "*" : resolve(rows, rule.source);
    if (target === source) throw Error("Circular reference");
    const phrases = rule.phrases.map(label => label.normalize("NFKC").toLowerCase()
      .replace(/\s*,\s*/gu, ",").replace(/\s+/gu, " ").trim());
    addLabels(keys, phrases, source + ":", target);
    for (const label of rule.phrases) references.push([source, label, target]);
  }
  for (const [labels, url, query] of index.tables) {
    if (!["target_page_1541.jpg", "https://drug-index.pages.dev/"].includes(url) ||
        (query !== undefined && (typeof query !== "string" || !query.trim()))) throw Error("Invalid table destination");
    addLabels(tables, labels, "", query ? url + "?q=" + encodeURIComponent(query) : url);
  }
  const { categories, breaks } = index;
  if (!categories.length || new Set(categories).size !== categories.length ||
      categories.some(code => !/^[vwxy]\d{2}$/u.test(code))) throw Error("Invalid category alias");
  // Only literal word parts enter the highlight expressions.
  for (const pair of breaks) {
    if (!Array.isArray(pair) || pair.length !== 2 ||
        pair.some(word => typeof word !== "string" || !/^[a-z]+(?:-[a-z]+)*$/u.test(word)))
      throw Error("Invalid word break");
  }
  const seen = new Set();
  rows.forEach((row, i) => {
    const key = row.editionSupplement;
    if (!key) return;
    const parts = descriptions[key];
    if (original || seen.has(key) || !Array.isArray(parts) || ![1, 3].includes(parts.length) ||
        parts.some(part => typeof part !== "string" || !part.trim()) ||
        (parts.length === 3 && parts[1] !== row.editionPrior?.code))
      throw Error("Invalid edition note: " + key);
    seen.add(key);
    notes.push([i, parts]);
  });
  if (!original && seen.size !== Object.keys(descriptions).length) throw Error("Unmatched edition note");
  return { pageOffset: 8, references, tables: [...tables], notes, categories, breaks };
}
