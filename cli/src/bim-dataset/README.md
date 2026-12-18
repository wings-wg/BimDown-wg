# BIM 领域数据集与零样本评测

`bim-dataset` 使用冻结的合成任务验证领域训练数据与测评链路。首版覆盖 JT-11 外窗、GG-12 防火门设计配置和 JG-03 楼板结构层厚度。

| 规则族 | 任务数 | 覆盖 |
|---|---:|---|
| JT-11 | 28 | 七窗四阶段，含跨层同号、口径冲突、过期证据、显式零值及缺防护 |
| GG-12 | 8 | 逐门复核、显式否值、等级不满足、缺自闭、原始属性冲突、排除、跨层同号及旧版复核 |
| JG-03 | 5 | 100 mm 等值、99 mm、缺底面标高、同测点基准冲突及旧版适用性 |

JT-11 复用冻结的七窗参考标注。GG-12 与 JG-03 使用在构造时声明的参考值和人工可核算的依据。生成前通过仓库判定器逐项核对，差异会中断生成。PAL 轨迹区分 C2 诊断、候选工具绑定和执行证据。GG-12 的工具绑定是对现有共享判定器的调用投影。双视图分别呈现同一条规则、对象和证据。文本视图使用属性文本，PAL 视图额外提供工具契约及诊断枚举。

## 生成与评测

从仓库根目录运行，使用一个尚不存在的输出目录。

```sh
npm run build --workspace=cli
mkdir -p .data/bim-dataset
node cli/dist/cli.js bim-dataset build research/benchmarks .data/bim-dataset/synthetic-v1
node cli/dist/cli.js bim-dataset evaluate .data/bim-dataset/synthetic-v1/dataset.json \
  --model gemma4:12b --pilot \
  -o .data/bim-dataset/synthetic-v1/gemma4-12b-zero-shot.json
```

- `manifest.json` 记录任务 ID、三个合成项目组、规则族、对象作用域、证据阶段、规则与模型版本、来源和摘要。
- `text-qa.jsonl` 及 `text-qra.jsonl` 共用文本视图，分别给出答案和附可核对依据的答案。
- `pal-qra.jsonl` 给出诊断、工具端口和顺序，存在确定性执行时附执行记录。
- `dataset.json` 冻结输入和参考。评测时独立构造每个任务的 system/user 消息，模型看不到参考结果、样例对话或验证输出。评测只记录候选计划，不执行模型提出的计划。

默认比较 Text-QRA 与 PAL-QRA，`--views text-qa text-qra pal-qra` 可指定三种输出方式。默认评测全部任务，`--pilot` 选用样本设计时固定的 15 道题，每个规则族各 5 道。模型须已安装在本机 Ollama。模型报告记录 tag、摘要、服务版本、采样配置、输入摘要、原始回复、格式或请求错误、逐题和分层分母。所有请求分别计分，格式错误和请求失败不计为正确。

主要指标包括判定正确、对象定位、米制数值容差（1e-6 m）、缺证误放行、无依据判定、可计算项弃答，以及 PAL 的 C2 分类、首个工具和完整端口顺序。报告中的误放行和阻断指标统计通过格式校验的模型候选，格式失败保留原始回复供单独审查。工程系统门禁表现需固定接入 C1–C3 后另行测量。

首版提示提供已审核的规则作为共同输入，因此本轮指标覆盖证据理解、C2 诊断和 C3 工具计划。原文到候选规则的 C1 编译可在后续使用独立规则来源和语义标注评估。

全部样本属于 `synthetic-pilot`。拟开展训练的任务需与正式留出集按授权项目分组后各自冻结。当前三组样本为回归和协议验证提供参考。

## RSI 第一轮

`rsi prepare` 读取冻结试跑及原始基线报告，输出开发用对比样本。每组保留任务、项目和来源摘要。对计划样本，采用项来自已有引擎核对的计划。拒绝项只把一个步骤的端口映射换为数组，或把同一步骤的一个绑定换为不存在的证据键。对证据样本，逐项检查同一对象的输入只变化一个字段，沿用既有的可执行结果和阻断参考。原始失败以任务 ID 和回复摘要链接。所有导出标记为 `rsi-development`，其来源属于同一合成试跑，不能用于该试跑之外的独立性主张。

`--structured-pal --views pal-qra` 只将 Ollama 的输出格式从 JSON 模式换为共享响应 schema。模型、推理参数、提示和样本范围沿用基线。schema 限制字段形状、枚举与端口值类型，实际工具、绑定及工程判定仍逐项评分。`rsi compare` 核对基座摘要、配置与每题提示摘要，统计格式、诊断、完整计划和覆盖。缺证风险同时直接检查原始 JSON 的 `outcome`，从而纳入格式校验失败但表态明确的回复。

```sh
base_dir=.data/bim-dataset/synthetic-v1
run_dir=$(mktemp -d .data/bim-dataset/rsi.XXXXXX)
node cli/dist/cli.js bim-dataset rsi prepare \
  "$base_dir/dataset.json" "$base_dir/gemma4-12b-zero-shot.json" "$run_dir/development"
node cli/dist/cli.js bim-dataset evaluate "$base_dir/dataset.json" \
  --model gemma4:12b --pilot --views pal-qra --structured-pal -o "$run_dir/pal-schema.json"
node cli/dist/cli.js bim-dataset rsi compare \
  "$base_dir/dataset.json" "$base_dir/gemma4-12b-zero-shot.json" "$run_dir/pal-schema.json" \
  -o "$run_dir/comparison.json"
```

验收检查格式是否改善、缺证与已知不满足题的原始误放行是否增加、可执行覆盖是否下降，以及原来格式合格任务中既有的正确结论、诊断或完整计划是否退化。比较报告会在试跑未通过时照常输出，并以非零状态退出。报告保留更新台账和基线摘要，默认评测配置继续使用 JSON 模式。合成试跑通过后仍需独立留出评价和人工审核。

## 从增强导出生成多专业审核候选

按 [Revit 增强导出](../../../revit-addin/README.md#数据集增强导出-v23) 准备目录或根级 ZIP。使用尚不存在的输出目录，给同源项目及其不同版本分配同一个不含身份信息的随机组码。

```sh
node cli/dist/cli.js bim-dataset project .data/export.zip .data/review-v1 --group P000128
```

公共函数为 `buildProjectCandidates(path, projectGroup)`。读取 [v23 契约](../../../spec/dataset_context.schema.yaml)，兼容 v22 网格包、v21 链接空间包、v20 点位包、v19 跨阶段包、v18 空间目录包、v17 阶段及成员包、v16 机电包、v15 归属包、v14 类型族包、v13 分组装配包、v12 生命周期包、v11 材料与构造包、v10 共享引用包、v9 链接包、v8 宿主诊断包、v7 热工包、v6 宿主链接包、v5 工程物理量包、v4 文本包、v3 数值类型包、只含长度的 v2 及最早已审核的 v1 门窗包。检查工程版本、JSONL 摘要、ID 映射（派生楼梯放置另查 `_PlacementMap.csv`）、涉及的 CSV 文件、原生/派生来源、参数状态、类型与单位、链接标识及覆盖统计。旧版本不要求后续版次新增字段（v5 物理量、v7 热工/负荷密度），但出现超出其契约的种类或 v7 字段时拒绝；v6 之前的链接只保留汇总，不改变已冻结候选。空导出、缺少增强包、绑定不一致或字段被篡改时拒绝生成。源包摘要用于发现不一致，不证明来源真实性。

- `manifest.json` 标记 review-only 和 pending，包含项目组摘要、版本与对象文件摘要、对象失败数、关系空值数、参数状态统计、候选数，以及 v3 起的覆盖统计和链接汇总。分母限于增强导出覆盖的行。未核对源文档全部构件。
- `graph.jsonl` 逐行保存已观测节点 object、category 和 edges。instanceOf、hostedBy、belongsToLevel 仅来自 Revit 原生引用。目标可在导出范围外，例如类型，仍保留局部代号。edgeCount 统计非空引用，resolvedEdges 只计目标也有节点的引用。missingRelations 统计空槽位，含不适用槽位，不是缺陷数。
- `byTable` 统计实际导出的各表行数。内置参数按 [共用清单](revit-profile.json) 校验，v2 额外接收共享长度参数并将 GUID 映射为包内 S 编号。共享参数名与 GUID 均不进入候选。清单中的空数组表示未配置该归属的内置参数。
- `candidates.jsonl` 每行含 kind、evidence、question 和 answer。支持参数读取、英尺转毫米（保留至小数点后六位）、关系目标、宿主所属楼层两跳查询及按类别每组最多 32 条的局部计数。两跳题必须有宿主节点和宿主的楼层引用，证据中保留两个节点。失败对象不出题，缺失参数不补零。参数值不作为工程复核值。
- **v3 带类型数值与派生对象。** 长度仍生成米制 `attribute` 与毫米 `conversion`。白名单内置参数及共享数值参数中的面积、体积、角度、无量纲数、整数与布尔保留在私有源包；非布尔数值在评审候选中生成 `attribute`，证据带 `quantity`、`unit`（`m2`/`m3`/`rad`/`1`/`count`）与规范 SI `value`，不再暴露 Revit 内部原值。证据只保留白名单参数键或共享代号 `S#`，不复制原始参数显示名。布尔仅保留在私有源包，不生成候选。原始名称、GUID、链接标题和标识不进入评审输出；对象以 `E#` 代替。派生行成为图中独立节点，只带 `derivedFrom` 边（问题“派生来源标识”），不携带参数、不重复计入原生实例。v3 校验拒绝错误换算、缺失/重复/意外参数、布尔之外的错误种类、类型参数缺少 `instanceOf`、非法派生来源及覆盖计数不一致。
- **v4 白名单文本属性。** 内置文本按清单 `textInstance`/`textType` 的 `attribute` 或 `raw` 角色校验；共享纯文本/多行文本只做 `raw` 保留。`attribute` 角色且位于白名单的内置文本，经保守过滤与规范化后生成 `text-attribute` 候选，证据为 `quantity: "text"` 与规范化 `value`，答案只按文本精确匹配，不计入数值准确率。空串、控制字符、超过 64 个码点、路径/URL/邮箱样式、UUID、连续 7 位以上数字、常见文件扩展名样式的值不生成候选。规范化只去除首尾空白并合并水平空格；原始值、角色 `raw` 的字段（如房间部门）、被过滤值和全部共享文本只留在受控源包。该过滤不保证匿名，报告中的文本观测仍只是模型录入，不是工程结论。
- **v5 工程物理量。** 数值白名单新增 `flow`（m3/s）、`velocity`（m/s）、`pressure`（Pa）、`friction`（Pa/m）、`roughness`（m）、`power`（W）与 `powerDensity`（W/m2），覆盖风管/管道流量与流速、风管动压/压降/比摩阻/粗糙度、管件压降、末端流量、房间电气负荷/功率密度及人员得热等。仍生成 `attribute` 候选，证据带 `quantity`、`unit` 与规范 SI `value`；整数/角度/数的原规则不变，显式零保留为零值候选。校验按内部单位因子检查 `raw/value`：流量 ×0.028316846592、速度与粗糙度 ×0.3048、压力 ÷0.3048、比摩阻与功率 ÷0.09290304、功率密度保持原值。非零值的受控文本偏好对使用“内部英制数值误当公制”的单位混淆负例；零值只留 PAL 对。设计/计算负荷、流量、压降与得热是模型原始参数，不是现场实测或平衡/合规结论。
- 对象代号只在当前导出内有效，按首次出现分配。候选不复制原始 ID、项目名称和参数名称。局部代号及摘要不能保证完全匿名。正式训练前仍需授权、脱敏复核、去重、项目级切分和标注审核。此输出不直接接入合成试跑的 evaluate 命令。
- **v6 宿主链接实例投影。** 仅对 v6 起，将 `linkedInstances` 中每个宿主 `RevitLinkInstance` 按原始实例标识分到后续局部 `E#`（类别“链接模型”），类型目标同样只以局部代号表示 `instanceOf` 边。输出受控 `linkedFileStatus` 枚举名的 `link-status` 候选，以及有总变换时平移向量欧氏长度（米，六位小数）的 `link-offset` 候选；零平移显式保留。链接实例进入局部计数，`link-status` 证据只含对象、类别与状态，`link-offset` 只含对象、类别与米制平移向量；文档标题、原始标识、旋转基向量与链接文件路径不进入候选。评审清单增加 `linkNodes` 规范事实并保留原 `linkedInstances` 汇总。`link-offset` 不是到某构件、净距、碰撞或拟合结论；未加载/提取失败的链接不伪造状态或变换题。v6–v8 不导出链接文档内部构件。

- **v25 原生三维实体交叠与遗漏校核（可选，默认关闭）。** Revit 导出弹窗在数据集增强及链接内容下提供 V24/V25 附加开关；V25 写清单版本 25，实际从 Revit 原生闭合实体及布尔求交生成源/目标/交叠体积（ft³ × 0.028316846592 → m³）。投影器接受版本 25。`spatialCheck.solid` 仅允许出现在 v25 包中，保留全部 v23/v24 记录。CLI（`solid-overlap.ts` / `linked-spaces.ts`）提供 8 角点保守包围盒筛选（含狭长漏采识别 `bbox-only`）、`ft³ -> m³` 单位与体积上下界守恒校验、分母为零时比例强制 `null`、多目标并集覆盖上下界复核（禁止直接相加）、预算截断校验及 V23 点位 / V24 线段 / V25 体积三层交叉一致性检查，并对无独立实体几何的原生布尔结果统一标明 `nativeReviewStatus: "pending-independent-geometry-check"`。Revit 原生三维布尔求交与真机夹具仍待 Windows/Revit 2026 环境实现与对照。
- **v24 竖向线段复算（可选，默认关闭）与 V26 复核裁决。** `spatialCheck.vertical` 仅允许出现在 v24 包中，默认关闭（可省略或 `status: "not-requested"`），保留全部 v23 切片。`completed` 记录由 CLI 校验宿主/链接修订、放置路径、对象类别与阶段映射、单位换算、端点共线、坐标往返及 `parallelToHostZ`，通过纯函数 `intersectVerticalIntervals` 复算区间交集并校验交长上界，按互斥终态统计 `positiveOverlap`、`confirmedDisjoint`、`touchOnly`、`boundaryIndeterminate`、`unavailable`、`failed` 与 `skipped`（未完成项不计为零），并对照 v23 原命中点与两个切片高度分别统计 `consistent`、`nearBoundary`、`conflict`、`indeterminate`。对无 v23 冲突且非边界不确定的 v24 记录，`bim-dataset project` 将区间平移至局部起点 0（不暴露绝对 Z 坐标与原生标识）生成 `vertical-overlap` 候选（接入 `vertical_interval_overlap@1`、`package` 与奖励复核），并输出去标识 `spatial-review-checklist.json`（`v26-review-checklist@1`）。离线双人复核与门禁命令为 `bim-dataset spatial-review merge|adjudicate|verify`（强制独立双人、记录分歧与裁决理由、禁止 `semantic-mismatch` 裁决为 `match`、校验脱敏与跨集合隔离）；同一输入的 V23 vs V24 回归对比可用 `bim-dataset compare-regression <v23-review-dir> <v24-review-dir> -o <report.json> [--markdown <report.md>] [--metrics <metrics.json>]`（校验竖向终态互斥守恒、图节点与既有候选及 PAL 执行摘要一致性并输出差异解释）。Revit 原生实体线求交与真机回归仍待在 Windows/Revit 2026 环境编译与对照验证。
- **v23 竖向复核。** placements[].spatialCheck.slices 按网格命中点统计 sameHeight、observed、unavailable、failed。midpoint 和 reference 分别汇总高差中点与目标参考高度处的双方包含（both）、仅源对象包含（sourceOnly）、仅目标包含（targetOnly）和均不包含（neither）。bothAtAllSamples 只统计有高差且原命中点及新增两点都被双方包含的情况。CLI 校验链接 XY、两次取样高度和宿主坐标变换，不据此推算连续重叠高度。
- **v22 链接空间网格。** placements[].spatialCheck.grid 仅统计网格，不混入 v21 定位点。roomToSpace、spaceToRoom 计命中点，distinctPairs 计不同来源和目标组合。multiTargetSources 为命中多个目标的源对象数，multiSourceTargets 为同一宿主阶段被多个源对象命中的目标数。mixedHitMiss 计同时出现命中和可比较未命中的来源。differentHeightPairs 表示至少一个命中点在目标文档内的 Z 与目标采样高度相差超过 1e-6 m，unknownHeightPairs 表示无目标采样高度。outside、failedPoints、noInteriorSamples、failedSites、unavailableSites 分开报告。各次放置独立计数，不用于推算面积、判定空间拆分或合并。
- **v21 链接空间。** placements[].spatialCheck 按直接链接实例汇总。roomToSpace 和 spaceToRoom 为单点命中次数，noKnownTarget 表示映射阶段没有已知对应类别，noHit 表示有对应类别但查询未命中。sourceSkipped 为源点未通过包含测试或无法读取，unmapped 为阶段未映射，inconsistent 为目标点复核不一致，failed 为查询失败。先检查 status，未加载或缺少快照的链接无法核对。CLI 复算坐标并检查文档内目标及阶段，私有点位和原生 ID 不进入候选。
- **v20 点位复核。** identityChecks.pointChecks 按有效阶段的已观测引用计数，创建阶段不重复统计。paired、wallOffset、calculation、insertion 分别统计至少一点位于目标内（anyInside）和全部在外（allOutside），无点位和读取失败分别列为 unavailable、failed。CLI 校验记录和汇总，不重算 Revit 实体几何。坐标不进入候选。
- **v19 跨阶段归属。** 校验阶段顺序、已知生命周期、目标目录及创建阶段字段一致性。identityChecks.phaseChecks 分别汇总有效阶段记录 active、不适用记录 inactive、阶段状态读取失败 failed、有效阶段引用读取失败 failedReferences。后续阶段仅供私有审核，候选与版本差分仍使用创建阶段。
- **v18 空间目标。** 逐项核对私有目录中的目标类别和名称。identityChecks.verifiedSpatialTargets 统计通过目录核对的不同目标，unresolvedSpatialTargets 统计既无原生对象行又无目录证据的引用目标。旧包保留原有缺证提示。
- **v17 阶段和成员核对。** 每个文档独立核对阶段顺序、成员清单、数量及已导出对象的反向归属。查看 identityChecks 中的 verifiedContainers 和 unresolvedSpatialTargets。旧包不补推阶段顺序。v12 起拦截同一身份被用作不兼容的对象角色。Revit 差分仅在缺失侧表执行完整且无过滤、失败或前置警告时认定增删，证据不足计入 indeterminateObjects。
- **v16 机电拓扑。** 宿主及各次放置的 `mep` 汇总分别记录端口数、系统数、物理连接对数和路径数。`open` 为明确开口，`outside` 为找不到已观测的对端构件，`absentPort` 为构件已知但端口缺失，`asymmetric` 为对端未互指。缺证不生成断连结论。流向和系统分类仅出受控枚举题。端口经 `portOwner`、`portSystem`、`connectedPort` 连接局部图节点，多对端保留邻接边，不强选唯一对端。
- `peer_owner@1` 复算对端所属构件。`mep_chain@1` 核对同系统四个端口、两对互指及三个构件，每个机电节点最多生成一条两跳构件邻接题。未按流向推断输送路径。
- **v12–v15 补充校验。** 创建阶段与归属阶段冲突、缺阶段仍声称已知归属、同类型族信息冲突会被拒绝。协调代号按放置隔离。宿主版本差分比较可核对的阶段、设计选项、工作集、分组、装配、类型、原生族和同创建阶段的房间或空间身份。明确 none 可参与比较，单侧缺证或阶段不同时以 `skippedMetadata` 逐字段计数。名称变更、链接内差分和端口跨版匹配未纳入。
- **v15 原生房间与空间引用。** 每次文档观察为 v15+ 已观测原生行校验 `containment`：`not-applicable` 不得携带阶段或引用；`evaluated` 必须有 phase（observed 时私有 UniqueId 有效且不等于实例自身、无原始 name 字段；unavailable 时不得带 ID）及 room/fromRoom/toRoom/space 四项引用。引用 observed 时要求有效非自引用 UniqueId 与字符串原名，none/extraction-failed 不得携带标识或名称。observed 引用用私有目标 UniqueId 映射到与导出房间共用的 E 代号（未导出目标仍可得未解析代号）；fromRoom 等指向已导出房间时该边计入 resolvedEdges。每个 observed 引用在原生节点 `edges` 增加 room/fromRoom/toRoom/space 并生成“所属房间/起始房间/终止房间/所属空间标识是什么”关系题，复用 `read_edge@1`。评审清单 `containment` 只汇总已观测引用的不同房间目标（room/fromRoom/toRoom）与空间目标（space）数量，链接子放置各自携带；原始房间/空间名称与目标 UniqueId 不进入评审输出。Room 与 MEP Space 是不同 Revit 概念；仅记录创建阶段的直接 API 返回，不推断占用、防火分区或规范适用性。v14 及更早包不要求也不投影该字段。
- **v14 类型与族身份。** 每次文档观察为 v14+ 已观测原生行校验 `typeIdentity`：observed 类型需有效且非自引用 UniqueId、字符串原名，且其局部代号必须等于 `relations.instanceOf`；family 为 observed 时要求有效非自引用（且不等于类型自身/对象）UniqueId 与字符串原名，name-only 只允许非空名称且不得携带 ID，none/extraction-failed 不得带名称/ID，unavailable/extraction-failed 的类型记录不得携带字段。每个放置按首次出现为不同已观测类型创建类别“构件类型”的局部 E 节点（即既有类型代号），为不同 observed 族创建类别“族”的 E 节点，name-only 族仅按私有 `FamilyName` 归并（不按表名拆开）；因此同一系统类型同时出现在 wall/structure_wall 或 beam/brace 等表时仍共享同一类型和族节点；类型节点增加 `belongsToFamily` 并生成“所属族标识是什么”关系题，原生 `instanceOf` 边解析到类型节点。构件类型/族节点参与局部计数与 `resolvedEdges`，链接子放置同样携带自己的 `typeSummary`。原始类型名、族名与 UniqueId 不进入评审输出；v13 及更早包不要求也不投影该字段。名称只在源包及校验中使用；不推断类型等价、族替换或规范合规。
- **v13 分组与装配归属。** 每次文档观察为 v13+ 已观测原生行校验 `membership`：`group` 状态 observed 时要求有效且非自引用的原始 UniqueId、字符串原名；`assembly` observed 时要求有效非自引用 UniqueId、字符串原名、正整数成员数。none/extraction-failed 不得携带这些字段。同一文档放置内相同组 UniqueId 的原名必须一致，相同装配 UniqueId 的原名和成员数必须一致；冲突拒绝。CLI 分别按首次出现分配局部 `G#`、`A#`，在原生节点 `edges` 增加已观测的 `group`、`assembly` 并生成“分组标识”“装配标识”关系题，复用 `read_edge@1`。这些代号不是 E# 对象节点、不展开成员；评审清单 `membership` 仅汇总该放置观测到的不同分组/装配种数，链接子放置同样携带自己的计数。原始组名、装配名、UniqueId 与成员数不进入评审输出。v12 及更早包不要求也不投影该字段，其 `coordination` 与候选保持冻结。
- **v12 生命周期与协调元数据。** 每次文档观察为已观测原生行校验 `lifecycle`：创建/拆除阶段（状态 observed 时源 UniqueId 有效、原名非空字符串，且不等于对象自身；none/extraction-failed 不得携带标识或名称）、设计选项（observed/none/extraction-failed，同阶段校验）、工作集（observed 时 id 为非负安全整数、name 为字符串、kind 非空、isOpen/isEditable 为布尔；not-workshared/none/extraction-failed 不带标识或名称）。同一文档中相同阶段或选项原始 UniqueId 的原名必须一致；相同工作集 id 的名称与类别签名必须一致，否则拒绝。CLI 为每次放置分别按首次出现分配局部 `P#`、`O#`、`W#`，只在原生节点 `edges` 增加已观测的 `phaseCreated`、`phaseDemolished`、`designOption`、`workset`，并生成相应中文关系题；`none`、`not-workshared`、`extraction-failed` 不生成题。它们是协调代号而非 E# 对象节点，不计入 resolvedEdges。评审清单 `coordination` 只汇总该放置观测到的阶段、设计选项与工作集种数，原始名称/ID 不进入输出；v11 及更早包不要求也不投影该字段。链接文档由各自放置校验与计数，代号只在文档放置内有意义。
- **v11 材料与构造。** 核验材料目录摘要、文档内材料与构造引用、厚度单位及固定构造总厚度。本体和涂装分别出题，涂装不产生体积。原始材料名不进入题目。宿主及各次放置的 `materialSummary` 列出用量记录、未解析项、缺失量测及热阻对照。
- **串联热阻。** 注册工具 `series_resistance@1` 计算各层名义厚度（m）除以导热系数（W/(m·K)）之和。只接收完整、固定、正厚度的各向同性固体层。竖向复合、可变厚度、压型板、缺少材料或缺少有效导热系数时跳过。答案保留六位小数，`comparisons` 用未舍入结果减去 Revit 解析热阻。忽略表面热阻和热桥，不用于判定节能合规。
- **v10 共享参数。** 校验定义、实例与类型归属、电流与电气频率单位、引用状态及同一文档内的 ID 对应。仅已解析引用生成 `relation` 题，边名为 `instanceS#` 或 `typeS#`，答案为当前放置内的 E 编号。被引用对象可能未单独导出。宿主审核清单的 `referenceReasons` 统计各状态原因，私有定义及目标原始标识不进入候选。v10 用 `linksEnabled` 显式选择是否读取子文档。
- **v9 链接内容。** 原命令可直接读取目录或 ZIP。校验 D 编号、层级、子清单摘要和各文档 v8 质量记录。每条实例路径单独分配 E 编号，构件通过 `inLink` 指向直接所属链接，保留文档内类型、宿主、楼层等关系。共享参数同 GUID 使用同一局部代号。原有链接平移题采用直接父文档坐标，审核清单 `placements[].hostOffsetM` 为组合变换的平移长度，任一环节缺失则为 null。
- `count`、`byTable`、`coverage` 与 `linkedInstances` 仅描述宿主。`linkedDocuments` 为读取的不同子文档数，`placements` 逐路径记录状态和子表行数。图及候选包含各次放置。当前不做跨文档碰撞、空间归属推断或链接版本差分。
- **v8 导出诊断。** 校验选择表是否有执行记录、各表行数、共享参数分类总数与 JSONL 记录数、变换状态与数值是否一致。审核清单保留 `coverage.execution` 和 `coverage.sharedParameters`，链接汇总单列 `unknownLoad`。有失败表的包仍可审核其他已观测对象，不能据此推断全模型总量或缺失对象不存在。
- **v7 热工与房间负荷密度。** 仅 v7+ 要求清单的 `typedInstanceSince7`/`typedTypeSince7`。新增 `thermalResistance`（m2K/W）、`heatTransferCoefficient`（W/m2K）、`thermalMass`（J/m2K，按面积热容）、`coolingLoadDensity`/`heatingLoadDensity`（W/m2）与 `airflowDensity`（m3/s/m2）；白名单无量纲吸收比、太阳得热系数、可见光透射比及吊顶静压箱照明系数沿用 `number`。均生成带 `quantity`、`unit` 与规范 `value` 的 `attribute` 候选，经 `read_quantity@1` 复算：前五类规范值等于内部 `raw`，`airflowDensity` 为 `raw × 0.3048`（Revit 升每秒每平方米除以 1000 转为 m³/(s·m²)）。偏好对中 `airflowDensity` 使用内部单位数值与规范值混淆负例，其余无量纲/因子类沿用加一扰动；零值或无安全不同负例时保留 PAL 对。v6 及更早的真实导出复读不产生 v7 候选。热工/负荷值是 Revit 解析或计算观测，未设置为 null，不补零，也不证明围护合规、负荷计算完成或设备选型成立。

更多类别、链接文档、空间推理和后训练见 [四阶段规划](../../../research/BIM_DATASET_ROADMAP.md)。链接实例现为 v6 起独立宿主侧图节点并输出状态与平移长度题，但链接文档内部构件、路径、跨文档关系仍未导出或推断；共享文本不生成候选，URL/引用类文本及其他数据类型不在采集范围。尚未列入白名单的 Revit 量纲/离散参数（如坡度、风管/管道保温与衬里厚度、空气流密度以外的高级能耗字段、逐面构造层等）仍仅保留标准导出或后续扩展。

### 空间关系和组合查询（输出清单 v3）

沿用上述 project 命令及 v1/v2 源包。建议同时导出房间、墙、门窗、楼层。CLI 读取同版 `engineering_evidence.json`，使用来源 UniqueId 和 scope/table/id 核对绑定。缺文件时清单的 spatial.status 为 missing，保留基础任务，不生成空间题。版本不符、重复观测、冲突端点或重复阶段会阻断生成。清单新增 evidenceSha256、spatial 和按题型统计的 byKind。

`spatial.jsonl` 与 graph 共用局部对象代号。阶段 P 编号仅在包内有效。

- opening 保存每个适用阶段的 FromRoom 和 ToRoom。room-side 问绑定房间，missing-room 问缺失状态。no-room 不推断室外，not-exported、missing-level-scope、ambiguous 和 outside-context 保持区分。
- adjacency 只连接同一阶段同一扇门两侧不同的已绑定房间。按门保留平行边，neighbor-count 按不同相邻房间去重。room-chain 每个具备两个不同邻居的中间房间生成一道两门查询。图无方向，不证明实际可通行、疏散合规或设计意图。
- boundary 仅保留已有完成面轮廓路径记录且能解析到墙、结构墙或幕墙的边界引用。boundary-count 仅计所列不同墙对象。边界引用不推断相邻、完整围合或适用阶段。unavailableBoundaries 统计没有解析到墙引用的房间，unresolvedBoundaryTargets 统计未解析的边界目标引用。
- filtered-count 将具有原生楼层引用的对象按局部代号摘要混排，每组最多 24 个。仅当两个条件各自都有干扰项时出题，统计范围限于题内清单。

### 完成面轮廓与跨层投影（输出清单 v4）

沿用 project 命令。选择房间和楼层，保留原始工程证据及楼层目录中的 space.geojson。输入版本仍为 v1/v2。输出新增 `geometry.jsonl`，分为 footprint、projection 和 diagnostic 三类记录。manifest.geometry 汇总有效轮廓、标高可用数、正面积和零面积交集、未计算原因及所读轮廓文件的组合摘要。

- footprint-area 以房间观测指定的同目录轮廓为准。要求坐标系为 revit-host-internal-xy、边界为 revit-room-finish，保留线性或曲线离散标记。按项目 m 或 mm 统一转米。所有轮廓共用第一个有效轮廓的首点作为局部原点，坐标保留九位小数。检查二维闭环、拓扑、外环减孔洞面积及 JSTS 面积是否一致。未绑定标高时只算单房间面积。
- projection-area 仅比较不同标高对象、项目标高差大于 1e-6 m 且 XY 包围盒相交或接触的轮廓。按目录、对象来源和原生楼层引用交叉绑定，使用 projectElevationM 排序。用 JSTS 求交，单位为 m²，答案保留六位小数。精确零值写入记录，每个较高房间至多选一道零值题。小于 1e-6 m² 的正交集保留诊断，不转为零。未列出的对象对不能据此推断无交集。
- higher-level 仅在正面积叠合时比较所属项目标高。跨层比较覆盖所有符合条件的楼层组合，不推断实际上下相邻、同一施工阶段、同一栋楼、房间净高或产权面积。形状及相对位置仍可能识别项目，须在受控环境中复核授权及脱敏。

可在仓库根目录独立复算有几何题的输出目录。脚本按顶点和线段交点分段，用竖向截线积分核对题内多边形及交集，按标高核对高低题，并校验分类数量。此检查不验证原始 BIM 对象是否建模正确。

```sh
node scripts/check-dataset-geometry.mjs .data/review-v1
```

### IFC 导出接入共用关系图（`source: "ifc-import"`）

`bim-dataset project` 现可自动识别两类输入包：含 `dataset_context/manifest.json` 的 Revit 增强导出，以及由 `bimdown import-ifc` 生成、含 `engineering_evidence.json`（`planarFrame: "ifc-import-xy"`）与 `underlays/ifc/<scope>/space.geojson` 的 IFC 导出（目录或 ZIP）。

- `graph.jsonl` 与 Revit 共用 `instanceOf`、`hostedBy`、`belongsToLevel` 边及局部 `E#` 编号，不暴露 `expressId`、`globalId`、对象名或作用域路径。多目标冲突的 `expressId` 不做猜测，合成机电节点（`qto.synthetic`）跳过不计为原生对象。
- 参数读取 `IFC_EXPORTED_ELEVATION`、`IFC_NOMINAL_THICKNESS`、`IFC_NOMINAL_WIDTH`、`IFC_NOMINAL_HEIGHT`、`IFC_HOST_BASE_OFFSET`、`IFC_ROOM_FINISH_HEIGHT`，保留显式零值，缺失值记为 `absent` 不补零，支持米到毫米换算。
- `spatial.jsonl` 基于 `IfcRelSpaceBoundary` 输出无阶段（`unphased`）门邻接边与房间-墙边界引用，复用 `boundary-count`、`neighbor-count`、`room-chain`、`filtered-count`；未绑定或超上下文端点输出显式状态码（`no-space-boundary`、`not-exported`、`outside-context`）。
- `geometry.jsonl` 采用 `ifc-space-footprint-xy@1` 与 `underlays/ifc/<scope>/space.geojson`（`boundary_basis: "ifc-space-footprint"`），不与 Revit 完成面轮廓混同，支持孔洞扣减、跨层投影求交、高低标高比较与 `scripts/check-dataset-geometry.mjs` 独立复算。
- 跨楼栋与阶段适用性：当楼层或房间证据包含楼栋归属（如 IFC `IfcBuilding` 聚合或 `buildingAmbiguous`）或阶段标识时，跨楼栋（`different-buildings`）、楼栋归属冲突（`ambiguous-building`）及跨阶段（`different-phases`）房间对会自动阻断投影求交并记录诊断。

### 计算轨迹、项目级切分与冻结打包（manifest v2）

`bim-dataset package`（库函数 `packageProjectDataset`）将一份或多份 `bim-dataset project` 审核目录（兼容 Revit 与 IFC 混合输入）打包为三视图 SFT（`text-qa`、`text-qra`、`pal-qra`）、受控偏好对（`preference`）和可验证奖励（`rlvr`）数据集：

```sh
node cli/dist/cli.js bim-dataset package .data/frozen-v1 .data/review-a .data/review-b \
  --approved-groups P000128 P000256
```

- **授权门禁**：默认拒绝 `trainingPermission: "pending"` 的未授权项目组；仅当通过 `--approved-groups` 显式授权时分配至 `train` / `val` / `test`。本地开发试跑可加 `--allow-pending`，但只输出 `dev-unapproved` 集合。
- **项目组隔离与去重**：按 `projectGroup` 哈希确定性分配集合，同一项目组的不同版本或 Revit/IFC 双源不跨集合，且在组内按内容摘要去重。
- **C3 注册工具与可复核轨迹**：候选逐步生成 `trace` 与 `rationale`（轮廓面积题会独立复算外环与孔洞面积），并通过 `bim-project-tools@1`（当前 24 个纯函数工具，JSON Pointer 绑定证据）执行复算验证参考计划，记录 `executionDigest`。v3 起带单位的数值参数复用 `attribute` 候选类别和奖励，参考计划使用 `read_quantity@1` 读取 `/value`（不做单位换算）；长度仍使用 `read_length_m@1` 与 `feet_to_mm@1`/`metres_to_mm@1`。v4 的 `text-attribute` 使用 `read_text@1` 读取规范化 `/value`；v6 的 `link-status` 使用 `read_link_status@1` 读取 `/status`，`link-offset` 使用 `vector_length_m@1` 读取三维 `/translationM` 并计算长度（六位小数）。受控偏好对包括单位混淆、错误链接状态（`wrong-link-status`）、向量长度误加一米（`wrong-vector-length`）等单点扰动；零值或文本无法安全构造不同负例时只保留 PAL 的错指针或降级工具版本对。
- **受控偏好对与可验证奖励**：`preference.jsonl` 为每题生成经 `bim-project-reward@1` 复核的 `text-qra` 与 `pal-qra` 正负对比样本（涵盖单位混淆、漏扣孔洞、单条件过滤、缺证推断室外、错误证据指针、未注册工具版本等单点扰动）；`rlvr.jsonl` 冻结参考答案、计划与执行摘要。
- **脱敏审计**：逐条扫描宿主机路径（`/Users/`、`/home/`、`C:\`）、源文件后缀（`.rvt` / `.ifc` / `.dwg`）、原始 UUID 及 `--forbid` 指定禁用词，命中即失败关闭；清单记录每个输出文件的 SHA-256 摘要。

### 冻结项目集评测与 C3 受控执行

`bim-dataset evaluate-project`（库函数 `loadProjectSplit` / `evaluateProjectSplit`）读取 `bim-dataset package` 产出的冻结留出集，对本机 Ollama 模型执行独立零样本评测：

```sh
node cli/dist/cli.js bim-dataset evaluate-project .data/frozen-v1 \
  --split test --model gemma4:12b -o .data/frozen-v1/eval-gemma4-12b.json
```

- 拒绝加载 `train` 集合，加载前逐文件核对 SHA-256 摘要并重新执行每条参考计划校验 `executionDigest`。
- `pal-qra` 视图只执行通过 C3 门禁（`C3-03` / `C3-04` / `C3-06` / `C3-07`）的注册工具计划，以工具执行结果作为采纳答案，不采信模型自述数值。
- 报告汇总 `correct`、`localization`、`numerical`、`falseBindingOnMissing`（缺证误绑定，奖励 `-1`）、`abstainedOnComputable`、`formatFailures`（奖励 `-0.5`）、`meanReward`、`planExecuted`、`planRejectedByGate` 及按 `byKind` / `bySource` 分层指标。

### 阶段 4：图模对齐、跨版本变更对与受控操作沙盒

- **视图对象对齐（`view-align`）**：`node cli/dist/cli.js bim-dataset view-align <project-dir> <level-id> <output-dir> [--image-size 1024]`。调用现有 `renderLevel` 渲染平面 SVG，按 `viewBox` 与 `scale(1,-1)` 映射每个可见对象到局部米制包围盒、像素包围盒及归一化包围盒，标记后绘制重叠的遮挡抽检项（`needsOcclusionReview`），输出去标识的 `view-locate` / `view-count` / `view-overlap` 候选，默认状态为 `pending-human-spot-check`。
- **跨版本变更对（`diff-revisions`）**：`node cli/dist/cli.js bim-dataset diff-revisions <before> <after> <output-dir> --group <code> [--reasons reasons.json]`。兼容 Revit 与 IFC 双源（目录或 ZIP），按稳定源标识（`revitUniqueId` / IFC `GlobalId`）对比前后两版，区分 `added`、`deleted`、`modified` 与同位置不同稳定标识的 `recreated`（复制重建），追踪宿主变更波及的子构件（`impactedChildren`）；变更原因仅引用显式传入的变更记录（否则为 `unrecorded`）。Revit 修订的字段比较现包括：长度规范 `metres`；v3–v6 白名单带类型数值的规范 `value`（面积、体积、角度、数、整数及 v5 工程物理量）；布尔值 `true/false`；以及角色为 `attribute`、通过同一规范化与安全过滤的白名单内置文本。变更字段键为 `owner:BuiltInParameter` 或 `shared:<哈希前缀>`；原始标识、显示名、共享 GUID 原文、共享文本、角色 `raw` 文本、被过滤或为空的文本均不进入对比输出。数值差容限仍为 1e-9，显式 0 与缺失分开；字段删除保留在 `modified` 事件中但不再生成“新值”题。新增 `change-field` 答案可为数值、字符串或布尔；`diff-revisions` 输出目录现已接入 `bim-dataset package`（支持与 `project` 审核目录混合打包并按 `projectGroup` 隔离），`change-kind` / `change-field` / `change-impact` / `change-count` 分别经 `read_change_kind@1` / `read_change_after@1` / `count_distinct@1` / `count_change_kind@1` 复算并参与偏好对、RLVR、`curate` 与 `check-curated`（旧题型系统提示保持不变）。
- **智能体受控操作沙盒（`sandbox-replay`）**：`node cli/dist/cli.js bim-dataset sandbox-replay <project-dir> <op.json> -o <report.json> [--allowed-tables door wall]`。在隔离临时副本中校验并回放白名单操作（`update-param` / `add-row` / `delete-row`），校验目标表范围、前置值（`expectedBefore`）、宿主依赖保护（未允许级联时拒绝删除仍有门窗引用的墙）与后置不变量，并自动执行回滚及逐文件 SHA-256 还原验证（`rollbackVerified`），绝不修改原始项目目录。

## 本地审核与失败分析

在仓库根目录构建 CLI 后运行。报告只写入新文件。以下示例沿用前文的审核目录和合成基线。

```sh
out=$(mktemp -d .data/bim-dataset/check.XXXXXX)
node cli/dist/cli.js bim-dataset audit .data/review-v1 -o "$out/audit.json"
node cli/dist/cli.js bim-dataset package "$out/dev" .data/review-v1 --allow-pending
node cli/dist/cli.js bim-dataset validate-split "$out/dev" -o "$out/splits.json"
base=.data/bim-dataset/synthetic-v1
node cli/dist/cli.js bim-dataset analyze-failures "$base/dataset.json" \
  "$base/gemma4-12b-zero-shot.json" -o "$out/failures.json"
```

- `audit` 读取 v4 审核目录。参数 presentRate 的分母为清单中所有已记录状态的总和，无观测时为 null。未导出的参数不在分母内。对象失败、显式零答案、完全重复题单独计数。无题、清单题数或分类计数不符、同输入答案冲突、参考计划复算失败时 ok 为 false。冲突和复算失败位置从第一个非空记录起按 1 编号。通过检查不授予训练许可。
- `validate-split` 检查 v2 冻结包，核对文件摘要、项目组归属、集合计数、参考执行及各视图提示。按题型、问题和证据生成摘要，递归排序 JSON 对象键，保留数组顺序和对象编号，忽略答案。不同集合（含 dev-unapproved）命中相同输入时输出 overlaps，供复核，不自动删除。重复输入可能来自共用事实。此检查无法排除改编号、近似户型、镜像楼层或改写问句造成的泄漏，也不验证清单本身的可信来源。
- 两项检查在 ok 为 false 时保留报告并以非零状态退出。文件损坏、摘要不一致或项目组重复分配等结构错误直接报错退出。
- `analyze-failures` 支持合成 evaluate 的 pilot 和全量报告。校验冻结输入和逐题提示摘要，离线重放原始回复，不请求模型。summaries 中 family 为 null 表示整个视图。每条回复可有多个标签，flagged 按回复去重。raw-false-pass 和 raw-pass-on-fail 分别以 indeterminate、expectedFail 为分母，包含能解析出 outcome 的格式失败回复。格式失败或对象定位错误时不继续归因到数值和工具。报告只输出定位、分类和摘要，不复制回复正文。

## 针对误放行的单字段对照

```sh
node cli/dist/cli.js bim-dataset counterfactual research/benchmarks -o .data/bim-dataset/pairs.json
```

针对首版合成题生成 7 对 PAL-QRA 开发样本。普通窗逐步补适用性、补净高，再比较 899、900、901 mm。飘窗先恢复证据版次，再用独立合成假设比较起算面。防火门比较新旧复核版本。生成时复跑工程判定器，按原始原因码集合固定提示，校验每对用户输入仅改变 field 指定的字段。输出包含来源摘要、配对摘要与两端监督消息。仅用于 rsi-development，部分端点复用原题，不能作为独立留出数据。真实项目须重新获取合规量测和复核记录，不能直接改写版本或起算面。

## 几何近重复复核与 IFC 身份

```sh
node cli/dist/cli.js bim-dataset audit-geometry .data/review-a .data/review-b -o .data/geometry-review.json
```

按输入顺序从 0 编号审核目录，读取 v4 清单和 geometry.jsonl。分别对单房间及同层已绑定房间整体计算边集摘要，保留孔洞与房间相对位置，消除平移、直角旋转、镜像、环起点和方向差异。1 mm 与 50 mm 两档网格独立报告，同一布局可能命中两次。网格舍入不能保证检出某距离内的全部偏差。缺少楼层绑定时仅参与房间比较，整层结果只涵盖实际导出轮廓。crossGroup 表示不同项目组，需结合切分清单和量测基准复核。不会自动判定泄漏、删除样本或识别户内房间分组。

diff-revisions 默认按 IFC GlobalId 匹配，合并楼层使用排序后的来源集合，宿主先按版内 expressId 解析。单一来源的原因键为 ifc-global:<GlobalId>，也可用 scope/table/id。缺失或重复标识、宿主冲突会阻断。仅当两版均无 GlobalId 且确需复读旧包时可显式指定 `--legacy-express-ids`，此时 identityBasis 为 legacy-expressId-unverified，重编号可能导致误判。

## 反事实评测和单房间 IFC 批次

从仓库根目录使用新目录运行，评测需要本机 Ollama 中已安装的模型。IFC 生成与打包可独立运行。

```sh
mkdir -p .data/bim-dataset
out=$(mktemp -d .data/bim-dataset/run.XXXXXX)
node cli/dist/cli.js bim-dataset evaluate-counterfactual research/benchmarks --model gemma4:12b -o "$out/pal.json"
node cli/dist/cli.js bim-dataset synthetic-ifc "$out/models" --count 128
node cli/dist/cli.js bim-dataset audit-geometry "$out"/models/case-*/review -o "$out/geometry.json"
node cli/dist/cli.js bim-dataset package "$out/dev" "$out"/models/case-*/review --allow-pending
node cli/dist/cli.js bim-dataset validate-split "$out/dev" -o "$out/splits.json"
```

反事实评测从基准重新生成七对数据，用 pairsDigest 对照原包。结构化 PAL 每个任务只请求一次。correctlyChanged 与 correctlyStable 都要求两端对象和结论正确，按参考结论是否应变化分组。completeCorrect 另要求状态、原因、计划和数值正确，缺值须为 null。无效回复和请求失败计入分母。仅评分候选计划，不执行模型代码。

synthetic-ifc 生成 1–512 个单层矩形房间夹具，默认 16 个，按索引变化轴线尺寸、墙厚和门名义宽度。各目录保存 source.ifc、导入的 project 与审核目录 review。按显式 FootPrint 轮廓核对面积（容差 1e-6 平方米）和门名义宽度（毫米），再复算候选。summary.json 记录参数、题数和摘要。只为这两项提供独立参数参考。所有变体同属一个开发组，不能据此构造独立留出集。门名义宽度不用于判定通行净宽。

### 双层房间与门网络

将上述生成步骤换成下列命令即可沿用相同的审核、打包和切分检查。使用新的输出目录。

```sh
node cli/dist/cli.js bim-dataset synthetic-ifc "$out/models" --layout --count 128
```

底层为两排房间，门连接形成链、分支或环路。二层为两个连通房间，分隔位置与底层错开。模型只包含用于测试的墙、门、房间及其关系，不代表完整建筑。以毫米给出生成参数，summary.json 中的 neighbors、doorRooms 均使用从 0 开始的房间序号。逐房间按平面位置和标高绑定导入轮廓，核对面积、门两侧房间和名义宽度；另比较邻居数、边界墙数和跨层投影面积的数值集合。投影参考按矩形区间交集计算。所有布局属于同一开发组 synthetic-layout-v1。去重后行数不能作为独立建筑、拓扑或户型数量。

### 门网络推理

`synthetic-ifc --layout` 在逐门核对生成参数与导入结果后，对底层生成以下四种题。普通 project 导入没有完整性保证，不自动生成此类题。图由 rooms、doors 清单和每扇门对应的无向边组成。所有结论限于给出的合成图，不涵盖实际通行条件、疏散距离或安全判定。

| 题型 | 注册工具 | 口径 |
|---|---|---|
| door-distance | door_distance@1 | 原图最少经过的门数 |
| door-reachable | door_reachable@1 | 移除指定门后是否仍有路径 |
| mandatory-door | mandatory_door@1 | 原图有路径且移除指定门后断开，对应必经门 |
| room-components | room_components@1 | 移除指定门后连通分量总数，计入孤立房间 |

参考标签使用 Floyd–Warshall，工具使用广度优先遍历。缺门边、重复门、未知端点或自环不接受。平行门按各自编号独立删除。PAL 评分要求单步绑定题目指定工具和顶层字段 /graph、/start、/end、/door 中所需的参数，允许无向起终点互换。只有新题提示追加这四个工具，旧题提示保持不变。

## 楼板反事实批次与冻结包抽样

```sh
mkdir -p .data/bim-dataset
out=$(mktemp -d .data/bim-dataset/curated.XXXXXX)
node cli/dist/cli.js bim-dataset slab-batch research/benchmarks "$out/slabs"
node cli/dist/cli.js bim-dataset curate .data/frozen-v1 "$out/subset" --split dev-unapproved --cap 100
```

第二条命令的输入须为含所选集合的 package v2 目录。两条命令相互独立，输出目录须不存在。

- `slab-batch` 使用 JG-03 合成阈值 100 mm 和 8 种底面高程。每组顶底高程分别用 m 和 mm 表达，8 档厚度与 4 种阻断条件均经过既有诊断和判定器核对。阻断包括未确认、量测组冲突、适用性过期和缺少量测组。pal-qra.jsonl 只用于 rsi-development。pairs.json 从等值题出发记录单字段变化，unit-groups.json 记录参考答案相同的四种单位编码。编号取自规范化提示输入摘要。同一场景的单位变体不可拆分为独立评价任务。
- `curate` 先校验整个冻结包，跨集合重复输入会阻断导出。仅接受已有 train 或 dev-unapproved，不提升权限。按项目组和任务 ID 的 SHA-256 排序，默认每题型最多保留 100 题。门网络可达性和必经门分别等量抽取是与否，奇数上限向下取偶数，缺任一类别时停止。其余小类不重复填充。
- 输出 JSONL 保留来源项目组、原集合、题型和任务编号。三种 SFT 视图用 messages，RLVR 保留冻结参考与执行摘要，四份文件逐行对齐。DPO 用 chosen/rejected 两段完整消息数组，仅保留原有偏好对并重新评分，按项目组、任务编号及 view 关联。manifest.json 记录输入清单摘要、抽样分布、条数和文件摘要。抽样结果不直接作为 evaluate-project 的冻结包使用。
- 可使用 `node cli/dist/cli.js bim-dataset check-curated <curated-dir> -o <report.json> [--max-tokens 4096] [--forbid <tokens...>] [--export-dir <out-dir>]` 做训练前质检与通用训练器格式适配：逐文件校验 SHA-256、SFT/RLVR 行对齐、消息角色模板、PAL 执行摘要、DPO 提示前缀与奖励差、保守启发式 token 预算（`conservative-cjk-latin-heuristic@1`，不替代具体模型真实 BPE 分词器）及脱敏复扫；全部通过时可选导出 OpenAI chat SFT 与 TRL DPO JSONL，并强制保留 `dev-unapproved-only` 权限标记，不提升授权级别。
