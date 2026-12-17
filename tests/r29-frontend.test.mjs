import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

async function withOriginalBuild(check) {
  const dir = await mkdtemp(join(tmpdir(), "eindex-verified-references-"));
  try {
    for (const name of ["data", "scripts", "template", "target_page_1541.jpg"]) {
      await cp(new URL("../" + name, import.meta.url), join(dir, name), { recursive: true });
    }
    execFileSync(process.execPath, ["scripts/build.mjs", "--original"], { cwd: dir });
    const original = (await readFile(join(dir, "dist/index.html"), "utf8")).match(/<script>\s*([\s\S]+?)<\/script>/u)[1];
    await check(original);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

test("verified bilingual references open the same real destination in both builds", () => withOriginalBuild(original => {
    for (const bundle of [script, original]) {
      const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
      const samples = [
        [/^Flash burns from explosion/u, "Blowing up, Explosion", "W40", "原书第 1510 页（PDF 第 1518 页）"],
        [/^Strangling /u, "Strangulation (accidental)", "W76", "原书第 1498 页（PDF 第 1506 页）"],
        [/^person\(s\).*see also Collision, pedestrian/u, "pedestrian (conveyance)", "W51", "原书第 1502 页（PDF 第 1510 页）"],
        [/^Electrocution \(accidental\)/u, "electric (current)", "W87", "原书第 1469 页（PDF 第 1477 页）"],
      ];
      for (const [sourceName, destName, code, page] of samples) {
        const source = rows.findIndex(r => sourceName.test(r.name_en));
        const dest = rows.findIndex(r => r.name_en.startsWith(destName) && r.code === code);
        assert.ok(source >= 0 && dest >= 0);
        const app = open(rows[source].name_zh, bundle);
        app.click(source, "data-pos");
        const card = app.html().split("</article>", 1)[0];
        assert.ok(card.includes(page), page);
        const title = card.split('<div><a class="code"', 1)[0];
        assert.equal((title.match(new RegExp('data-focus-position="' + dest + '"', "gu")) || []).length, 2, title);
        app.click(dest, "data-focus-position");
        assert.match(app.count(), /精准定位/u);
        assert.equal(app.url().searchParams.get("focus"), String(dest));
        assert.match(app.html(), new RegExp("code=" + code + '"', "u"));
      }
      const struck = rows.findIndex(r => r.page === 1491 && r.name_zh === "击中(意外地)，被");
      const duplicate = rows.findIndex(r => r.page === 1555 && r.name_en === "Struck (accidentally) by");
      assert.notEqual(struck, duplicate);
      assert.equal(rows[struck].name_en, rows[duplicate].name_en);
      const falling = rows.findIndex(r => r.page === 1491 && r.name_en === "falling" && r.code === "W20");
      assert.equal(rows[rows[falling].parent].parent, struck);
      const earth = rows.findIndex(r => r.page === 1508 && r.name_en.startsWith("Earth falling") && r.code === "W77");
      for (const [source, target] of [
        [rows.findIndex(r => r.page === 1478 && r.name_en.startsWith("Hit, hitting")), struck],
        [rows.findIndex(r => r.page === 1556 && r.name_en.startsWith("object (see also Struck by")), falling],
        [rows.findIndex(r => r.page === 1556 && r.name_en.startsWith("earth (with asphyxia")), earth],
      ]) {
        assert.ok(source >= 0 && target >= 0);
        const app = open(rows[source].name_zh, bundle);
        app.click(source, "data-pos");
        const title = app.html().split("</article>", 1)[0].split('<div><a class="code"', 1)[0];
        assert.doesNotMatch(title, new RegExp('data-focus-position="' + duplicate + '"', "u"));
        assert.equal((title.match(new RegExp('data-focus-position="' + target + '"', "gu")) || []).length, 2, title);
        app.click(target, "data-focus-position");
        assert.match(app.count(), /精准定位/u);
        assert.equal(app.url().searchParams.get("focus"), String(target));
      }
      const sources = rows.flatMap((r, i) => /\(see also Explosion\)/iu.test(r.name_en) ? [i] : []);
      const explosion = rows.findIndex(r => r.name_en.startsWith("Blowing up, Explosion"));
      assert.equal(sources.length, 8);
      for (const source of sources) {
        const app = open(rows[source].name_zh, bundle);
        app.click(source, "data-pos");
        const english = app.html().match(/<div class="en">([\s\S]*?)<\/div>/u)[1];
        assert.match(english, new RegExp('data-focus-position="' + explosion + '"', "u"));
      }
    }
}));

test("p1546/p1547 Note 6 references do not add V01 codes or historical search matches", () => withOriginalBuild(original => {
  for (const [bundle, isOriginal] of [[original, true], [script, false]]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const search = open("V01", bundle);
    assert.match(search.html(), /pedal cycle/u); // This is a real V01 entry.
    assert.doesNotMatch(search.html(), /motor vehicle \(not in transit\)|see Note 6/u);
    assert.doesNotMatch(search.html(), /who-historical-code[^>]*code=V01/u);
    for (const [page, category] of [[1554, "exhaust gas"], [1555, "carbon monoxide"]]) {
      const r = rows.find(row => row.page === page && row.name_en.startsWith("motor vehicle"));
      assert.ok(r, String(page));
      const branch = rows[rows[r.parent].parent];
      assert.equal(branch.who?.previous?.name_en ?? branch.name_en, category);
      const base = isOriginal ? r : r.who.previous;
      assert.equal(base.code, "");
      assert.match(base.name_zh, /第一卷V01\.-前面的/u);
      assert.match(base.name_en, /before V01\.-$/u);
      if (!isOriginal) {
        assert.equal(r.code, "X47.0");
        assert.equal(r.who.date, "2019-01");
        assert.equal(r.who.source, "cumulative:2:39");
        const transit = rows[r.children[0]];
        assert.equal(transit.code, "");
        assert.match(transit.name_en, /^in transit - see Note 6.*before V01\.-$/u);
        assert.equal(transit.who.date, "2019-01");
      }
      const app = open(r.name_zh, bundle);
      app.click(r.index, "data-pos");
      assert.match(app.count(), /精准定位/u);
      assert.match(app.html(), /before V01\.-/u);
      assert.doesNotMatch(app.html(), /href="[^"]*code=V01/u);
    }
  }
}));

test("printed Chinese translation errors are corrected only in display and search", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    assert.deepEqual(rows.filter(r => r.display_zh).map(r => [r.page, r.code]), [[1468, "W22"], [1469, "X01"]]);
    const mine = rows.find(r => r.display_zh === "矿井(无控制的)");
    assert.equal(mine.name_zh, "地雷(无控制的)");
    const mineSearch = open("矿井 X01", bundle).html();
    assert.match(mineSearch, /<mark>矿井<\/mark>\(无控制的\)/u);
    assert.match(mineSearch, /code=X01"/u);
    assert.doesNotMatch(open("地雷 X01", bundle).html(), /mine \(uncontrolled\)/u);
    assert.match(open("地雷 Y36.2", bundle).html(), /code=Y36\.2"/u);
    const curb = rows.find(r => r.display_zh?.includes("路缘石"));
    assert.match(curb.name_zh, /勒马绳、街头的边石/u);
    const curbSearch = open("路缘石 W22", bundle).html();
    assert.match(curbSearch, /地毯、<mark>路缘石<\/mark>、旅行毯/u);
    assert.match(curbSearch, /code=W22"/u);
    assert.doesNotMatch(curbSearch, /勒马绳|街头的边石/u);
    assert.match(curbSearch, /carpet, curb, kerb, rug/u);
  }
}));
