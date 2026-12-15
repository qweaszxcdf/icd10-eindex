import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const template = await readFile(new URL("../template/index.template.html", import.meta.url), "utf8");
const getScript = html => html.match(/<script>([\s\S]*?)<\/script>/)[1];
const createHarness = (script, query = "") => {
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, {
      style: {}, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; },
    });
    return nodes.get(id);
  };
  const document = { getElementById: element, addEventListener() {} };
  element("q").value = "";
  runInNewContext(script, { document, URL, location: { href: "https://eindex.invalid/?q=" + encodeURIComponent(query) }, scrollTo() {} });
  return {
    html: () => element("results").innerHTML,
    search(value) {
      element("q").value = value;
      element("q").handlers.keydown({ key: "Enter", preventDefault() {} });
      return element("results").innerHTML;
    },
  };
};

const row = (index, name_zh, name_en, code, children = [], parent = null, who = undefined) => ({
  index, level: parent === null ? 0 : 1, page: who?.action === "append" ? null : 123,
  name_zh, name_en, code, children, parent, who,
});

test("root index renders revised values inline and old codes as non-link search aliases", () => {
  const rows = [
    row(0, "父级条目", "Branch", "X00", [1, 2, 3, 4]),
    row(1, "修订词", "Revised term", "W20.1", [], 0, {
      action: "revise", date: "2019-01", previous: { name_zh: "旧词", code: "W20.0" },
    }),
    row(2, "已撤条目", "Retired term, see Branch", "Y02", [], 0, { action: "delete", date: "2019-01" }),
    row(3, "附加词", "Newly included", "X34.1", [], 0, { action: "append", date: "2019-01" }),
    row(4, "交叉参照", "See Retired term", "", [], 0),
  ];
  const harness = createHarness(getScript(template).replace("__EINDEX_DATA__", JSON.stringify(rows)), "W20.0");
  const revised = harness.html();
  assert.match(revised, /class="who-previous"><mark>W20\.0<\/mark><\/span>/);
  assert.match(revised, /→/);
  assert.match(revised, /\?code=W20\.1/);
  assert.doesNotMatch(revised, /\?code=W20\.0|<del\b|实施/);
  assert.match(revised, /datetime="2019-01">2019-01<\/time>/);
  assert.match(harness.search("旧词"), /修订词/);
  assert.match(harness.search("Y02"), /未找到匹配词条/);
  const branch = harness.search("父级条目");
  assert.match(branch, /who-deleted/);
  assert.match(branch, /已撤条目/);
  assert.doesNotMatch(branch, /\?code=Y02|data-pos="2"|data-focus-position="2"|<del\b/);
  const appended = harness.search("X34.1");
  assert.match(appended, /datetime="2019-01"/);
  assert.doesNotMatch(appended, /第 123 页/);
});

test("the built original entry finds a real WHO revision by its old code", async () => {
  const built = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  const harness = createHarness(getScript(built), "X83 suicide");
  const result = harness.html();
  assert.match(result, /datetime="2017-01"/);
  assert.match(result, /class="who-previous"><mark>X83<\/mark><\/span>/);
  assert.match(result, /href="[^"]*\?code=X82"/);
});
