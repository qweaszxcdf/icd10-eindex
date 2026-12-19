import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

// Keep built search/table metadata but detach real row positions from synthetic fixtures.
const template = (await readFile(new URL("../dist/index.html", import.meta.url), "utf8"))
  .replace(/const DATA = \[.*\];/u, "const DATA = __EINDEX_DATA__;")
  .replace(/const rules = (.*);/u, (_, json) =>
    "const rules = " + JSON.stringify({...JSON.parse(json), references: [], notes: []}) + ";");
const getScript = html => html.match(/<script>([\s\S]*?)<\/script>/)[1];
const createHarness = (script, query = "", initialUrl = "https://eindex.invalid/?q=" + encodeURIComponent(query), overrides = {}) => {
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
  let payload;
  const fetch = async (_, options) => {
    payload = JSON.parse(options.body);
    return { ok: false, json: async () => ({ error: "test" }) };
  };
  runInNewContext(script, { document, URL, location, history, window, fetch, scrollTo() {}, ...overrides });
  return {
    html: () => element("results").innerHTML,
    payload: () => payload,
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
  assert.match(harness.search("旧词 term W20.0"), /修订词/);
  assert.match(harness.search("旧词 W20.1"), /未找到匹配词条/);
  assert.match(harness.search("旧词 修订词"), /未找到匹配词条/);
  assert.match(harness.search("修订词 W20.0"), /未找到匹配词条/);
  assert.match(harness.search("Y02"), /未找到匹配词条/);
  const branch = harness.search("父级条目");
  assert.match(branch, /who-deleted/);
  assert.match(branch, /已撤条目/);
  assert.doesNotMatch(branch, /data-pos="2"|data-focus-position="2"|<del\b/);
  assert.match(branch, /href="[^"]*\?code=Y02"[^>]*title="已删除条目的编码：Y02/);
  const appended = harness.search("X34.1");
  assert.match(appended, /datetime="2019-01"/);
  assert.doesNotMatch(appended, /页123/);
});

test("a search must match names and codes from one version of an external cause", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  for (const query of ["异物 误吸 W44", "异物 误吸 W4", "腐蚀性 X88.9", "非运输中 V93.0"]) {
    assert.match(app.search(query), /未找到匹配词条/u, query);
  }
  for (const query of ["异物 误吸 W80", "异物 进入 W44", "腐蚀性 X88"]) {
    assert.match(app.search(query), /class="who-historical-code"/u, query);
  }
});

test("printed transport .- queries match the same bare categories without broadening other codes", async () => {
  const script = getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8"));
  const app = createHarness(script);
  const positions = query => Array.from(app.search(query).matchAll(/data-feedback-position="(\d+)"/gu), match => match[1]);
  let total = 0;
  for (let vehicle = 1; vehicle <= 7; vehicle++) {
    for (let collision = 0; collision <= 8; collision++) {
      const code = "V" + vehicle + collision;
      const bare = positions(code);
      assert.ok(bare.length, code);
      assert.deepEqual(positions(code + ".-"), bare, code);
      total += bare.length;
    }
  }
  assert.equal(total, 96);
  const additional = {V01:1,V02:1,V03:2,V04:1,V05:1,V06:10,V81:1,V90:6,V91:3,V92:5,V94:4,V95:1,Y70:1,Y71:1,Y72:1,Y73:2,Y74:2,Y75:1,Y76:2,Y77:1,Y78:1,Y79:1,Y80:1,Y81:2,Y82:1};
  for (const [code, expected] of Object.entries(additional)) {
    assert.equal(positions(code + ".-").length, expected, code);
    for (const pos of positions(code + ".-")) assert.ok(positions(code).includes(pos), code);
  }
  assert.equal(positions("V93.-").length, 4);
  assert.deepEqual(positions("动物 Ｖ４０．－"), positions("动物 V40"));
  assert.equal(positions("pedestrian V40.-").length, 1);
  for (const query of ["V40.0", "V49.-", "V40.- V48.-", "非运输中 V93.0", "V98.-", "V99.-", "Y69.-"]) {
    assert.deepEqual(positions(query), [], query);
  }
  const fixture = createHarness(getScript(template.replace("__EINDEX_DATA__", JSON.stringify([row(0, "类目", "category", "V40"), row(1, "亚目", "subcategory", "V40.0")]))));
  assert.match(fixture.search("V40.-"), /data-feedback-position="0"/u);
  assert.doesNotMatch(fixture.html(), /data-feedback-position="1"/u);
});

test("printed place-of-occurrence categories find current bare assignments only", async () => {
  const script = getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8"));
  const app = createHarness(script);
  const positions = query => Array.from(app.search(query).matchAll(/data-feedback-position="(\d+)"/gu), match => Number(match[1])).sort((a,b) => a-b);
  const rows = JSON.parse(script.split("const DATA = ")[1].split("; (() =>")[0]);
  const groups = new Map();
  for (const {code, index} of rows) {
    if (!/^(?:[WX]\d\d|Y(?:[0-2]\d|3[0-4]))$/u.test(code)) continue;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(index);
  }
  assert.equal(groups.size, 185);
  assert.equal([...groups.values()].flat().length, 1614);
  for (const [code, expected] of groups) {
    const literal = rows.filter(row => row.code === code + ".-").map(row => row.index);
    assert.deepEqual(positions(code + ".-"), [...expected, ...literal].sort((a, b) => a - b), code);
  }
  assert.deepEqual(positions("X47.-"), [2624]);
  const fixture = createHarness(getScript(template.replace("__EINDEX_DATA__", JSON.stringify([
    row(0, "类目", "category", "X49"), row(1, "亚目", "subcategory", "X49.0"),
    row(2, "新名", "changed", "X49", [], null, { action: "revise", date: "2019-01", previous: { name_zh: "旧名", name_en: "former" } }),
  ]))));
  assert.doesNotMatch(fixture.search("X49.-"), /data-feedback-position="1"/u);
  assert.match(fixture.search("旧名 X49.-"), /未找到匹配词条/u);
  assert.deepEqual(positions("阿尔卑斯山病 Ｗ９４．－"), [0]);
  for (const query of ["W26.-", "X59.-", "Y06.-", "Y07.-", "Y35.-", "Y69.-", "Y86.-", "W94.0", "异物 误吸 W44.-"]) {
    assert.deepEqual(positions(query), [], query);
  }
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

test("feedback uses the displayed label; search shortcuts respect the dialog and IME", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  const dialog = app.element("feedback-dialog");
  const form = app.element("feedback-form");
  form.reset = () => {};
  dialog.showModal = () => { dialog.open = true; };
  let focused = 0, prevented = 0;
  app.element("q").focus = () => { focused++; };
  const shortcut = options => app.element("window").handlers.keydown({
    key: "k", preventDefault() { prevented++; }, ...options,
  });
  shortcut({ ctrlKey: true });
  shortcut({ metaKey: true, key: "K" });
  shortcut({ ctrlKey: true, isComposing: true });
  shortcut({ ctrlKey: true, shiftKey: true });
  shortcut({});
  for (const [query, label, original] of [
    ["矿井 X01", "矿井", "地雷"], ["路缘石 W22", "路缘石", "勒马绳"],
    ["刨子 W27", "刨子", "飞机"], ["刨机 W31", "上置式刨机", "飞机"],
  ]) {
    const position = app.search(query).match(/data-feedback-position="(\d+)"/u)[1];
    app.element("results").handlers.click({ target: { closest: selector =>
      selector === "[data-feedback-position]" ? { dataset: { feedbackPosition: position } } : null } });
    shortcut({ metaKey: true });
    await form.handlers.submit({ preventDefault() {} });
    for (const text of [app.element("feedback-record").textContent, app.payload().record.name_zh]) {
      assert.ok(text.includes(label) && !text.includes(original));
    }
    dialog.open = false;
  }
  assert.equal(focused, 2);
  assert.equal(prevented, 2);
});

test("the full transport Note 6 label is searchable but V01 alone remains code-only", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  const label = "in transit - see Note 6, Volume 1, Classification and coding instructions for transport accidents before V01.-";
  assert.equal((app.search(label).match(/<article class="card">/gu) || []).length, 2);
  assert.doesNotMatch(app.search("V01"), /see Note 6/u);
  assert.match(app.search("in transit V01.-"), /未找到匹配词条/u);
});

test("old feedback requests and close timers cannot affect a reopened dialog", async () => {
  const pending = [], timers = [];
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")), "", undefined, {
    fetch: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    setTimeout(fn) { return timers.push(fn); },
    clearTimeout() {}, // Simulate a timer that is already queued.
  });
  const dialog = app.element("feedback-dialog"), form = app.element("feedback-form");
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  form.reset = () => {};
  const report = query => {
    const position = app.search(query).match(/data-feedback-position="(\d+)"/u)[1];
    app.element("results").handlers.click({ target: { closest: selector =>
      selector === "[data-feedback-position]" ? { dataset: { feedbackPosition: position } } : null } });
  };
  const submit = () => form.handlers.submit({ preventDefault() {} });
  const ok = { ok: true, json: async () => ({}) };
  report("矿井 X01");
  const first = submit();
  app.element("feedback-cancel").handlers.click();
  report("路缘石 W22");
  pending[0].resolve(ok);
  await first;
  assert.equal(app.element("feedback-status").textContent, "");
  assert.equal(timers.length, 0);
  const second = submit();
  dialog.close(); // Escape; reopen even the same row.
  report("路缘石 W22");
  const third = submit();
  pending[1].reject(new Error("stale"));
  await second;
  assert.equal(app.element("feedback-status").textContent, "正在提交……");
  assert.equal(app.element("feedback-submit").disabled, true);
  pending[2].resolve(ok);
  await third;
  assert.equal(app.element("feedback-status").textContent, "反馈已提交");
  dialog.close();
  report("矿井 X01");
  timers[0]();
  assert.equal(dialog.open, true);
  assert.equal(app.element("feedback-status").textContent, "");
});

test("external cause cards link explicit bilingual drug table references without nesting controls", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  const links = html => Array.from(html.matchAll(/<a class="crumb see-link" href="([^"]+)" target="_blank" rel="noopener noreferrer">/gu), m => m[1]);
  const drugs = "https://drug-index.pages.dev/";
  const lead = drugs + "?q=" + encodeURIComponent("铅(粉尘)(烟雾)(蒸气)NEC");
  assert.deepEqual(links(app.search("铅中毒")), [lead, lead]);
  assert.deepEqual(links(app.search("Plumbism")), [lead, lead]);
  assert.deepEqual(links(app.search("Anaphylactic shock")), [drugs, drugs]);
  const custom = createHarness(getScript(template).replace("__EINDEX_DATA__", JSON.stringify([
    row(0, "父项", "Parent", "", [1]),
    row(1, "子项-见药物和化学制剂表", "Child - see Table of drugs and chemicals", "", [], 0),
    row(2, "其他-见药物和化学制剂表，其他", "Other - see Table of drugs and chemicals, Other", ""),
  ])));
  assert.deepEqual(links(custom.search("Other")), []);
  assert.deepEqual(links(custom.search("Parent")), []);
  custom.click("pos", 1);
  assert.deepEqual(links(custom.html()), [drugs, drugs]);
  custom.go(-1);
  assert.deepEqual(links(custom.html()), []);
});

test("full current and former labels survive the display cap before substring matches", () => {
  const rows = Array.from({ length: 201 }, (_, i) => row(i, "物体坠落", "falling", "W20"));
  rows.push(row(201, "旧项", "drop", "W19", [], null, {
    action: "revise", date: "2019-01", previous: { name_en: "Fall" },
  }), row(202, "坠落", "Fall", "W19"));
  const script = getScript(template).replace("__EINDEX_DATA__", JSON.stringify(rows));
  const order = q => [...createHarness(script, q).html().matchAll(/data-feedback-position="(\d+)"/g)].map(m => Number(m[1]));
  assert.deepEqual(order("fall").slice(0, 4), [202, 201, 0, 1]);
  assert.deepEqual(order("坠落").slice(0, 3), [202, 0, 1]);
});

test("both W40 operating theatre entries are searchable as operating-room anesthetic gas", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  const results = app.search("手术室 W40");
  assert.equal((results.match(/<article class="card">/gu) || []).length, 2);
  for (const page of [1463, 1544]) assert.ok(results.includes("页" + page));
  assert.equal((results.match(/anesthetic gas in operating theatre/gu) || []).length, 2);
  const printed = app.search("舞台效果 W40");
  assert.doesNotMatch(printed, /anesthetic gas in operating theatre/u);
});

test("a feedback draft keeps its opening URL across history navigation", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")), "X01");
  const dialog = app.element("feedback-dialog"), form = app.element("feedback-form");
  form.reset = () => {};
  dialog.showModal = () => { dialog.open = true; };
  const position = app.search("W40").match(/data-feedback-position="(\d+)"/u)[1];
  const sourceURL = app.url().href;
  app.element("results").handlers.click({ target: { closest: selector =>
    selector === "[data-feedback-position]" ? { dataset: { feedbackPosition: position } } : null } });
  app.element("feedback-message").value = "draft text";
  app.go(-1);
  assert.equal(app.url().searchParams.get("q"), "X01");
  await form.handlers.submit({ preventDefault() {} });
  assert.equal(app.payload().url, sourceURL);
  assert.equal(app.payload().position, Number(position));
  assert.equal(app.payload().message, "draft text");
});

test("jellyfish can be found by the same Chinese name under Contact and Sting", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  const results = app.search("海蜇 X26");
  assert.equal((results.match(/<article class="card">/gu) || []).length, 2);
  for (const page of [1490, 1512]) assert.ok(results.includes("页" + page));
  assert.match(results, />jellyfish</u);
  assert.match(results, />jelly fish</u);
});

test("operating machinery results use corrected Chinese labels at their original pages", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  for (const [query, english, page] of [
    ["金属加工用动力压力机 W31", "power press, metal", 1491],
    ["原动机 W31", "prime mover", 1491],
    ["燃气轮机 W31", "gas turbine", 1492],
    ["砂光机 W29", "sander", 1492],
    ["肉类", "meat", 1494],
  ]) {
    const result = app.search(query);
    assert.ok(result.includes(">" + english + "<"), query);
    assert.ok(result.includes("页" + page), query);
  }
});

test("copied ICD category dashes and dot spacing preserve category search", async () => {
  const html = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
  const app = createHarness(getScript(html));
  const compound = app.search("砂光机 W29.-");
  assert.match(compound, /data-feedback-position="1095"/);
  for (const query of ["砂光机 W29.−", "砂光机 W29.–", "砂光机 W29.—", "砂光机 W29. -", "砂光机 Ｗ２９． −"]) {
    assert.equal(app.search(query), compound, query);
  }
  assert.match(app.search("砂光机 W29.0"), /未找到匹配词条/);
  assert.match(app.search("砂光机 W290.−"), /未找到匹配词条/);
  assert.match(app.search("砂光机 W29.−2"), /未找到匹配词条/);
});

test("typographic titles match copied names without rewriting their displayed spelling", async () => {
  const app = createHarness(getScript(await readFile(new URL("../dist/index.html", import.meta.url), "utf8")));
  for (const [plain, copied, id] of [
    ["Aviator's disease", "Aviator’s disease", 548],
    ["X-rays W88", "X‑rays W88", 562],
  ]) {
    const expected = app.search(plain);
    assert.match(expected, new RegExp(`data-feedback-position="${id}"`, "u"));
    assert.equal(app.search(copied), expected, copied);
    assert.match(app.html(), /<mark>/u);
  }
});
