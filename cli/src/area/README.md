# 面积测算与分摊

`bimdown area-calculate area-input.json -o area-report.json`

输入示例：仓库 `sample_data/area-example/area-input.json`。输出101户套内90、分摊18、合计108平方米；102户套内110、分摊22、合计132平方米。

这是显式、经人工确认的数据计算模块。规则整理来源为用户提供的《建筑面积分摊》材料第2—6页；不宣称验证了规范现行效力。不会自动从房间名称推断产权、协议、功能区或适用标准。可把输入文件放在解压后的BIMDown项目内，使用模型构件ID作为部位ID或记录在source中；当前命令不自动读取压缩包或Revit模型。

## 输入

- version固定1，confirmed必须true，ruleSource记录审核后的依据。
- 所有输入面积为平方米，rings坐标为米；不随项目元数据自动换算。
- nodes：unit为户，pool为共有面积分摊池，excluded为计入总面积但不参与分摊的独立空间。building为幢ID。
- parts：每个部位只能属于一个节点。kind为usable/wall/balcony/common/excluded；area与rings必须二选一。factor为0、0.5、1，source记录边界、墙体归属或审核依据。公共墙分别记账时，应明确两侧份额，避免遗漏或重复。
- rings：闭合XY多边形，首环为外环，其余为孔洞，方向不限；使用鞋带公式。调用方必须保证轮廓简单、孔洞在外环内且互不重叠；本版本不做自交、重叠或空间覆盖检查。复杂斜墙/弧墙应先按审核规则生成测算边界，不直接使用三维表面积。
- groups：每个pool恰好有一条分摊规则；recipients可为户或下级pool，必须同幢，无循环。
- method=area：权重为接收节点basis（如显式确认的功能区相关面积），缺省为该节点自身计入面积。不会自动推导下级户的面积总和。method=equal为等份；weights使用每个recipient的显式非负weight，可表达协议分配。
- 分摊按依赖顺序执行，上级分配额加到下级pool自身面积后继续分配。户最终面积为自身计入面积加收到的全部分摊额。
- buildingTotals可提供独立核定的幢总面积；与部位计入面积总和不一致时拒绝计算，容差0.000001平方米。

## 输出及边界

JSON包含units、parts、allocations、buildings，保留原始精度及规则来源。allocations包含每一步权重、系数和金额；buildings校验计入总量=最终分户面积+排除面积。不要逐行四舍五入后当作正式成果；本版本未定义法规取位及尾差分配，不输出法定精度表。

同一部位使用不同ID重复输入无法仅靠ID校验识别；分摊服务范围、独立单元、垂直通道分层和协议效力需人工确认。配置confirmed不代替这些业务审核。自动Revit边界提取、平面标注、图形审核、正式测绘报表均属于后续集成工作。

## 自动计入系数

part.factor 可设为 `"auto"`，并提供 features。结果包含解析后的数值 factor、factorMode 和 factorDecision（规则编号、原因）。证据不完整时拒绝整个计算，不默认取0。原来的数字factor保持人工模式兼容。

```json
{
  "id": "balcony-101", "owner": "101", "kind": "balcony",
  "area": 20, "factor": "auto", "source": "审核后的模型特征",
  "features": {
    "type": "balcony", "permanent": true, "height": 2.2,
    "variableHeight": false, "publicPassage": false,
    "enclosed": false, "connectedToIndoor": true
  }
}
```

上述示例自动得出0.5，计入10平方米。支持room（有盖封闭）、balcony（封闭/开放/不相通）、outdoor_stair（广场式/有盖/无盖）、skywalk（封闭/开放/无盖）、wall（公共/私有墙归属）。墙的0.5是面积归属比例，不是建筑形态合规判定。

非墙部位需明确publicPassage分类；普通路径还需明确variableHeight=false、适用高度和永久性。height为按条款确认的适用高度，不能直接用任意包围盒高度代替。变高度部位需先拆分；当前不自动截取斜屋顶。source记录特征来源，但程序不能验证其真实性。形态特征需由调用方提供，尚未实现从Revit/GLB自动识别顶盖、围护及连通性。材料中模糊或未覆盖的走廊、雨棚等不自动判定。inferAreaFactor可单独调用，返回indeterminate用于待审队列。当前规则集固定对应用户材料，不代表项目所在地现行标准。

## 从 BIMDown 自动测算并分摊

```bash
bimdown area-project ./project.bimdown -c project-config.json -o report.json
bimdown area-project ./project-directory -c project-config.json -o report.json
```

可运行示例：`sample_data/area-example/model` 与 `sample_data/area-example/project-config.json`。示例自动从Polygon得到80平方米，系数1，分摊20，总计100。

配置沿用nodes/groups/buildingTotals；selections代替手工填写面积，指定id、owner、level、table、elementId、kind、factor、source及可选features。每个选择从`level/table.geojson`查找唯一匹配ID的Polygon，XY投影并按project_metadata.json的m/mm/ft/in转换为米。支持孔洞。需要确认这些轮廓符合测算边界要求；普通space轮廓不自动等于套内产权面积。二维轮廓以外的墙体面积等可通过parts补充（始终平方米）。同一模型轮廓禁止重复选择；不同轮廓之间仍需人工检查空间重叠。

factor=auto调用已有规则。若根目录存在 area_features.json，按楼层目录和房间 ID 绑定明确的布尔值 covered、enclosed 和 connectedToIndoor。版本 2 的 observed 记录携带采样/边界状态；unavailable 或 extraction-failed 记录的三个布尔值为 null，只作为失败证据保留，绝不算作 false 或零覆盖。旧记录没有楼层时，仅兼容唯一的房间 ID 记录。采样覆盖率和墙边界仍需人工复核。显式 features 优先。其余适用条件需要配置提供，缺失时拒绝出具结果。报告包含 modelSources，保留模型几何路径及识别证据。未选择的模型对象不会自动参与面积总量。buildingTotals 应填写独立审核总量以检查遗漏。

仅支持format_version=2的GeoJSON输入。压缩包在内存读取，不解压、不修改原模型。输入应为可信项目文件；当前没有为超大压缩包实现资源配额。未实现自动识别户界、用途、分摊服务范围、精确顶盖覆盖和闭合围护；本入口自动执行的是“模型轮廓测算→已确认特征系数→配置分摊”，不是无配置的法定房产测绘。

## 上海 2022 版单幢房产面积

从仓库根目录运行下方合成样例。项目参数也接受 ZIP 或 `.bimdown` 包。默认读取项目根目录的 `property_area.json`，也可用 `-c` 指定独立的复核文件。

```bash
npm run build --workspace=cli
node cli/dist/cli.js area-shanghai-2022 sample_data/shanghai-property-example -o report.json
```

库接口 `inspectShanghaiPropertyArea(reader, planText?)` 使用同一套绑定校验检查版本、适用范围、复核轮廓和共有台账，返回证据缺口或 `ready-for-review`。`executeShanghaiPropertyArea` 检查明确的复核确认与来源后生成分户面积。网页的专项入口复用两者。

当前支持适用上海 2022 版规则的新测算整幢住宅。每户提供套界中心线面积，或使用面积与应计墙体面积的拆分，以及已复核的专有阳台。分项可以来自带来源的实测平方米值或与项目版本绑定的平面轮廓。幢总建筑面积需独立核定，共有余量应与独立共有台账核对。 [专项证据格式](../../../spec/property_area.schema.yaml)

幢总建筑面积扣除各户套内建筑面积和独立使用等审定扣除项后，按各户套内建筑面积比例分摊。报告保留分项依据、原始面积、0.01 m² 采用值、共有台账差额和四舍五入尾差。输入不足或冲突时返回诊断和退出码 1。历史适用性仍待开发。

专项证据设置 `includeBoundaryLengths: true` 时，复算报告将已复核轮廓的逐段水平距离和 0.01 m 取位值写入 `boundaryLengths`。每段保留取位差、米制端点、楼层、边界来源及外环或洞口编号。面积数值分项和明确标注的离散曲线显示待核。量取采用闭合坐标，逐段取位另供复核。

可在专项证据的 `surveyChecks` 附两份独立的房屋建筑面积成果、核验对象、基准面积 S 及同范围同口径复核依据。按照附件 1.2.3 计算限差，并用未取位的差值比较，等于限差计入限差内。复测超限或待核时，CLI 保留分摊报告和单独的 `surveyVerification` 并返回退出码 2。

### 单幢调查报告草稿

```bash
node cli/dist/cli.js area-survey-draft sample_data/shanghai-property-entrance-example -o property-survey-draft.html
```

项目参数接受目录及压缩包，可用 `-c` 指定专项证据 JSON。输出为可用浏览器打印的 A4 HTML，汇总幢总量、套内、扣除项、共有分摊、逐套成果及待复核事项。证据不足时仍输出草稿，列出阻断原因并返回退出码 1。已复算但复测或公布成果对账待核时，输出结果及复核提示并返回退出码 2。`-o` 的目标需为新文件。省略时将 HTML 输出到标准输出。

用 `--bundle property-survey-draft.zip` 可将报告与核对一致的原件一并导出。项目根目录的 `property_survey_attachments.json` 由网页登记时建立。目录 v1 记录 `buildingId`、`modelRevision` 和 `items`，每项含类别 `kind`、原文件名 `name`、来源 `source`、项目相对路径 `path`、字节数 `size` 和 `sha256`。原件保存在 `survey_attachments/`。跨幢、跨版本、缺文件及文件内容变化的记录会提示待核。

### 验档与版本对比

```bash
node cli/dist/cli.js area-survey-history path/to/project -o history-check.json
node cli/dist/cli.js area-survey-history path/to/project --compare BASELINE_ID CURRENT_ID -o version-diff.json
```

项目可以是目录或带版本档案的 BIMDown ZIP。网页将台账写入 `property_survey_history.json`，归档包保存为 `survey_versions/<版本ID>.zip`。验档核对存档字节、SHA-256、宗地、物理幢、模型版本及状态，缺失或与台账不符时返回退出码 1。对比使用同一宗地和物理幢的两版冻结记录，只有两版均完成复算时才列面积差。 [网页操作](../../../web/area/README.md#调查成果版本与复核)

```bash
node cli/dist/cli.js area-survey-draft sample_data/shanghai-property-example --replay-inputs --bundle replay.zip
node cli/dist/cli.js area-survey-replay replay.zip -o replay-check.json
```

可使用网页新归档的 ZIP 或命令行带 `--replay-inputs` 生成的单幢 ZIP。复算只读包内证据，逐项核对重跑结果，列出变化字段及缺失或未使用的输入。核对状态 `matched` 表示结果可复现，`calculationStatus` 保留原复算或待补状态。核对失败或缺输入返回退出码 1。

### 多幢调查成果汇编

跨幢共有试算与对账使用：

```powershell
node cli/dist/cli.js area-parcel-allocate parcel-allocation-plan.json building-a.zip building-b.zip -o parcel-allocation-report.json
```

清单模板及字段见[宗地级共有分摊](../../../web/area/README.md#宗地级共有分摊)。输出按共有部位列出受益幢、分母及份额，并按物理幢汇总应回填清单。输入回填金额和来源后可重新对账。待回填或金额不一致时返回 2，输入不合格时返回 1。将符合当前宗地、物理幢及模型版本的已对账报告放到单幢证据的 `parcelTransfer.report`，另填写 `parcelTransfer.review` 和逐部位的 `parcelTransfer.scopes`，即可用原单幢 CLI 复算及导出分户报告。

```bash
node cli/dist/cli.js area-survey-assemble parcel-roster.json building-1.zip building-2.zip -o parcel-survey-draft.zip
```

幢清单采用 `version: 1`，包含 `parcelId`、`source` 和完整的 `buildingIds`。可选 `published.grossM2` 和 `published.source` 用于总建筑面积对账。各幢包应由新版 `area-survey-draft --bundle` 或网页导出。汇编包含可打印总目录、JSON 汇总及按清单顺序保存的单幢 ZIP。缺幢、重复、退回文件或待复算仍生成汇编草稿并返回退出码 1。全幢复算齐全但有待复核事项或公布差额时返回退出码 2。 [网页操作](../../../web/area/README.md#多幢调查成果汇编)

### 批量预览权属与量测分项

```bash
node cli/dist/cli.js area-property-import path/to/project survey-input.tsv -c property-draft.json -o import-preview.json
```

项目接受目录或压缩包。省略 `-c` 时读取项目的 `property_area.json`。使用网页模板的 UTF-8 TSV，逐行核对宗地、物理幢、模型版本、编号、口径及来源。结果为 `ready` 时，输出 JSON 的 `draft` 含待复核草稿。相同记录返回 `unchanged`，存在待核行时返回 `blocked` 和退出码 1。命令输出逐行核对记录，原专项证据保留在项目文件中。 [模板及类别说明](../../../web/area/README.md#批量导入权属与量测分项)

### 从导出模型提取候选证据

```powershell
node cli/dist/cli.js area-shanghai-2022 "C:\path\to\model" --inspect-model -o property-model-evidence.json
```

目录和压缩包使用相同的取证流程。报告按导出的标高层记录板和屋面投影的合并面积、应用各自宿主洞口后的合并面积、对应作用域和房间证据缺口。同层重复楼板投影只计一次，原轮廓已有的洞口保留，重叠的新增洞口在同一宿主内合并后扣除。单个洞口的叠置面积供定位，整层面积以多边形合并结果为准。跨层洞口和宿主不明的洞口进入核对清单。

`--inspect-model` 输出 `candidate-only` 报告。每个标高层仍需复核是否属于测算自然层。同标高会列出关联层，屋顶用途名称仅作线索。幢总建筑面积、套界、权属和分摊范围由专项复核输入提供。

新版 Revit 导出的实体面摘要随候选报告输出，按工程版本、楼层目录、表和对象编号唯一绑定。原始三维环位于 `engineering_evidence.json`。报告保留水平面标高、边界点高程范围和提取失败说明。

候选报告的 `levels[].wallSides` 记录逐层墙体两侧的提取状态、面类型、边界高程范围和环数量，以及 Revit 墙种类与类型功能。全局墙进入 `globalWallSides`，保留原始作用域。原始 XYZ 环仍在工程证据文件中。产权面积继续采用复核后的测算输入。

`levels[].columnFaces` 和 `globalColumnFaces` 汇总柱的朝上、朝下水平实体面。每个面保留独立标高、边界环数和来源。报告对缺失、异常朝向及重复观测给出诊断。指定测算标高的柱截面需另行核验。

`revitAreaPlans` 列出 Revit 面积方案中的逐层原值和轮廓复算面积。正式专项证据可将 `gross.areaM2` 改为 `gross.revitAreaPlan`，填写 `schemeId` 和明确选定的 `areas: [{levelId, id}]`，并在 `gross.source` 记录幢外围与自然层复核依据。执行器检查同层正面积重叠、面积原值一致性和自然层冲突，按未取位轮廓面积求和。曲线离散、几何缺失或原值不一致时继续使用独立核定的幢总量流程。

网页带入台账分项后，专项草稿将米制轮廓和逐房复核来源存入 `reviewedBoundary`。执行器可从该草稿复算轮廓，并与同层使用的其他独立轮廓一起检查重叠。分项在草稿中保留采纳时的快照，房间复核变化后应重新取数并核定草稿。

单用途非住宅按层或区域使用且已复核适用范围时，同一 `area-shanghai-2022` 命令支持 `sh-property-2022-tiered-building` 草稿。每个共有分项进入唯一分级范围，列明受益单元、上级和依据。报告给出本级共有、纳入分母的下级共有、逐级乘数、各套分摊路径和尾差。详见[专项证据契约](../../../spec/property_area.schema.yaml)。

成套住宅可用 `sh-property-2022-residential-entrance`。按一物理幢填报每户所属门栋、已复核门栋户清单依据、门栋共有与全幢共有。门栋受益名单须与该门栋户清单一致。非连续楼层的共有分项可按已核定的分项面积录入，服务对象编码可保留在 `serviceScopeRef`。

可通过 `common.groups[].serviceScopeReview` 记入服务对象编码、来源及已复核的权属单元名册。关联后预检会核对模型版本、幢号、编码和完整名单，漏户与多列户保存在 `serviceScopeVerification`。

公布分户表可放入专项证据的 `publishedResults`，依物理幢及权属单元 ID 对账。追加 `--check-conditions` 可在审核前取得公布系数推算和表内汇总检查。完成复算后，`publishedComparison` 保留逐户复算减公布的差值和公布精度下的系数比较。复算成功但公布成果有差异或证据待核时，CLI 写出报告并返回退出码 2。 [公布成果契约](../../../spec/property_area.schema.yaml)

独立核对地下及特殊用途台账可运行 `node cli/dist/cli.js area-special-use sample_data/shanghai-property-entrance-example/special_use.example.json`。带入专项草稿时存为 `specialUseLedger`，按宗地、物理幢、采用分项和权属绑定。地下全量或全幢覆盖须明确声明，选取的部位可逐项列示。 [分类台账契约](../../../spec/property_area.schema.yaml)

项目级核对可运行 `node cli/dist/cli.js area-project-summary sample_data/shanghai-property-entrance-example/project_summary.example.json`。按同宗地的完整幢清单复核公布总量，资料待核或存在差额时写出报告并退出 1。

测绘表中的重复层可通过 `node cli/dist/cli.js area-floor-coverage sample_data/shanghai-property-entrance-example/floor_coverage.example.json` 核对。自然层对应关系来自输入层名表，报告保留匹配的 ID 和原始成果字段。

用 `node cli/dist/cli.js area-balance-compare before.json after.json -o comparison.json` 比较两次共有台账差额。既可传入完整预检报告，也可传入网页导出的差额明细。需要同宗地、同物理幢和完整原值明细，报告保留前后模型版本、三种差额口径及逐项变动。

```powershell
node cli/dist/cli.js area-shanghai-2022 sample_data/shanghai-property-entrance-example -o entrance-report.json
```

合成样例的 A、B 门栋系数分别为 0.32、0.21。全幢共有分母为 230 m²，含下级共有 30 m²。幢总量扣除独用、扣除项后的余量与共有台账有差额时，报告列出两值和差额并进入待核。

对于已确认的单幢非成套住宅，同一命令支持 `sh-property-2022-non-suite-housing`。在 `common.localEqual` 明确户数核定依据、逐处局部共用部位和受益户，以及另行审核的全幢共有分项。局部按户数分配，全幢项有独立依据时按套内面积比例分摊。最终按户汇总后取位，保留尾差及两类分摊原值。

护栏候选同样按版本和楼层绑定。报告包括可用路径段数、曲边采样数和可读宿主。原始路径顶点保存在 `engineering_evidence.json`。用途、实际边侧和覆盖范围需结合工程依据复核。

如果有网页创建的 `space.csv` 房间定位点，取证时可直接沿同层墙中心线和房间分隔线推导候选轮廓。已有轮廓保留其已声明的边界口径。重叠、重复定位点、未闭合或无法确认内圈的房间列为待核。候选报告保留楼层作用域、房间编号、来源文件和以米表示的轮廓坐标。取证不写入项目目录。
