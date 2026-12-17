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
        [/^Flash burns from explosion/u, "Blowing up, Explosion", "W40", "页1510"],
        [/^Strangling /u, "Strangulation (accidental)", "W76", "页1498"],
        [/^person\(s\).*see also Collision, pedestrian/u, "pedestrian (conveyance)", "W51", "页1502"],
        [/^Electrocution \(accidental\)/u, "electric (current)", "W87", "页1469"],
      ];
      for (const [sourceName, destName, code, page] of samples) {
        const source = rows.findIndex(r => sourceName.test(r.name_en));
        const dest = rows.findIndex(r => r.name_en.startsWith(destName) && r.code === code);
        assert.ok(source >= 0 && dest >= 0);
        const app = open(rows[source].name_zh, bundle);
        app.click(source, "data-pos");
        const card = app.html().split("</article>", 1)[0];
        assert.ok(card.includes(`<div class="page">${page}</div>`), page);
        assert.doesNotMatch(card, /PDF/u);
        const title = card.split('<div><a class="code"', 1)[0];
        assert.equal((title.match(new RegExp('data-focus-position="' + dest + '"', "gu")) || []).length, 2, title);
        app.click(dest, "data-focus-position");
        assert.match(app.count(), /精准定位/u);
        assert.equal(app.url().searchParams.get("focus"), String(dest));
        assert.match(app.html(), new RegExp("code=" + code + '"', "u"));
      }
      const firearm = rows.findIndex(r => r.page === 1484 && r.name_en === "firearm NEC" && r.code === "W34");
      const homicide = rows.findIndex(r => r.parent === firearm && r.name_en === "homicide (attempt)" && r.code === "X95");
      assert.ok(firearm >= 0 && homicide >= 0);
      assert.equal(rows[rows[firearm].parent].name_en, "Discharge (accidental)");
      for (const [sourceText, target] of [
        ["homicide (attempt) (see also Discharge, firearm, by type, homicide)", homicide],
        ["airgun (see also Discharge, firearm)", firearm],
      ]) {
        const source = rows.findIndex(r => r.name_en === sourceText);
        assert.ok(source >= 0);
        const app = open("", bundle);
        app.click(source, "data-pos");
        const title = app.html().split('<div><a class="code"', 1)[0];
        assert.equal((title.match(new RegExp('data-focus-position="' + target + '"', "gu")) || []).length, 2, title);
        app.click(target, "data-focus-position");
        assert.equal(app.url().searchParams.get("focus"), String(target));
        assert.match(app.html(), /<div class="page">页1476<\/div>/u);
        assert.match(app.html(), new RegExp('class="code" href="[^"]*code=' + rows[target].code + '"', "u"));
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
    assert.deepEqual(rows.filter(r => r.display_zh).map(r => [r.page, r.code]), [
      [1468, "W22"], [1469, "X01"], [1498, "W27"], [1498, "W31"], [1503, "W31"],
    ]);
    assert.equal(rows.find(r => r.page === 1485 && r.level === 1 && r.code === "X00" && r.name_en === "fittings or furniture (burning building) (uncontrolled fire)").name_zh, "装置或家具(着火的建筑物)(无控制性火焰)");
    assert.ok(rows.some(r => r.page === 1500 && r.code === "W24" && r.name_en === "hoist, crane, derrick (chain) (shaft) NEC"));
    assert.ok(rows.some(r => r.page === 1470 && r.code === "X00" && r.name_en === "fittings or furniture (in building or structure) (uncontrolled)"));
    const plane = rows.find(r => r.display_zh === "刨子(金属)(木制)");
    assert.equal(plane.name_zh, "飞机(金属)(木制)");
    const machine = rows.find(r => r.display_zh === "上置式刨机");
    assert.equal(machine.name_zh, "在空中的飞机");
    const child = rows[plane.children[0]];
    assert.equal(child.name_zh, "在空中");
    assert.equal(child.display_zh, "上置式");
    assert.equal(child.code, "W31");
    const tool = open("刨子 W27", bundle);
    assert.match(tool.html(), /<mark>刨子<\/mark>\(金属\)\(木制\)/u);
    assert.match(tool.html(), /code=W27"/u);
    assert.match(tool.html(), /上置式/u);
    tool.click(child.index, "data-pos");
    assert.match(tool.html(), /刨子\(金属\)\(木制\)/u);
    assert.match(tool.html(), /code=W31"/u);
    assert.equal(tool.url().searchParams.get("q"), "上置式");
    assert.match(open("刨机 W31", bundle).html(), /overhead plane/u);
    assert.match(open("overhead plane", bundle).html(), /上置式刨机/u);
    for (const code of ["W27", "W31"]) assert.equal(open("飞机 " + code, bundle).count(), "未找到匹配词条");
    assert.match(open("飞机 V96.8", bundle).html(), /风筝式/u);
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

test("p1478 Radiation owns X-rays and its other printed one-dash entries", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const radiationPos = rows.findIndex(r => r.page === 1486 && r.name_en === "Radiation (exposure to)");
    const radiation = rows[radiationPos];
    assert.equal(radiation.code, "W91");
    assert.equal(radiation.parent, null);
    const direct = radiation.children.map(i => rows[i]);
    assert.equal(direct.length, 25);
    const xrays = direct.find(r => r.name_en === "X-rays (hard) (soft)");
    assert.equal(xrays.name_zh, "X线(硬性)(软性)");
    assert.equal(xrays.level, 1);
    assert.equal(xrays.code, "W88");
    assert.deepEqual(xrays.children, []);
    for (const name of ["gamma rays", "radioactive isotopes (any)"]) {
      assert.equal(direct.find(r => r.name_en === name)?.parent, radiationPos);
    }
    const isotopes = direct.find(r => r.name_en === "radioactive isotopes (any)");
    assert.deepEqual(isotopes.children.map(i => rows[i].code), ["Y63.2", "W88"]);
    const overlaid = rows.find(r => r.page === 1486 && r.name_en === "Overlaid");
    assert.equal(overlaid.parent, null);
    assert.equal(overlaid.code, "W75");
  }
}));

test("printed turnings and War operations reference in both builds", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const turnings = rows.find(r => r.page === 1496 && r.name_en === "turnings");
    assert.equal(turnings.name_zh, "镟屑");
    assert.equal(turnings.code, "W45");
    const source = rows.findIndex(r => r.page === 1558 && r.name_en === "missile (explosive) NEC (see also War operations, missile)");
    const target = rows.findIndex(r => r.page === 1559 && r.name_en === "missile (guided) (explosion)(fragments)" && r.code === "Y36.2");
    assert.ok(source >= 0 && target >= 0 && source !== target);
    assert.match(rows[source].name_zh, /另见作战行动，发射物/u);
    assert.match(rows[rows[target].parent].name_en, /^War operations /u);
    const app = open(rows[source].name_zh, bundle);
    app.click(source, "data-pos");
    const title = app.html().split("</article>", 1)[0].split('<div><a class="code"', 1)[0];
    assert.equal((title.match(new RegExp('data-focus-position="' + target + '"', "gu")) || []).length, 2, title);
    app.click(target, "data-focus-position");
    assert.match(app.count(), /精准定位/u);
    assert.equal(app.url().searchParams.get("focus"), String(target));
  }
}));

test("verified references select coded descendants, not ancestors", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    for (const [fromPage, from, toPage, to, code, level = 2] of [
      [1501, /^liquid NEC \(see also Burn\)$/u, 1514, "Burn, burned, burning (accidental) (by) (from) (on)", "X09", 0],
      [1491, /^in war operations – see War operations, missile$/u, 1559, "missile (guided) (explosion)(fragments)", "Y36.2", 1],
      [1475, /^sterile precautions .*see also Misadventure, failure, sterile precautions, by type of procedure/u, 1535, "sterile precautions (during procedure)", "Y62.9", 2],
      [1477, /^Perforation .*see also Misadventure, cut, by type of procedure/u, 1534, "cut, cutting, puncture, perforation or hemorrhage (accidental) (inadvertent) (unintentional) (during)", "Y60.9", 1],
      [1534, /^hemorrhage .*see also Misadventure, cut, by type of procedure/u, 1534, "cut, cutting, puncture, perforation or hemorrhage (accidental) (inadvertent) (unintentional) (during)", "Y60.9", 1],
      [1533, /^operation wound .*see also Misadventure, foreign object, by specified type of procedure/u, 1537, "foreign object left in body (during procedure)", "Y61.9", 1],
      [1516, /^homicide \(attempt\) \(see also Assault, burning/u, 1494, "burning, burns (by fire) NEC", "X97", 1],
      [1512, /^Destitution \(see also Privation/u, 1513, "Lack of, Deprivation, Privation", "X57", 0],
      [1539, /^steam \(see also Burning, steam/u, 1516, "steam, vapor (hot)", "X13", 1],
      [1514, /^trash fire \(controlled\) \(see also Burn/u, 1514, "bonfire, campfire (controlled)", "X03", 1],
      [1524, /^building \(see also Jumped, from, high place/u, 1524, "high place NEC", "W17"],
      [1524, /^structure \(see also Jumped, from, high place/u, 1524, "high place NEC", "W17"],
      [1469, /^with ignition \(of\) clothing/u, 1552, "clothes, clothing, apparel NEC (from controlled fire)", "X06", 1],
      [1533, /^mouth \(see also Foreign body/u, 1534, "mouth", "W44"],
      [1522, /^undetermined whether accidental or intentional \(see also Injury/u, 1522, "undetermined whether accidentally or purposely inflicted (by)", "Y34"],
    ]) {
      const source = rows.findIndex(r => r.page === fromPage && from.test(r.name_en));
      const target = rows.findIndex(r => r.page === toPage && r.name_en === to && r.code === code && r.level === level);
      assert.ok(source >= 0 && target >= 0 && source !== target);
      if (fromPage === 1524) assert.equal(rows[source].code, "W13");
      if (fromPage === 1501) assert.equal(rows[source].code, "X12");
      if (fromPage === 1491) assert.equal(rows[source].code, "");
      const app = open(rows[source].name_zh, bundle);
      app.click(source, "data-pos");
      const title = app.html().split("</article>", 1)[0].split('<div><a class="code"', 1)[0];
      assert.equal((title.match(new RegExp('data-focus-position="' + target + '"', "gu")) || []).length, 2, title);
      app.click(target, "data-focus-position");
      assert.match(app.count(), /精准定位/u);
      assert.equal(app.url().searchParams.get("focus"), String(target));
    }
  }
}));

test("narrow references reach their real branches in both languages, not an incidental alias", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    for (const [from, to, code, count = 2] of [
      [/^Intervention, legal /u, "intervention (by)(injury from)", "Y35.7"],
      [/^Wound \(accidental\) NEC/u, "Injury, injured (accidental(ly)) NEC", "X59.9"],
      [/^Burn$/u, "Burn, burned, burning (accidental) (by) (from) (on)", "X09", 1],
      [/^agricultural use \(transport\)/u, "agricultural vehicle (nontraffic)", "V84.9"],
      [/^from, off watercraft/u, "boat (into water) voluntarily, without accident (to boat), with injury (other than drowning or submersion)", "W16"],
      [/^Entry of foreign body or material/u, "Foreign body, object or material (entrance into (accidental))", ""],
      [/^inhalation \(see also Foreign body, aspiration/u, "aspiration (without asphyxia, obstruction of respiratory passage, suffocation)", "W44"],
      [/^revolver \(see also Discharge/u, "pistol, handgun (see also Discharge, handgun)", "W32"],
      [/^war operations \(see also War operations, explosion/u, "explosion (artillery shell) (breech-block) (cannon block)", "Y36.2"],
      [/^animal- drawn NEC/u, "animal-rider or animal-drawn vehicle occupant (in)", "V80.9"],
    ]) {
      const source = rows.find(r => from.test(r.name_en));
      const target = rows.find(r => r.name_en === to && r.code === code);
      assert.ok(source && target, String(from));
      if (from.test("from, off watercraft")) assert.equal(source.name_zh, "自，离开船舶-见跳，自，小船");
      const app = open("", bundle);
      app.click(source.index, "data-pos");
      const title = app.html().split('<div class="children">', 1)[0];
      assert.equal(title.split('data-focus-position="' + target.index + '"').length - 1, count, title);
      app.click(target.index, "data-focus-position");
      assert.match(app.count(), /精准定位/u);
      assert.equal(app.url().searchParams.get("focus"), String(target.index));
    }
  }
}));

test("standalone E and O pages are searchable and their bilingual references converge", () => {
  for (const [zh, en, page, code, target] of [
    ["恶劣天气下暴露", "Weather exposure", 1475, "X39", "Exposure (to)"],
    ["反刍食物", "regurgitated food", 1501, "W78", "air passage (causing injury)"],
  ]) {
    for (const query of [zh, en]) {
      const view = open(query);
      const html = view.html();
      assert.ok(html.includes('页' + page));
      assert.ok(html.includes('code=' + code + '"'));
      const links = [...html.matchAll(/data-focus-position="(\d+)"/g)].map(match => match[1]);
      assert.equal(links.length, 2);
      assert.equal(links[0], links[1]);
      view.click(links[0], "data-focus-position");
      assert.ok(view.html().includes(target));
    }
  }
});

test("transport references in both languages open the same land transport matrix as the header", async () => {
  const html = open("陆地运输意外事故表").html().split("</article>", 1)[0];
  assert.match(html, /code=V99"/u);
  const href = entry.match(/href="([^"]+)"[^>]*>显示：陆地运输意外事故表/u)[1];
  assert.ok((await readFile(new URL("../dist/" + href, import.meta.url))).length);
  const labels = [...html.matchAll(/<a class="crumb see-link" href="([^"]+)"[^>]*>(.*?)<\/a>/gu)]
    .filter(match => match[1] === href).map(match => match[2].replace(/<\/?mark>/gu, ""));
  assert.deepEqual(labels, ["陆地运输意外事故表", "Table of land transport accidents"]);
});
