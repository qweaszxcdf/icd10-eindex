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
      const root = rows.findIndex(r => r.page === 1484 && r.level === 0 && r.name_en === "Discharge (accidental)" && r.code === "");
      assert.ok(root >= 0);
      const generic = rows.flatMap((r, i) => r.name_en.endsWith("(see also Discharge, by type of firearm)") ? [i] : []);
      assert.equal(generic.length, 9);
      const genericApp = open("", bundle);
      for (const i of generic) {
        genericApp.click(i, "data-pos");
        const title = genericApp.html().split("</article>", 1)[0].split('<div><a class="code"', 1)[0];
        assert.equal(title.split('data-focus-position="' + root + '"').length - 1, 2, rows[i].name_en);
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

test("verified source errata are corrected in both index modes", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const auditedConversions = [
      [1498,"jellyfish","海蛰","海蜇"], [1499,"power press, metal","机动压力，金属","金属加工用动力压力机"],
      [1499,"prime mover","推进器","原动机"], [1500,"gas turbine","空气轮机","燃气轮机"],
      [1500,"sander","喷沙机","砂光机"], [1502,"meat","食物","肉类"],
    ];
    for (const [page,en,old,current] of auditedConversions) {
      const r=rows.find(x=>x.page===page && x.name_en===en);assert.equal(r.name_zh,current);
      assert.equal(r.editionPrior?.name_zh,undefined);
    }
    for (const [page,zh,code] of [[1471,"手术室内的麻醉气体","W40"],[1552,"手术室内的麻醉气体","W40"],[1503,"液化气体、液态空气、氢、氮","W93"],[1527,"液态空气、氢、氮","W93"]]) {
      assert.ok(rows.some(r=>r.page===page && r.name_zh===zh && r.code===code));
    }
    assert.equal(rows.find(r => r.page === 1485 && r.level === 1 && r.code === "X00" && r.name_en === "fittings or furniture (burning building) (uncontrolled fire)").name_zh, "装置或家具(着火的建筑物)(无控制性火焰)");
    assert.ok(rows.some(r => r.page === 1500 && r.code === "W24" && r.name_en === "hoist, crane, derrick (chain) (shaft) NEC"));
    assert.ok(rows.some(r => r.page === 1470 && r.code === "X00" && r.name_en === "fittings or furniture (in building or structure) (uncontrolled)"));
    const plane = rows.find(r => r.name_zh === "刨子(金属)(木制)");
    assert.equal(plane.code, "W27");
    const machine = rows.find(r => r.name_zh === "上置式刨机");
    assert.equal(machine.code, "W31");
    const child = rows[plane.children[0]];
    assert.equal(child.name_zh, "上置式");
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
    const mine = rows.find(r => r.name_zh === "矿井(无控制的)");
    assert.equal(mine.code, "X01");
    const mineSearch = open("矿井 X01", bundle).html();
    assert.match(mineSearch, /<mark>矿井<\/mark>\(无控制的\)/u);
    assert.match(mineSearch, /code=X01"/u);
    assert.doesNotMatch(open("地雷 X01", bundle).html(), /mine \(uncontrolled\)/u);
    assert.match(open("地雷 Y36.2", bundle).html(), /code=Y36\.2"/u);
    const curb = rows.find(r => r.name_zh.includes("路缘石"));
    assert.equal(curb.code, "W22");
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

test("printed by-type cross-references open their bilingual index branches", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    for (const [sourcePhrase, targetName, code, page, count] of [
      [/see Cataclysm, by type/u, "Cataclysm, cataclysmic (any injury) NEC", "X39", 1557, 5],
      [/see (?:also )?Fall, by type/u, "Fall, falling (accidental)", "W19", 1478, 3],
      [/see also Complication, by type of (?:procedure|operation)/u, "Complication (delayed) (of or following) (laparoscopic) (laser) (medical or surgical procedure)", "Y84.9", 1472, 6],
      [/see also Explosion, by type/u, "Blowing up, Explosion (accidental) (in) (of)(on) (with secondary fire)", "W40", 1471, 3],
      [/see also Struck by, by type of animal/u, "Struck (accidentally) by", "", 1555, 1],
    ]) {
      const target = rows.findIndex(r => r.page === page && r.name_en === targetName && r.code === code);
      assert.ok(target >= 0 && rows[target].children.length > 0, targetName);
      const sources = rows.flatMap((r, i) => sourcePhrase.test(r.name_en) ? [i] : []);
      assert.equal(sources.length, count, targetName);
      for (const source of sources) {
        const app = open(rows[source].name_zh, bundle);
        app.click(source, "data-pos");
        const card = app.html().split('<div class="children"', 1)[0];
        const link = '<button class="crumb see-link" type="button" data-focus-position="' + target + '">';
        assert.equal(card.split(link).length - 1, 2, rows[source].name_en);
        app.click(target, "data-focus-position");
        assert.match(app.count(), /精准定位/u);
        assert.equal(app.url().searchParams.get("focus"), String(target));
        if (code) assert.match(app.html(), new RegExp("在 ICD-10 类目表中打开 " + code.replace(".", "\\."), "u"));
        else {
          assert.match(app.html(), /被动物击中/u);
          assert.match(app.html(), /狗/u);
          assert.doesNotMatch(app.html(), /冰雹/u);
        }
      }
    }
  }
}));

test("all four V93.- print witnesses retain the category and the 2019 edit changes only the label", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const categoryRows = rows.flatMap((row, i) => row.code === "V93.-" ? [i] : []);
    assert.deepEqual(categoryRows.map(i => rows[i].page), [1470, 1522, 1554, 1555]);
    for (const query of ["V93", "V93.-", "V93.−", "V93. –"]) {
      const result = open(query, bundle);
      assert.deepEqual(
        Array.from(result.html().matchAll(/data-feedback-position="(\d+)"/gu), m => +m[1]),
        categoryRows,
        query,
      );
      assert.equal((result.html().match(/title="在 ICD-10 类目表中打开 V93.-"/gu) || []).length, 4, query);
    }
    const oldName = open("非运输中 V93.-", bundle).html();
    assert.deepEqual(
      Array.from(oldName.matchAll(/data-feedback-position="(\d+)"/gu), m => +m[1]),
      categoryRows.slice(2),
    );
    assert.match(open("非运输中 V93.0", bundle).count(), /未找到匹配词条/u);
    assert.doesNotMatch(oldName, /who-historical-code/u);
    assert.ok(categoryRows.slice(0, 2).every(i => !rows[i].who));
    for (const i of categoryRows.slice(2)) {
      if (bundle === original) {
        assert.match(rows[i].name_en, /\(not in transit\)/u);
        assert.equal(rows[i].who, undefined);
      } else {
        assert.doesNotMatch(rows[i].name_en, /\(not in transit\)/u);
        assert.equal(rows[i].who.date, "2019-01");
        assert.match(rows[i].who.previous.name_en, /\(not in transit\)/u);
        assert.equal(rows[i].who.previous.code, undefined);
      }
    }
  }
}));

test("transport terms retain printed spacing while WHO spelling and copied hyphens are searchable", () => withOriginalBuild(original => {
  for (const bundle of [script, original]) {
    const term = "operating on own right-of-way V81.-";
    const printed = open("operating on own right-of- way V81.-", bundle);
    assert.match(printed.count(), /命中 1 条/u);
    const normalized = open(term, bundle);
    const copied = open("operating on own right‑of‑way V81.-", bundle);
    assert.equal(normalized.html(), printed.html());
    assert.equal(copied.html(), printed.html());
    assert.match(copied.html(), /<mark>right-of- way<\/mark>/u);
    assert.match(copied.html(), /行驶在自己的车道上，不对外开放/u);
    assert.doesNotMatch(copied.html(), /railway right of way/u);

    const ordinary = open("two- or three-wheeled motor vehicle", bundle);
    assert.match(ordinary.count(), /命中 \d+ 条/u);
    const typography = open("two‑ or three‐wheeled motor vehicle", bundle);
    assert.equal(typography.count(), ordinary.count());
    assert.equal(typography.html(), ordinary.html());
    assert.match(typography.html(), /<mark>two-<\/mark> <mark>or<\/mark> <mark>three-wheeled<\/mark>/u);
  }
}));

test("animal-drawn headword highlights the printed break independently of its redirect", () => withOriginalBuild(original => {
  for (const bundle of [script, original]) {
    const printed = open("animal- drawn NEC V80.9", bundle);
    const official = open("animal-drawn NEC V80.9", bundle);
    const copied = open("animal‑drawn NEC V80.9", bundle);
    const copiedPrint = open("animal‑ drawn NEC V80.9", bundle);
    assert.match(printed.count(), /命中 \d+ 条/u);
    for (const result of [official, copied, copiedPrint]) {
      assert.equal(result.html(), printed.html());
    }
    const card = printed.html().split("</article>").find(entry => entry.includes("页1529") && /畜挽<mark>NEC<\/mark>\(另见/u.test(entry));
    assert.match(card, /<mark>animal- drawn<\/mark> <mark>NEC<\/mark> \(see also/u);
    assert.match(card, /<button [^>]*data-focus-position[^>]*>[^<]*.*<mark>animal-drawn<\/mark> vehicle occupant<\/button>/u);
    assert.match(card, /在 ICD-10 类目表中打开 V80\.9/u);
  }
}));

test("the reservoir retains its Chinese blank and explicitly attributed WHO fifth-edition code", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const merged = bundle === script;
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const sources = rows.filter(row => row.name_en === "reservoir");
    assert.equal(sources.length, 1);
    const [reservoir] = sources;
    const parent = rows[reservoir.parent];
    const root = rows[parent.parent];
    assert.deepEqual([reservoir.page, reservoir.level, reservoir.name_zh, parent.name_en, root.name_en],
      [1530, 2, "水库", "in", "Drowning (accidental)"]);
    assert.equal(reservoir.code, merged ? "W73" : "");
    assert.equal(reservoir.who, undefined);
    const editionNote = /中文版原栏空白；编码见 WHO 英文第 5 版（2016）。/u;
    for (const query of ["水库", "reservoir"]) {
      const app = open(query, bundle);
      assert.match(app.count(), /命中 1 条/u);
      assert.equal(/code=W73"/u.test(app.html()), merged);
      assert.equal(editionNote.test(app.html()), merged);
      assert.doesNotMatch(app.html(), /<time /u);
      app.click(reservoir.parent, "data-pos");
      const childCard = app.html().split('data-pos="' + reservoir.index + '"')[1].split('</div>', 1)[0];
      assert.equal(editionNote.test(childCard), merged);
    }
    assert.equal(/命中 1 条/u.test(open("reservoir W73", bundle).count()), merged);
  }
}));

test("the printed p1479 respiratory Obstruction branches retain both uncoded 被 qualifiers", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const sources = rows.filter(row => row.page === 1487 && row.level === 2 && row.name_en === "by");
    assert.equal(sources.length, 4);
    for (const title of ["respiration", "air passages, larynx, respiratory passages"]) {
      const row = sources.find(child => rows[child.parent].name_en === title);
      assert.ok(row);
      assert.equal(rows[rows[row.parent].parent].name_en, "Obstruction");
      assert.equal(row.name_zh, "被");
      assert.equal(row.code, "");
      assert.ok(row.children.length >= 3);
      const app = open(title, bundle);
      app.click(row.parent, "data-pos");
      assert.match(app.html(), /<span class="child-zh">被<\/span><span class="child-en">by<\/span>/u);
    }
  }
}));

test("ranges in labels match typographic variants without assigning their member codes", () => withOriginalBuild(original => {
  for (const bundle of [original, script]) {
    const ascii = open("X60-X84", bundle);
    assert.match(ascii.count(), /命中 \d+ 条/u);
    for (const dash of ["–","‑","—","−"]) assert.equal(open("X60" + dash + "X84", bundle).html(), ascii.html());
    assert.match(ascii.html(), /<mark>X60[-–]X84<\/mark>/iu);
    assert.doesNotMatch(open("X60", bundle).html(), /title="在 ICD-10 类目表中打开 Y87\.0"/u);
  }
}));

test("W26 amendments restore the actual original rather than another intermediate code", () => withOriginalBuild(original => {
  const records = js => JSON.parse(js.match(/const DATA = (\[.*\]);/u)[1]);
  const old = records(original), merged = records(script);
  const targets = merged.filter(row => /^W26\.[089]$/u.test(row.code));
  assert.equal(targets.length, 17);
  for (const row of targets) {
    const source = old.find(r => r.page === row.page && r.confidence === row.confidence && r.name_en === row.name_en);
    assert.ok(source && ["W26", "W45", "W49"].includes(source.code));
    assert.equal(row.who.previous.code, source.code);
    assert.equal(row.who.date, "2016-01");
  }
  for (const [page, name, base, final] of [
    [1543, "rickshaw – see also Accident, transport, pedal cyclist", "V09.9", ""],
  ]) {
    const before = old.find(r => r.page === page && r.name_en === name), after = merged.find(r => r.page === page && r.name_en === name);
    assert.equal(before.code, base); assert.equal(after.code, final);
    assert.ok(after.editionSupplement); assert.equal(after.who, undefined);
    if (name.startsWith("rickshaw")) assert.ok(after.children.some(i => merged[i].code === "V19.9"));
  }
}));

test("four original bare categories recognize printed .- notation without new historical assignments", () => withOriginalBuild(original => {
  const records = js => JSON.parse(js.match(/const DATA = (\[.*\]);/u)[1]);
  for (const c of ["W26","W46","X34","X88"]) {
    const positions = js => Array.from(open(c+".-", js).html().matchAll(/data-feedback-position="(\d+)"/gu), m => Number(m[1])).sort((a,b)=>a-b);
    for (const js of [original,script]) assert.deepEqual(positions(js),records(js).filter(r => r.code === c || r.code === c+".-").map(r=>r.index));
  }
}));

test("source vs undated fifth-edition structures, supplemental wording and assignments", () => withOriginalBuild(original => {
  for (const js of [original,script]) {
    const merged = js === script;
    const rows = JSON.parse(js.match(/const DATA = (\[.*\]);/u)[1]);
    const one = (p, en, code) => {
      const hits = rows.filter(r => r.page === p && r.name_en === en && (code === undefined || r.code === code));
      assert.equal(hits.length, 1, p + "/" + en);return hits[0];
    };
    const cg = (p,en,c) => rows[one(p,en,c).parent]?.name_en;
    assert.equal(cg(1500,"band (industrial)"), merged ? "saw" : "sawing machine, metal");
    assert.match(cg(1514,"uncontrolled","X01"), merged ? /^bonfire/u : /^lighter/u);
    assert.equal(cg(1514,"by hot objects, hot vapor, or steam","Y27"), "undetermined whether accidental or intentional");
    assert.match(cg(1558,"underwater","Y36.0"), merged ? /^blast/u : /^explosion/u);
    const crowd = one(1524,"as, or caused by, a crowd or human stampede (with fall)","W52");
    const before = one(1524,"before moving object, train, vehicle");
    assert.equal(crowd.index < before.index, merged);
    assert.equal(cg(1527,"place (see also Heat)","X30"), merged ? "hot" : "heat (excessive) (see also Heat)");
    const food = rows.find(r=>r.page===1533 && r.confidence===0.9465116858482361 && r.code === "W79");
    assert.equal(rows[food.parent].name_en, merged ? "causing suffocation NEC" : "vomitus");
    assert.equal(food.who, undefined);
    assert.equal(one(1550,"under 20mg/100ml","Y90.0").name_zh,"低于20mg/100ml");
    assert.match(open("under 20mg/100ml Y90.0",js).count(), /命中 [1-9]/u);
    assert.equal(one(1550,"240 mg/100ml or more","Y90.8").name_zh,"240mg/100ml或以上");
    assert.match(open("or more Y90.8",js).count(), /命中 [1-9]/u);
    const mis = one(1489,"misadventure to patient during medical or surgical procedure (classifiable to Y60–Y69)","Y88.1");
    assert.match(mis.name_zh,/Y60-Y69/);
    assert.doesNotMatch(JSON.stringify(mis),/T69/);
    assert.doesNotMatch(open("T69",js).html(),/Y88\.1/);
    const bite=one(1531,"venomous (see also Contact, with, by type of bite)","X29");
    assert.equal(!!bite.editionSupplement,merged);assert.equal(bite.who,undefined);
    assert.ok(one(1542,"téléférique","V98"));
    assert.match(open("tique V98",js).count(), /未找到/u);
    assert.equal(one(1488,"by").name_zh,"被"); assert.equal(one(1549,"motor").name_zh,"机动");
  }
}));

test("bilingual-edition source search keeps historical and current assignments separate", () => {
  const rickshaw = open("rickshaw V09.9");
  assert.match(rickshaw.count(), /命中 [1-9]/u);
  assert.match(rickshaw.html(), /class="who-historical-code"[^>]+code=V09\.9[^>]+中文版原栏编码/u);
  assert.doesNotMatch(rickshaw.html(), /<time /u);
  assert.match(open("被驱赶 V06").count(), /未找到/u);
  assert.match(open("有人骑乘 V06").html(), /class="card"/u);
  assert.match(open("有人骑乘 被驱赶 V06").count(), /未找到/u);
  assert.match(open("vehicle NEC V89.3/V89.9").count(), /未找到/u);
  const bite = open("venomous X25").html();
  assert.doesNotMatch(bite, /中文版此行 X29/u);
});

test("vehicle NEC base correction and cable car hierarchy are identical in both views", () => withOriginalBuild(original => {
  for (const bundle of [original,script]) {
    const rows = JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const find = (page, name) => {
      const matching = rows.filter(r => r.page === page && r.name_en === name);
      assert.equal(matching.length, 1, name);
      return matching[0];
    };
    const vehicle = find(1537, "vehicle NEC");
    assert.equal(vehicle.code, "V89.9");
    assert.match(rows[vehicle.parent].name_en, /^Accident \(to\)/u);
    assert.equal(vehicle.editionPrior, undefined);
    assert.equal(vehicle.editionSupplement, undefined);
    assert.equal(vehicle.who, undefined);
    assert.match(open("vehicle NEC V89.3", bundle).count(), /未找到/u);
    assert.match(open("vehicle NEC V89.9", bundle).html(), /code=V89\.9/u);
    const car = find(1543, "car");
    const cable = find(1543, "cable car (on rails)");
    const off = find(1543, "not on rails");
    assert.equal(rows[cable.parent].name_en, "occupant (of)");
    assert.equal(cable.parent, car.parent);
    assert.equal(off.parent, cable.index);
    assert.deepEqual([cable.level, off.level, cable.code, off.code], [3, 4, "V82.9", "V98"]);
  }
}));

test("the bayonet contact amendment is distinct from fifth-edition W26.8", () => withOriginalBuild(original => {
  for (const bundle of [script,original]) {
    const rows=JSON.parse(bundle.match(/const DATA = (\[.*\]);/u)[1]);
    const row=rows.find(r=>r.page===1497 && r.name_en==="bayonet (see also Bayonet wound)");
    assert.equal(row.code,bundle===script?"W26.0":"W26");
    assert.equal(row.editionSupplement,bundle===script?"bayonet-fifth-edition":undefined);
    if(bundle===script) {
      assert.match(open("bayonet W26.0",bundle).html(), /第 678 页此行列 W26\.8/u);
      assert.doesNotMatch(open("bayonet W26.8",bundle).html(), /第 678 页此行列/u);
    }
  }
}));
