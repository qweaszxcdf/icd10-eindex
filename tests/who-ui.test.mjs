import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const template = await readFile(new URL("../template/index.template.html", import.meta.url), "utf8");
const getScript = html => html.match(/<script>([\s\S]*?)<\/script>/)[1];
const createHarness = (script, query = "", initialUrl = "https://eindex.invalid/?q=" + encodeURIComponent(query)) => {
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, {
      style: {}, handlers: {}, focus() {}, addEventListener(type, fn) { this.handlers[type] = fn; },
    });
    return nodes.get(id);
  };
  const document = { getElementById: element, addEventListener() {} };
  element("q").value = "";
  const location = { href: initialUrl };
  const entries = [{ href: initialUrl, state: null }];
  let cursor = 0;
  const history = {
    get state() { return entries[cursor].state; },
    pushState(state, _, href) {
      if (href && initialUrl.startsWith("file:")) throw new DOMException("local file", "SecurityError");
      if (href) location.href = href;
      entries.splice(++cursor, Infinity, { href: location.href, state });
    },
  };
  const window = element("window");
  runInNewContext(script, { document, URL, location, history, window, scrollTo() {} });
  return {
    html: () => element("results").innerHTML,
    element,
    url: () => new URL(location.href),
    count: () => entries.length,
    go(delta) {
      cursor += delta;
      location.href = entries[cursor].href;
      window.handlers.popstate({ state: history.state });
    },
    click(key, pos) {
      const attr = key === "pos" ? "data-pos" : "data-focus-position";
      assert.ok(element("results").innerHTML.includes(attr + '="' + pos + '"'));
      element("results").handlers.click({ target: {
        closest: selector => selector === "[" + attr + "]" ? { dataset: { [key]: String(pos) } } : null,
      } });
    },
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

test("root index renders revised values inline and links old codes as historical search aliases", () => {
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
  assert.match(revised, /class="who-previous"><a class="who-historical-code"[^>]*title="修订前编码：W20\.0[^>]*><mark>W20\.0<\/mark><\/a><\/span>/);
  assert.match(revised, /→/);
  assert.match(revised, /\?code=W20\.1/);
  assert.doesNotMatch(revised, /<del\b|实施/);
  assert.match(revised, /datetime="2019-01">2019-01<\/time>/);
  assert.match(harness.search("旧词"), /修订词/);
  assert.match(harness.search("Y02"), /未找到匹配词条/);
  const branch = harness.search("父级条目");
  assert.match(branch, /who-deleted/);
  assert.match(branch, /已撤条目/);
  assert.doesNotMatch(branch, /data-pos="2"|data-focus-position="2"|<del\b/);
  assert.match(branch, /href="[^"]*\?code=Y02"[^>]*title="已删除条目的编码：Y02/);
  const appended = harness.search("X34.1");
  assert.match(appended, /datetime="2019-01"/);
  assert.doesNotMatch(appended, /第 123 页/);
});

test("the built original entry finds a real WHO revision by its old code", async () => {
  const built = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  const harness = createHarness(getScript(built), "X83 suicide");
  const result = harness.html();
  assert.match(result, /datetime="2017-01"/);
  assert.match(result, /class="who-previous"><a class="who-historical-code" href="[^"]*\?code=X83"[^>]*><mark>X83<\/mark><\/a><\/span>/);
  assert.match(result, /href="[^"]*\?code=X82"/);
});

test("built search, exact children and breadcrumbs, references, and clear traverse native history", async () => {
  const app = getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8"));
  const h = createHarness(app, "", "https://eindex.invalid/?lang=zh#top");
  const q = h.element("q");
  const meta = h.element("meta");
  q.value = "地震";
  q.handlers.keydown({ key: "Enter", isComposing: true });
  assert.equal(h.count(), 1);
  const search = h.search("地震");
  h.search(" 地震 ");
  assert.equal(h.count(), 2);
  assert.equal(h.url().searchParams.get("q"), "地震");
  const child = search.match(/data-pos="(\d+)"><span><span class="child-zh">海啸/)[1];
  h.click("pos", child);
  const exact = h.html();
  assert.equal(meta.textContent, "精准定位：海啸");
  assert.equal(h.url().searchParams.get("focus"), child);
  assert.equal(createHarness(app, "", h.url().href).html(), exact);
  h.click("pos", exact.match(/class="crumb" data-pos="(\d+)"/)[1]);
  assert.match(meta.textContent, /^精准定位：地震/);
  h.go(-1);
  assert.equal(h.html(), exact);
  h.go(-1);
  assert.equal(h.html(), search);
  assert.equal(q.value, "地震");
  h.go(1);
  assert.equal(h.html(), exact);
  const ref = h.search("暗杀");
  h.click("focusPosition", ref.match(/data-focus-position="(\d+)"/)[1]);
  const target = h.html();
  assert.match(meta.textContent, /^精准定位：/);
  h.element("clear").handlers.click();
  assert.equal(h.url().href, "https://eindex.invalid/?lang=zh#top");
  h.go(-1);
  assert.equal(h.html(), target);
  h.go(-1);
  assert.equal(h.html(), ref);
  h.go(1);
  h.go(1);
  assert.equal(h.html(), "");
  assert.equal(h.count(), 6);
  const stale = createHarness(app, "", "https://eindex.invalid/?q=地震&focus=" + child);
  assert.equal(stale.html(), search);
});

test("standalone files can navigate even if their query string is immutable", () => {
  const app = getScript(template).replace("__EINDEX_DATA__", JSON.stringify([row(0, "外因", "Cause", "X00")]));
  const h = createHarness(app, "", "file:///index.html");
  const hit = h.search("X00");
  h.search("X00");
  h.element("clear").handlers.click();
  assert.equal(h.count(), 3);
  h.go(-1);
  assert.equal(h.html(), hit);
  h.go(1);
  assert.equal(h.html(), "");
});

test("historical ranges and grouped codes link individually, not as invented codes", () => {
  const rows = [row(0, "范围", "Range", "W01", [], null, {
    action: "revise", previous: { code: "V01–V09; X34.- / —" },
  })];
  const html = createHarness(getScript(template).replace("__EINDEX_DATA__", JSON.stringify(rows)), "范围").html();
  assert.deepEqual([...html.matchAll(/class="who-historical-code" href="[^"]*\?code=([^"]+)"/g)].map(m => m[1]), ["V01", "V09", "X34"]);
  assert.match(html, /X34\.-<\/a> \/ —/);
});
