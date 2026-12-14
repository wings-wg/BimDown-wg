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

`engineering-capabilities <目录或 ZIP>` 以当前 BIMDown 模型为输入，按支持的 PAL 工具配方统计对象数、复核输入覆盖、缺项、冲突和楼板实体面观测。工程版本和输入摘要随本地 JSON 输出。复核输入计数用于编译选型，逐对象适用性和复核指纹在执行前诊断中另行校验。

```bash
node cli/dist/cli.js engineering-catalog sample_data/rac_advanced --scope global --table level
node cli/dist/cli.js engineering-check research/benchmarks/overlap-input.json --diagnose
node cli/dist/cli.js engineering-rule-set research/benchmarks/scalar-rule-set.json research/benchmarks/scalar-evidence-set.json --diagnose
```

`engineering-catalog` 在指定目录和对象表上生成作用域清单、重复 ID、缺失文件及内容摘要。根目录下的工程证据引用按观测、量测和适用性列出绑定状态。旧包缺证据时仍可检查对象目录。版本匹配只确认包级关联，工程口径、量测复核和指纹仍由各任务验证。网页核查与问答使用同一个对象索引，面积 CLI 与目录命令共用目录和 ZIP 读取。

`--diagnose` 只检查准入条件。批次返回工具 ID、版本及输入要求。标量规则包再按规则和模型对象分别报告证据及适用性状态。几何合法性、阈值和分摊守恒等计算结果由执行阶段给出。

`engineering-rule-set --diagnose` 的 `worklist` 统计九种诊断状态，并为受阻对象记录一项当前优先动作、规则版本、作用域和对应字段。旧版适用性要求重新绑定，未确认量测要求补证，量纲不匹配要求复核取数。已就绪、可派生及明确不适用的对象无需任务。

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

### JG-07 楼板保护层设计设置

```powershell
node cli/dist/cli.js engineering-slab-cover new-export jg07-input.json --baseline old-export -o jg07-update.json
```

输入含 `rule`、`scope` 和可选的 `acceptance`。规则填写 `id: "JG-07"`、`source: {document, locator, text}`、`minimumMm`、`applicability` 和 `reviewer`。最低值须与经过项目复核的单一毫米下限一致。作用域逐板面记录 `object: {scope, table: "structure_slab", id}`、`revitUniqueId`、`face`（`top`、`bottom`、`other`）、`decision`（`applies` 或 `excluded`）及来源 `source`。采用同一输入中的各面时，需复核它们适用同一下限。

省略 `--baseline` 时执行设计值比较。提供基线时，`acceptance` 须含 `id`、`actor`、`time` 和逐面的 `references`，每项为 `{revitUniqueId, face, status, source}`。命令使用同一规则比较两版，验收新增结果和既有结果，写入更新台账、回退目标摘要或拒绝原因。结果覆盖指定板面的模型设计设置。

### JG-07 梁板柱墙混凝土强度等级

```powershell
node cli/dist/cli.js engineering-structural-concrete-grade new-export jg07-grade.json --baseline old-export -o jg07-grade-update.json
```

规则填写 `id: "JG-07"`、`source: {document, locator, text}`、`minimumGrade`、`basis`、`applicability` 和 `reviewer`，等级与已审核摘录中的单一 C 等级下限一致。逐构件作用域填写 `{object, revitUniqueId, decision, source, materialUniqueId, gradeSource}`。表可选 `beam`、`structure_slab`、`structure_column` 及 `structure_wall`，`decision` 取 `applies` 或 `excluded`。不同适用下限分开运行。两版验收填写 `acceptance: {id, actor, time, references}`，各参考项为 `{revitUniqueId, status, source}`。旧命令名 `engineering-slab-concrete-grade` 可继续使用。

```bash
node cli/dist/cli.js engineering-update append request.json -o ledger-1.json
node cli/dist/cli.js engineering-update append change.json --ledger ledger-1.json -o ledger-2.json
node cli/dist/cli.js engineering-update status ledger-2.json
```

每个事件记录 `id`、`requestId`、`actor` 和 `time`。请求指定 `channel`（`data`、`tool` 或 `program`）、`baseline`、`trigger` 和 `acceptance`。变更登记 `version`、`artifact` 和 `validation`。观测登记同一 `version`、`report`（可用基准的 `reportDigest`）和 `result`。回退登记 `restoredVersion` 和 `reason`，拒绝登记 `reason`。事件校验通过后写出新台账版本。复验、审批、程序发布和实际恢复由对应流程执行，台账记录这些操作的依据和结果。

### JT-11 防护补证复验

```bash
node cli/dist/cli.js engineering-update window-guard \
  research/benchmarks/jt11-window-study.json \
  research/benchmarks/jt11-window-guard-supplement.json \
  -o /tmp/jt11-guard-update.json
```

[补证输入](../../../research/benchmarks/jt11-window-guard-supplement.json) 指定缺证阶段、受影响窗的 `scope/table/id`、已复核的防护状态与来源，以及用于验收的参考结论和净高。前后快照共用同一参考，因此补证前的目标缺证会体现为尚未达到验收参考。数据更新验收要求该窗变为预期的通过或不通过、其余配对项保持一致、两个快照均可复算。通过复验返回 0，拒绝返回 1 并保留配对诊断。

报告包含 `baseline`、`candidate`、`comparison`、`ledger` 和 `rollbackTarget`。前后快照可各自保存后交给 `engineering-study replay` 或 `compare`。回退目标对应冻结基线的证据和报告摘要。命令在快照中试算，项目数据发布与实际回退由工程流程执行。

### JT-11 执行后核验

外窗执行报告的 `executionValidations` 按规则版本记录实际工具输出和校验结果。C3-07 从已采用的原始量测、单位及防护证据重核净高、触发条件和防护判定。工具故障记为 `execution-failed`，输出核对失败记为 `verification-failed`。两者影响的外窗保留无法判断。C3-08 核对证据图的模型版本、依赖引用和结果节点。七窗基准复算的 `validation` 另记录报告摘要核验结果，历史快照仍按原报告字段核验。

共用输出验证器支持在依赖顺序下检查各节点的结果，并在上游输出失效时阻止采用下游结果。JT-11 的执行后核验记录含 `compound.plan` 和 `compound.intermediate`。计划先运行 `window-sill-threshold@1`，输出米制净高与触发条件。通过输出核验后，防护工具才读取该中间结果和已复核的防护证据。原 `executionPlans` 字段保留单步视图供历史报告读取。

### JT-11 规则 v1

```bash
node cli/dist/cli.js engineering-window-rule research/benchmarks/jt11-window-rule-source.json -o /tmp/jt11-candidate.json
node cli/dist/cli.js engineering-window-rule research/benchmarks/jt11-window-rule-source.json --reviewer '合成算例审核' -o /tmp/jt11-reviewed.json
node cli/dist/cli.js engineering-window-sill <BIMDown目录或ZIP> /tmp/jt11-reviewed.json --diagnose
```

输入包含条款编号、适用说明及原文的文件、版次和位置。编译器接受完整的外窗窗台净高严格低于限值时须设防护的句式。遗漏防护要求、触发条件含等号或另有未表达的例外时要求澄清。输出规则包可供网页导入，省略 `--reviewer` 时生成候选。工程使用时，审核人确认原文来源和项目适用说明。规则版本绑定完整规则内容，变更后按新版本复核逐窗适用性。旧版规则和已冻结的复算快照仍可读取。

### 批量冻结规则 v1

```bash
node cli/dist/cli.js engineering-rules compile research/benchmarks/engineering-rule-package-source.json -o /tmp/engineering-rules-v1.json
node cli/dist/cli.js engineering-rules verify /tmp/engineering-rules-v1.json
```

[合成来源清单](../../../research/benchmarks/engineering-rule-package-source.json) 含六种类型。每项填写 `profile`、内嵌的 `source` 或相对清单文件的 `sourceFile`。逐项填写 `reviewer` 才生成审核版。待审核条款仍随包保留。编译遇到重复编号、类型不匹配或原文冲突时，报告对应条款并停止输出。

验证命令先核对整包摘要，再校验逐条原文、版本和审核状态，列出审核条数及待审核条数。网页可直接导入冻结包，保留候选供查看。已审核条款按现有流程绑定项目证据，门净宽和楼板仍需匹配已启用的工具。

### GG-02 规则 v1

```bash
node cli/dist/cli.js engineering-stretcher-elevator-rule research/benchmarks/gg02-stretcher-elevator-rule-source.json --reviewer '合成算例审核' -o /tmp/gg02-reviewed.json
```

规则包要求明确每个设电梯的住宅单元及最低台数，保留条文、位置、版次和分组范围。省略 `--reviewer` 生成待审核候选。网页导入审核包后，同时保存当前版本的项目适用性、全项目住宅单元清单和各组电梯清单。采用的清单在 `countInventories.stretcher-elevators.ruleBinding` 记录对应规则。报告保留独立总数来源及轿厢、井道、开门净宽的逐台复核依据。

### GG-07 规则 v1

```bash
node cli/dist/cli.js engineering-stair-headroom-rule research/benchmarks/gg07-stair-headroom-rule-source.json --reviewer '合成算例审核' -o /tmp/gg07-reviewed.json
```

规则包要求分别给出梯段和平台净高下限，支持 m 和 mm，保留原文位置、版次及分档限值。省略 `--reviewer` 生成待审核候选。审核包可导入网页。逐部件确认当前规则版本的适用性，并登记同一测点下的最低垂直净高、结构和管线障碍覆盖。换版后重新确认逐部件适用性。

### JT-12 规则 v1

```bash
node cli/dist/cli.js engineering-door-width-rule research/benchmarks/jt12-door-width-rule-source.json --reviewer '合成算例审核' -o /tmp/jt12-reviewed.json
```

输入须完整列出户门、居室门、厨房门和卫生间门的有效通行净宽下限。编译冻结条文位置、版次及每档限值，支持 m 和 mm。省略 `--reviewer` 生成待审核候选。网页导入审核包及已启用的净宽工具后，按规则版本确认逐门适用性、用途、开启角、测线及量测来源。报告可回查当前门采用的原文分档限值。

### JT-02 规则 v1

```bash
node cli/dist/cli.js engineering-clear-height-rule research/benchmarks/jt02-clear-height-rule-source.json --reviewer '合成算例审核' -o /tmp/jt02-reviewed.json
```

规则包接受完整的合成条文句式，覆盖普通卧室与起居室的常规完成面净高、局部下限、严格低于常规限值的面积比例及坡屋顶另查。面积比例以该房间使用面积为分母。省略 `--reviewer` 可生成候选。将审核包导入网页后，按当前规则版本保存逐房间复核，填写共同使用面积边界。规则来源变化后，逐房间重新复核。[合成条文](../../../research/benchmarks/jt02-clear-height-rule-source.json)

### JG-03 结构层厚度执行计划

```bash
node cli/dist/cli.js engineering-slab-thickness research/benchmarks/jg03-slab-thickness.json -o /tmp/jg03-report.json
```

在同一命令上加 `--diagnose` 可单独重诊输入所指的楼板。输出含对象、规则版本、依赖图，以及到每个阻塞节点的最短路径、字段和动作。退出 0 表示可派生，退出 1 表示受阻。补齐对应输入后重新诊断，去掉选项可运行厚度计算。

输入提供已复核规则、模型版本、分作用域的楼板编号、对应规则版本的适用性确认，以及同一测点和高程基准的已复核顶、底结构层高程。高程各自支持 m 或 mm。报告保留原始输入、米制厚度、限值判定及 C3-07/C3-08 核验记录。通过时退出码为 0，不通过或无法判断时为 1。随仓库提供的算例使用合成规则和量测。

### JG-03 规则 v1

```bash
node cli/dist/cli.js engineering-slab-thickness-rule research/benchmarks/jg03-slab-thickness-rule-source.json --reviewer '合成算例审核' -o /tmp/jg03-reviewed.json
```

编译器接受完整的非悬挑现浇实心楼板有效结构层厚度下限原文，记录来源版次、限值和已注册的顶底高程差工具版本。省略 `--reviewer` 生成待审核候选。将规则包的 `rules[0]` 放入 `engineering-slab-thickness` 执行输入的 `rule`，在适用性证据中记录相同规则版本和范围。网页可导入同一个规则包，并要求该工具已启用。规则换版后需重新确认逐板适用性。

### GG-12 防火门证据预检

```bash
bimdown engineering-door-fire-preflight <project-dir-or-zip> -o door-fire-preflight.json
```

预检按楼层目录、`door` 表和门 ID 枚举对象。报告为 C2 `FeasibilityReport`，每条发现记录对象、状态和补证动作。同版且唯一的 Revit 或 IFC 原始观测附带 `engineering_evidence.json` 中的数组索引，供定位来源。版本失配和重复观测不返回原值。JSON 输出成功时命令返回 0，待处理事项由报告状态表示。

耐火等级保留原始字符串，自闭配置保留显式 `false`。预检区分缺项、无效观测及实例与类型值冲突。相邻空间需要在同一项目包中唯一定位。Revit 的项目阶段和房间侧、IFC 的空间边界分别保留原记录，供人工确认。找到相邻空间只代表定位成功，空间用途、方向和条款范围仍待复核。即使原始字段齐备，仍返回 `applicability-unconfirmed`。报告可交给 `buildFeasibilityWorklist` 提取当前补证动作。

### GG-12 已复核的防火门设计配置核查

```bash
bimdown engineering-door-fire-preflight <project-dir-or-zip> -o door-preflight.json
bimdown engineering-door-fire-rule criteria.json --reviewer "<审核人>" -o door-rule.json
bimdown engineering-door-fire-check <project-dir-or-zip> door-rule.json door-reviews.json -o door-report.json
```

`criteria.json` 包含 `id: "GG-12"`、项目采用的 `source: {document, locator, edition, text}`、适用范围 `applicability`、等级依据 `ratingBasis`、明确认可的 `acceptedRatings`、明确判为不满足的 `rejectedRatings` 及布尔值 `selfClosingRequired`。项目审核人负责确认这些条件及例外与采用依据一致。命令冻结经人工解释的配置。未提供审核人时，仅生成候选规则。等级按项目核定的原文值比较，清单外的等级保留为无法判断。

`door-reviews.json` 填入预检报告的 `modelVersion`、冻结规则的 `version`（写入 `ruleVersion`）和 `reviews` 数组。每条复核含 `object: {scope, table: "door", id}`、`reviewer`、`applicabilitySource` 和 `decision`（`applies` 或 `excluded`）。适用门另填 `phase`、`adjacentSpaceUse`、`fireRating: {value, basis, source}`。规则要求自闭时再填 `selfClosing: {value, source}`，其中 `value` 为布尔值。字段存在原始观测冲突，或采用值与原观测不同时，在对应字段中填写 `conflictResolution`，记录复核采用依据。缺少模型观测时，可引用独立的设计图纸或门表完成复核。

报告逐门保留判定、复核来源、适用性和采用版本。有不通过或无法判断时，命令返回 1，同时保留报告。适用性只有经明确复核排除才记为不适用。执行针对设计配置，实物安装和实际防火性能继续由工程人员确认。

网页保存到项目的逐门复核放在根目录 `door_fire_reviews.json`。该文件使用 `{version: 1, packets: [...]}`，每个复核包保留原有模型指纹、冻结规则版本和逐门记录。这个文件独立于工程观测，保存复核不会改变其所绑定的模型指纹。同一版本更新时保留其他版本。已保存的项目目录或重新导出的 ZIP 可省略外部复核包参数：

```bash
bimdown engineering-door-fire-check <project-dir-or-zip> door-rule.json -o door-report.json
```

CLI 只采用与当前模型快照和所选规则版本均匹配的项目复核包。

### GG-12 离线复算

```bash
bimdown engineering-door-fire-check <project-dir-or-zip> door-rule.json --replay gg12-replay.json -o door-report.json
bimdown engineering-door-fire-replay gg12-replay.json -o gg12-replay-result.json
```

也可以在核查命令中显式指定外部逐门复核包。导出包保存当次读取的项目元数据、楼层、门与空间表、工程证据、实际采用的冻结规则与逐门复核，以及原报告摘要。明确缺失的文件以 `null` 保存。复算只读取包内快照，校验包摘要、文件清单、模型版本和重算报告摘要。复算命令的退出状态表示复算是否一致，个别门的工程判定保留在复算报告。复算包上限为 50 MiB。

### GG-12 两版复算对比

```bash
bimdown engineering-door-fire-compare baseline-replay.json candidate-replay.json -o door-fire-comparison.json
```

命令先分别复算并核对原报告指纹。对照使用作用域、表和门 ID。同一模型快照可直接按作用域配对。模型快照变化时，同一作用域键还须对应两版中均唯一且一致的 Revit UniqueId 或 IFC GlobalId。缺少可靠源身份、同表编号重复等情况列入身份待核。仅在一版出现的对象列为新增或移除。两版均保留未定位的核查项。

报告分列判定、诊断原因、分项检查、复核记录和门观测的变化。模型和规则版本分别列出。判定变化计数的范围为已确认配对的门，比较结果可供后续结合工程基准评估。

### GG-12 补证验收与台账

```bash
bimdown engineering-update door-fire-review baseline-replay.json candidate-replay.json acceptance.json -o acceptance-result.json
```

`acceptance.json` 填写 `id`、`actor`、`time`、`object: {scope, table: "door", id}` 以及 `reference: {outcome, source}`。参考判定为 `pass`、`fail` 或 `not-applicable`，来源应为独立复核。可用 `--ledger <file>` 带入已有台账。

两版复算包须均能复现各自的原报告。验收固定模型快照和冻结规则，只允许更新指定门的复核。目标门须从无法判断转为与独立参考一致的状态，其他门的复核、判定及未定位结果须保持一致。补证验收与门本身的判定分别记录。两版有效但验收条件未满足时仍输出拒绝记录，命令返回 1。复算包无效时返回具体错误。

输出中的 `ledger` 可交给 `engineering-update status` 查询。需要登记回退时，用 `engineering-update append` 追加 `rollback` 事件，`restoredVersion` 使用 `rollbackTarget.bundleDigest`，据此定位原基线复算包。验收与回退登记均只产生报告和台账。
