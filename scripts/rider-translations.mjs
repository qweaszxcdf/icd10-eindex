// Chinese edition source text is retained; these are translations, not dated WHO updates.
const audited = new Set([
  "1476|2|W55|animal (not being ridden) NEC|动物(不被驱赶)NEC",
  "1476|3|V06|being ridden|被驱赶",
  "1476|1|V06|being ridden|被驱赶(的动物)",
  "1508|1|W55|animal (not being ridden) NEC|动物(不被驱赶) NEC",
  "1508|2|V06|being ridden|被驱赶",
  "1510|1|V80.9|animal (being ridden) (see also Accident, transport)|动物(被驱赶)(另见意外事故，运输)",
  "1510|2|W55|not being ridden|不被驱赶",
  "1521|1|W55|animal (not being ridden) NEC|动物(不被驱赶) NEC",
  "1521|2|V06|being ridden (see also Accident, transport)|被驱赶(另见意外事故，运输)",
  "1539|5|V36|being ridden|被驱赶",
  "1540|5|V82.8|animal being ridden or animal-drawn vehicle|被驱赶的动物或畜挽车",
  "1544|5|V76|being ridden|被驱赶",
  "1545|5|V16|being ridden|被驱赶",
  "1546|5|V26|being ridden|被驱赶",
  "1546|5|V56|being ridden|被驱赶",
  "1548|5|V80.7|being ridden|被驱赶",
  "1548|5|V46|being ridden|被驱赶",
  "1549|4|V06|animal being ridden or animal-drawn vehicle|被驱赶的动物或畜挽车",
  "1549|5|V66|being ridden|被驱赶",
  "1555|1|W55|animal (not being ridden) NEC|动物(不被驱赶)NEC",
  "1555|2|V06|being ridden|被驱赶",
  "1555|1|W55|animal (not being ridden) NEC (see also Struck by, by type of animal)|动物(不被驱赶)NEC(另见击中被，按动物类型)",
  "1555|2|V06|being ridden|被驱赶",
]);
export function applyRiderTranslations(rows) {
  for (const r of rows) {
    if (!audited.has([r.page, r.level, r.code, r.name_en, r.name_zh].join("|"))) continue;
    r.display_zh = r.name_zh.replace("不被驱赶", "无人骑乘").replace("被驱赶", "有人骑乘");
  }
}
