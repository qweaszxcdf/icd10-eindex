import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const entry = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
const script = entry.match(/<script>\s*([\s\S]+?)<\/script>/u)[1];

function open(query = "", inline = script, url = "https://index.invalid/?" + new URLSearchParams({ q: query })) {
  const elements = new Map();
  const el = (id) => elements.get(id) ?? elements.set(id, {
    value: "", style: {}, focus() {}, addEventListener(name, listener) { this[name] = listener; },
  }).get(id);
  const context = {
    document: { getElementById: el }, URL, URLSearchParams, console,
    location: new URL(url), scrollTo() {},
  };
  const history = { pushState(_state, _title, href) {
    context.location = new URL(href);
    context.window.location = context.location;
  } };
  context.history = history;
  context.window = { location: context.location, history, scrollTo() {}, addEventListener() {} };
  runInNewContext(inline, context);
  return {
    html: () => el("results").innerHTML,
    count: () => el("meta").textContent,
    url: () => new URL(context.location.href),
    click(position, attr) {
      const key = attr === "data-pos" ? "pos" : "focusPosition";
      el("results").click({ target: {
        closest(selector) { return selector === "[" + attr + "]" ? { dataset: { [key]: String(position) } } : null; },
      } });
    },
  };
}

test("external auto search distinguishes assigned codes from mentions and puts current exact first", () => {
  assert.equal(open("Ｘ１８").html(), open("X18").html());
  const result = open("X18").html();
  assert.match(result.split("</article>", 1)[0], /title="在 ICD-10 类目表中打开 X18"/u);
  assert.match(result, /who-historical-code" href="[^"]*code=X18"/u);
  const assigned = open("X60").html();
  assert.doesNotMatch(assigned, /title="在 ICD-10 类目表中打开 Y87\.0"/u);
  assert.match(assigned, /未找到匹配词条/u); // The index has X60 only as a reference inside a name.
  assert.equal(open("暴风雨（自然灾害）（雪）").count(), open("暴风雨(自然灾害)(雪)").count());
  assert.match(open("暴风雨（自然灾害）（雪）").html(), /Storm/u);
});

test("external focus survives moved duplicate-name rows; reference never reopens its source", () => {
  const records = [
    { index: 0, name_zh: "第一父项", name_en: "First branch", page: 1, level: 0, parent: null, children: [1], code: "" },
    { index: 1, name_zh: "同名", name_en: "Same", page: 1, level: 1, parent: 0, children: [], code: "W20.0" },
    { index: 2, name_zh: "第二父项", name_en: "Second branch", page: 2, level: 0, parent: null, children: [3], code: "" },
    { index: 3, name_zh: "同名", name_en: "Same", page: 2, level: 1, parent: 2, children: [], code: "W23.0" },
  ];
  const fixture = script.replace(/const DATA = \[.*\];/u, "const DATA = " + JSON.stringify(records) + ";");
  const exact = open("第一父项", fixture);
  exact.click(1, "data-pos");
  assert.match(exact.count(), /精准定位/u);
  assert.ok(exact.url().searchParams.get("entry"));
  const stale = exact.url();
  stale.searchParams.set("focus", "3");
  const restored = open("", fixture, stale);
  assert.match(restored.count(), /精准定位/u);
  assert.match(restored.html(), /code=W20\.0/u);
  assert.doesNotMatch(restored.html(), /code=W23\.0/u);
  stale.searchParams.delete("entry");
  assert.match(open("", fixture, stale).count(), /命中 2 条/u);

  const real = JSON.parse(script.match(/const DATA = (\[.*\]);/u)[1]);
  for (const term of ["Lack of, food", "Lack of, water"]) {
    const pos = real.findIndex(row => row.name_en?.includes("(see also " + term + ")"));
    assert.ok(pos >= 0);
    const url = "https://index.invalid/?" + new URLSearchParams({ q: real[pos].name_zh });
    const parent = open("", script, url).html();
    assert.match(parent, new RegExp(term, "iu"));
    assert.doesNotMatch(parent, new RegExp('class="crumb see-link"[^>]*data-focus-position="' + pos + '"[^>]*>' + term, "iu"));
  }
});
