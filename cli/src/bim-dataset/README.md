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

按 [Revit 增强导出](../../../revit-addin/README.md#数据集增强导出-v2) 准备目录或根级 ZIP。使用尚不存在的输出目录，给同源项目及其不同版本分配同一个不含身份信息的随机组码。

```sh
node cli/dist/cli.js bim-dataset project .data/export.zip .data/review-v1 --group P000128
```

公共函数为 `buildProjectCandidates(path, projectGroup)`。读取 [v2 契约](../../../spec/dataset_context.schema.yaml)，兼容 v1 门窗包。检查工程版本、JSONL 摘要、ID 映射、涉及的 CSV 文件、参数状态和单位。空导出、缺少增强包或绑定不一致时拒绝生成。源包摘要用于发现不一致，不证明来源真实性。

- `manifest.json` 标记 review-only 和 pending，包含项目组摘要、版本与对象文件摘要、对象失败数、关系空值数、参数状态统计和候选数。分母限于增强导出覆盖的行。未核对源文档全部构件。
- `graph.jsonl` 逐行保存已观测节点 object、category 和 edges。instanceOf、hostedBy、belongsToLevel 仅来自 Revit 原生引用。目标可在导出范围外，例如类型，仍保留局部代号。edgeCount 统计非空引用，resolvedEdges 只计目标也有节点的引用。missingRelations 统计空槽位，含不适用槽位，不是缺陷数。
- `byTable` 统计实际导出的各表行数。内置参数按 [共用清单](revit-profile.json) 校验，v2 额外接收共享长度参数并将 GUID 映射为包内 S 编号。共享参数名与 GUID 均不进入候选。清单中的空数组表示未配置该归属的内置参数。
- `candidates.jsonl` 每行含 kind、evidence、question 和 answer。支持参数读取、英尺转毫米（保留至小数点后六位）、关系目标、宿主所属楼层两跳查询及按类别每组最多 32 条的局部计数。两跳题必须有宿主节点和宿主的楼层引用，证据中保留两个节点。失败对象不出题，缺失参数不补零。参数值不作为工程复核值。
- 对象代号只在当前导出内有效，按首次出现分配。候选不复制原始 ID、项目名称和参数名称。局部代号及摘要不能保证完全匿名。正式训练前仍需授权、脱敏复核、去重、项目级切分和标注审核。此输出不直接接入合成试跑的 evaluate 命令。

更多类别、链接文档、空间推理和后训练见 [四阶段规划](../../../research/BIM_DATASET_ROADMAP.md)。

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
- **C3 注册工具与可复核轨迹**：为全部 14 类候选生成逐步 `trace` 与 `rationale`（轮廓面积题会独立复算外环与孔洞面积），并通过 `bim-project-tools@1`（13 个纯函数工具，JSON Pointer 绑定证据）执行复算验证参考计划，记录 `executionDigest`。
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
- **跨版本变更对（`diff-revisions`）**：`node cli/dist/cli.js bim-dataset diff-revisions <before> <after> <output-dir> --group <code> [--reasons reasons.json]`。兼容 Revit 与 IFC 双源（目录或 ZIP），按稳定源标识（`revitUniqueId` / `expressId`）对比前后两版，区分 `added`、`deleted`、`modified` 与同位置不同稳定标识的 `recreated`（复制重建），追踪宿主变更波及的子构件（`impactedChildren`）；变更原因仅引用显式传入的变更记录（否则为 `unrecorded`）。
- **智能体受控操作沙盒（`sandbox-replay`）**：`node cli/dist/cli.js bim-dataset sandbox-replay <project-dir> <op.json> -o <report.json> [--allowed-tables door wall]`。在隔离临时副本中校验并回放白名单操作（`update-param` / `add-row` / `delete-row`），校验目标表范围、前置值（`expectedBefore`）、宿主依赖保护（未允许级联时拒绝删除仍有门窗引用的墙）与后置不变量，并自动执行回滚及逐文件 SHA-256 还原验证（`rollbackVerified`），绝不修改原始项目目录。
