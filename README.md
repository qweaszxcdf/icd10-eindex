# ICD-10 外因索引查询（eindex）

基于 `icd10-drug-index` 的单文件 SPA 架构，数据来自已完成 WHO 对照和索引行重建的外因索引 CSV。

## 功能

- 中文、英文、V/W/X/Y 编码检索
- 多关键词 AND 检索
- 命中词高亮
- 完整父级路径
- 直接子项
- 移动端和深色模式
- `Ctrl+K` / `Command+K` 聚焦
- 词条反馈提交（Cloudflare D1）

## 构建

```bash
npm run build
```

构建产物为 `dist/index.html`，无需运行时依赖。

## 修改数据

替换 `data/eindex.csv`，字段必须为：

```text
image_page,level,chinese,english,code,confidence
```

然后重新执行 `npm run build`。

## Cloudflare Pages

- Build command: `npm run build`

反馈首次启用前执行：

```bash
npx wrangler d1 execute feedback --remote --file=schema.sql
```
- Output directory: `dist`
- Node.js: 20+

## WHO ICD-10 2019 修订

默认构建在原入口 `/` 合并显示已核实的 WHO 第三卷修订。修订显示原值 → 新值与日期，旧码可检索，也可跳转类目表，链接标明为修订前编码；删除项标红，不作为检索命中。底表记录中文版，正式修订与仅有版次对照的差异分别处理。当前为 2,881 条底表记录，合并显示 2,966 条。

- `npm run build -- --original` 生成未叠加修订的底本索引，仅供审计；发布前应重新执行普通构建。
- `npm test` 核对构建、底本保留、历史搜索和展示。
- 修订层只应用到完整匹配的源 CSV、原行和层级。变更来源见 [WHO 修订包](https://www.who.int/publications/m/item/official-who-icd-10-updates-2019-package)和[核对说明](https://github.com/qweaszxcdf/icd10-index/blob/ca32f1828429988adfdd09b3098dbf4e41be9c9a/docs/who-2019-alignment.md#外因与药物组合预览)。不替代国临或医保扩展码表。

### 底表复核（2026-12）

按中文版《ICD-10》第三卷原书双栏核对层级、续行、顺序与录入标点。补入确认的八条漏行，并修正一处父行与下一行的名称、编码串行。编码栏沿用本库现有格式，不批量补写三位类目后缀。

底表改动与 WHO 修订内容分开。修订表的旧来源提交仍用于溯源；构建使用校正后 CSV 的 SHA-256，并逐项核对锚点、父子路径及操作计数。

查询卡片只显示原书印刷页，反馈仍使用扫描 PDF 页码。词条另见不改赋码：爆炸、触电、勒杀和行人碰撞等已核实的参照直接定位相应主词或分支。

## 外因索引的编辑规则

- 在 data/reference-rules.json 中用从根到词条的完整路径指定转见。每级依次为 PDF 页、层级、中文、英文、编码。仅对某来源有效时填写 source 路径，通用目标显式写 null。构建为每版单独定位，禁止保存数组位置。
- data/index-rules.json 只维护跨表链接。构建在应用修订前，从底表适用区间内的裸类目和英文排版断词生成检索别名。新增断词须复核，历史码与子目不扩展为 .-。data/edition-notes.json 维护版次说明，三段式说明中间一项必须与中文版原栏编码一致。正式修订仍由 WHO 投影处理。
- 模板负责通用匹配、展示和交互。印刷页偏移仅用于展示，反馈保留原 PDF 页。修改规则后运行 npm test，并用 node scripts/build.mjs --original 检查原版，最后用 npm run build 恢复合并版。
