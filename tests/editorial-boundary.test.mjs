import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { printedAliases, projectRules } from "../scripts/project-rules.mjs";

test("template contains no individual index rules", () => {
  const html = readFileSync("template/index.template.html", "utf8");
  assert.doesNotMatch(html, /VERIFIED_REFERENCE_TARGETS|MISADVENTURE_ROOT|warMissileSource|misadventure|missile|animal|right-of|editionSupplement|fifth-edition|陆地运输意外事故表|药物和化学制剂表|target_page_|[vwxy]\d\d\b/iu);
  assert.doesNotMatch(html, /\.(?:page|code|name_zh|name_en)\s*[!=]==?\s*(?:["']|\d)/u);
});

test("projection requires complete, active and unique paths and safe literals", () => {
  const row = {page:1, level:0, name_zh:"甲", name_en:"A", code:"", parent:null};
  const path = [[1,0,"甲","A",""]];
  const link = {source:null, phrases:["Alias"], target:path};
  const index = {tables:[]};
  const run = (rows, links = [link], rules = index) => projectRules(rows, links, rules, {}, true);
  assert.deepEqual(run([row]).references, [["*", "Alias", 0]]);
  for (const rows of [[], [row,row], [{...row,who:{action:"delete"}}]])
    assert.throws(() => run(rows), /one active reference/);
  assert.throws(() => run([row], [{...link,source:path}]), /Circular/);
  assert.throws(() => run([row], [link,{...link,phrases:[" alias "]}]), /Duplicate/);
  assert.throws(() => run([row], [link], {...index, tables:[[["x"],"javascript:x"]]}), /destination/);
});

test("both entry builds reject a stale source and duplicate metadata slots", () => {
  const dir = mkdtempSync(join(tmpdir(), "eindex-boundary-"));
  try {
    for (const file of ["data","scripts","template","target_page_1541.jpg"])
      cpSync(file, join(dir,file), {recursive:true});
    const file = join(dir,"data/reference-rules.json");
    const links = JSON.parse(readFileSync(file));
    links.find(rule => rule.source).source.at(-1)[2] += "!";
    writeFileSync(file, JSON.stringify(links));
    const check = pattern => {
      for (const args of [[],["--original"]]) {
        const result = spawnSync(process.execPath, ["scripts/build.mjs",...args], {cwd:dir,encoding:"utf8"});
        assert.notEqual(result.status,0);
        assert.match(result.stderr,pattern);
      }
    };
    check(/one active reference/);
    cpSync("data/reference-rules.json",file);
    const template = join(dir,"template/index.template.html");
    writeFileSync(template,readFileSync(template,"utf8")+"__INDEX_RULES__");
    check(/exactly one template slot/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("print aliases require a bare source assignment and exclude suspended compounds", () => {
  const codes = ["V40","W01","X49","Y34","Y70","Y82","V98","V99","Y66","Y69","Y86",
    "Y95","Y96","Y97","Y98","W26.0","X59.9","Y06.1","W29.-","W00/W01",""];
  const rows = codes.map(code => ({code, english:"two- or three-wheeled, left- and right, W90"}));
  rows.push({code:"W01",english:"open- ended, open- ended, a.*- word"});
  assert.deepEqual(printedAliases(rows), {
    categories:["v40","w01","x49","y34","y70","y82"], breaks:[["open","ended"]]
  });
});

test("review new printed forms before expanding the search vocabulary", () => {
  const html = readFileSync("dist/index.html","utf8");
  const { categories, breaks } = JSON.parse(html.match(/const rules = (.*);/u)[1]);
  assert.equal(categories.length,277);
  assert.deepEqual(breaks,[["animal","drawn"],["right-of","way"]]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync("data/index-rules.json"))),["tables"]);
});
