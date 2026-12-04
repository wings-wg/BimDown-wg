# Engineering MVP：首批契约闭环

当前确定性链路支持手工审核的标量核查、面积分摊计划和跨层空间投影叠合。三种任务复用批次入口和执行前诊断契约。BIMDown 目录与 ZIP 可由对象目录检查，正式计算继续由各任务提供已审核输入。

构建后，从根目录执行：

```bash
node cli/dist/cli.js engineering-check research/benchmarks/scalar-input.json -o /tmp/engineering-report.json
```

输入为cases数组，每项包含rule和可选datum。示例包含有意不通过和无法判断的案例，因此命令写报告后退出码为1。全部通过才为0；输入契约异常也为1。

Rule 声明 ID、版本、审核状态、原文来源、适用条件、工程概念、单位、比较符和阈值。调用方须先确认对象适用性。候选规则在审核后才执行。标量比较支持 `>=`、`<=`，规则单位为 `m`、`m2` 或 `year`，其中 `year` 的阈值和证据均须为正整数。结构设计工作年限采用 `structure.minimum-design-working-life` 及 `year`，调用方提供覆盖全部适用住宅结构的已复核最短年限及来源。

Datum声明scope/table/id、concept、unit、value、source、modelVersion、confirmed。毫米/平方毫米可归一至米/平方米。concept必须精确匹配；存在数值但概念不同仍拒绝执行。confirmed是外部确认声明，系统不能自行证明其真实性。暂不支持从其他concept派生。

输出为pass/fail/indeterminate，诊断保留缺失、语义不匹配、待澄清或不支持原因；成功执行保留对象、数据来源、模型版本、规则/工具版本、原始及归一值。尚无模型哈希或完整证据图。

## 独立规则包与证据清单

```bash
node cli/dist/cli.js engineering-rule-set research/benchmarks/scalar-rule-set.json research/benchmarks/scalar-evidence-set.json
```

规则包的 `rules` 沿用标量规则，加上 `targetTable`。每个规则 ID 在规则包内唯一。证据清单声明 `modelVersion`，在 `targets` 中按 `scope/table/id` 列出对象、带来源的 `measurements`，以及绑定规则 ID 和版本的 `applicability` 确认记录。执行器按表筛选目标，按工程概念选用已确认的测量，同一份测量可以被多条规则引用。修改阈值、运算符或适用条件时应更新规则版本并复核对应的适用性记录。

只有确认适用且有匹配证据的对象才进行比较。已确认排除的对象记为 `not-applicable`。未审核规则、缺少适用性确认、缺少测量或表内无目标均记为 `indeterminate`。报告中的结果仅覆盖提供的对象清单，当前不自动证明整栋模型的覆盖完整性。报告含 `fail` 或 `indeterminate` 时退出码为 1。命令尚未从 Excel 生成规则或从 BIMDown 自动提取证据。

样例使用合成层高证据。3000 mm 在配置下限 3 m 时通过，净高证据不能替代建筑层高，屋面标高点有显式排除记录。下限改为 3.1 m 后，使用同一测量可得到不通过。数值用于验证配置行为，正式项目需审查规范版本、适用条件和取数口径。

## 面积分摊

```bash
node cli/dist/cli.js engineering-check research/benchmarks/allocation-input.json
```

在同一个 `cases` 数组中用 `tool: "area-allocation"` 提交面积用例。声明模型版本、`unit: "m2"` 和已确认的 `AreaInput`。坐标环使用米；每个分户须有显式面积分项。输入内节点和分项 ID 各自唯一，报告中的引用与该输入快照绑定。原有 `area-project` 仍可直接读取BIMDown项目。

计算状态为 `success`、`input-incomplete` 或 `failed`。报告记录工具版本、规则来源、模型版本、分项与分摊明细，以及建筑面积守恒残差和有限数值校验。输入摘要是对 `JSON.stringify(input)` 计算的SHA-256，复算需保留原始计划。批次全部通过或成功时退出码为0。

合成算例中，A的外环70 m²减去洞口10 m²得60 m²，B为40 m²。上级分摊池的10 m²和下级池的20 m²合计30 m²，按60:40分配后两户分别为78 m²和52 m²。合计130 m²。验证记录见 [STATUS](../../../research/STATUS.md)。

## 跨层空间投影叠合

```powershell
node cli/dist/cli.js engineering-check research/benchmarks/overlap-input.json -o overlap-report.json
```

在 `cases` 中使用 `tool: "space-overlap"`。规则沿用审核后的标量规则结构，`concept` 为 `space.projected-overlap-area`，规则单位为 `m2`。提交两个已确认的XY多边形，声明同一模型版本、共享平面坐标系和坐标单位 `m` 或 `mm`。对象引用使用楼层作为 `scope`，不同楼层允许相同的表内短ID。坐标环须闭合，首环为外环，其余为孔洞。

报告保留输入轮廓、对象、来源和以米为单位的交集 MultiPolygon，以及交叠面积和阈值。边或点接触的面积为0；缺少输入、未经确认或几何无效时返回 `indeterminate`。工具检查交叠面积有限且不超过任一输入轮廓面积，并使用规则指定的比较符直接比较阈值。算例的矩形交集为7.5 m²，扣除1 m²洞口得6.5 m²，高于合成上限5 m²，所以写出报告并返回退出码1。

调用方负责选择适用对象、确认楼层关系和对齐XY坐标。当前仅计算两轮廓的平面投影交集，尚未实现自动模型选取、楼层关系推断或三维碰撞核查。

## 共用对象目录和执行前诊断

```bash
node cli/dist/cli.js engineering-catalog sample_data/rac_advanced --scope global --table level
node cli/dist/cli.js engineering-check research/benchmarks/overlap-input.json --diagnose
node cli/dist/cli.js engineering-rule-set research/benchmarks/scalar-rule-set.json research/benchmarks/scalar-evidence-set.json --diagnose
```

`engineering-catalog` 在指定目录和对象表上生成作用域清单、重复 ID、缺失文件及内容摘要。根目录下的工程证据引用按观测、量测和适用性列出绑定状态。旧包缺证据时仍可检查对象目录。版本匹配只确认包级关联，工程口径、量测复核和指纹仍由各任务验证。网页核查与问答使用同一个对象索引，面积 CLI 与目录命令共用目录和 ZIP 读取。

`--diagnose` 只检查准入条件。批次返回工具 ID、版本及输入要求。标量规则包再按规则和模型对象分别报告证据及适用性状态。几何合法性、阈值和分摊守恒等计算结果由执行阶段给出。

标量规则包诊断与 Web 核查共用 `FeasibilityReport`。逐对象诊断保存模型、规则版本、作用域、诊断状态和补证动作。标量规则包和 Web 外窗防护记录为 `preflight`。其余 Web 规则从现有核查结果适配诊断，记录为 `result-adapter`。Web 的待编译条款标记为 `rule-binding`。

`engineering-rule-set --project <目录或 ZIP>` 可在诊断及执行前核对已审核清单的模型版本和对象引用。对象须在该版模型中唯一存在，报告附此次取数摘要。清单的适用性、测量确认和业务覆盖仍以任务审核记录为依据。

### JT-11 外窗防护

```powershell
node cli/dist/cli.js engineering-window-sill model.bimdown reviewed-window-rule.json --diagnose -o window-preflight.json
node cli/dist/cli.js engineering-window-sill model.bimdown reviewed-window-rule.json --diagnose --window lv-1/wn-1 -o window-preflight.json
node cli/dist/cli.js engineering-window-sill model.bimdown reviewed-window-rule.json -o window-report.json
```

规则文件为已审核的 `conditional-requirement` 对象，包含 `window-sill-protection` 配方、规则版本、原文来源、适用范围和以米表示的窗台净高触发阈值。命令读取 `global/level.csv`、各楼层的 `window.csv` 和 `engineering_evidence.json`。CLI 与网页共享逐窗证据绑定和防护核查。模型原始窗台参数可供人工取证，准入采用已复核的适用性、起算面、净高和同部位防护证据。

诊断模式只写准入状态。执行模式另写独立判定。诊断含待核对象，或执行含不通过、无法判断时，命令写报告后返回退出码 1。

两种报告都包含 `evidenceGraphs`。每张图的 `modelVersion` 标识取证快照，节点沿 `inputs` 回溯至审核规则、作用域窗对象、采用的适用性和量测记录、限值比较、同部位防护及工具版本。准入节点保存补证原因与定位字段。执行模式追加 `result` 节点。`validateEvidenceGraph` 检查缺失引用、重复节点或依赖及循环。

补证后可使用 `--diagnose --window <楼层 ID/窗 ID>` 复查指定对象。`--window` 可重复使用。报告保留完整模型指纹和本次检查范围，找不到的窗会逐项列出。执行报告的 `executionPlans` 记录规则摘要、模型版本、工具版本及已准入窗绑定的证据节点，计划节点 ID 可关联证据图中的结果。

跨入口回归在构建 CLI、运行 `node web/area/setup.mjs` 后执行：

```powershell
$env:BIMDOWN_WINDOW_CLI = (Resolve-Path 'cli/dist/cli.js').Path
npm --prefix .bimeditor-local exec --workspace=app -- vitest run src/check/window-sill-protection.test.ts
```

## 基准、复算与回归比较

### JT-11 七窗基准

```powershell
node cli/dist/cli.js engineering-study run research/benchmarks/jt11-window-study.json -o jt11-baseline.json
node cli/dist/cli.js engineering-study replay jt11-baseline.json -o jt11-replay.json
node cli/dist/cli.js engineering-study compare jt11-baseline.json jt11-candidate.json -o jt11-changes.json
```

[基准清单](../../../research/benchmarks/jt11-window-study.json) 固定同一模型和规则下的基础导出、原始观测、已复核证据和过期证据。四阶段共 28 项手工参考标注，覆盖准入状态、工程分支、诊断原因和已采用的净高。快照保存模型文本、审核规则、工具版本、报告、计划及摘要，可以脱离 BIMDown 源目录重算。

快照内的 `pairs` 比较不同证据阶段。同一研究和冻结标注的两个快照通过 `compare` 按阶段及楼层、表、ID 配对。引用不同标注的快照会被拒绝。候选偏离参考标注时，命令写出结果并返回退出码 1。七窗基准用于合成开发回归。

### 既有工程基准

```bash
node cli/dist/cli.js engineering-study run research/benchmarks/engineering-study.json -o /tmp/bimdown-baseline.json
node cli/dist/cli.js engineering-study replay /tmp/bimdown-baseline.json
node cli/dist/cli.js engineering-study compare /tmp/bimdown-baseline.json /tmp/bimdown-candidate.json
```

基准用例声明项目组、规则族、开发/历史/留出分组、固定计算输入和参考判定。参考数值及容差可随参考判定保存。运行结果冻结输入、标注、工具版本、诊断、计算记录与摘要。逐例比较要求任务标识、分组和参考值相同，候选可使用新的数据、工具或程序版本。按组输出误放行、误阻断、正确覆盖和数值容差，额外统计历史回归和留出净增益。分母为空时比例为 `null`。仓库样例是公开合成冒烟基准，正式研究留出集需要单独冻结。

## 更新台账

```bash
node cli/dist/cli.js engineering-update append request.json -o ledger-1.json
node cli/dist/cli.js engineering-update append change.json --ledger ledger-1.json -o ledger-2.json
node cli/dist/cli.js engineering-update status ledger-2.json
```

每个事件记录 `id`、`requestId`、`actor` 和 `time`。请求指定 `channel`（`data`、`tool` 或 `program`）、`baseline`、`trigger` 和 `acceptance`。变更登记 `version`、`artifact` 和 `validation`。观测登记同一 `version`、`report`（可用基准的 `reportDigest`）和 `result`。回退登记 `restoredVersion` 和 `reason`，拒绝登记 `reason`。事件校验通过后写出新台账版本。复验、审批、程序发布和实际恢复由对应流程执行，台账记录这些操作的依据和结果。
