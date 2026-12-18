# 实现与验证状态

### 2026-12-18 · AreaFeatureExporter 显式缺证与失败房间记录

修改 `revit-addin/Area/AreaFeatureExporter.cs`：`area_features.json` 升为版本 2，不再只把无闭合体积等房间异常写入 `errors` 后省略该房间；每个已映射房间均有一条按 scope/UniqueId 稳定排序的结构化记录，顶层 `summary` 汇总 total/observed/unavailable/extractionFailed/coverGeometryWarnings。成功记录的覆盖采样与边界字段保持，并增加 status observed 及覆盖证据状态（无内部采样时为 unavailable/no-interior-samples，比例 null）；非正面积、缺定位点、缺包围盒记 unavailable 及稳定 reason，不记录警告异常；处理中异常记 extraction-failed、reason geometry-extraction-failed、detail 原始异常文本，保留既有 `Area room ...` 警告和 priorWarnings。失败记录的 isCommon/covered/enclosed/connectedToIndoor 均为 JSON null，coverEvidence/enclosureEvidence 为 unavailable，采样数、比例、覆盖实体和目标属于 null/空，connections 为空；不输出 false、零覆盖或空边界作为阴性证据。下游面积输入仅接收显式布尔值，null 不会被自动转为 false；旧 v1 房间证据仍兼容。

Golden Nugget 真机重导出（`.data/golden-nugget-v23-area-final.zip`，1m43s）验证：area_features version 2、summary `{total:90, observed:85, unavailable:0, extractionFailed:5, coverGeometryWarnings:0}`；5 条失败分布在 lv-13 sp-2、lv-48 sp-2/sp-4/sp-5/sp-6，全部 geometry-extraction-failed、四个确认布尔 null、覆盖/边界证据 unavailable、采样数/比例 null、覆盖/边界/连接数组空；其余85条 observed 且均有覆盖采样。宿主 dataset 清单仍 v23、count1815、failed0、priorWarnings5，错误列表仍为原5条 Area room 警告。扩展 GoldenNuggetExportTests 对这些状态、错误与汇总一致性逐条断言并通过；Revit Debug/测试项目与 Release 插件构建0警告0错误；CLI `src/area/project.test.ts` 3/3通过。同步更新 Revit README 与 CLI area README；未提交 Git。

### 2026-12-18 · Golden Nugget 全表实模导出与复核

使用指定 Autodesk Revit 2026 随附项目 `BIM_Projekt_Golden_Nugget-Architektur_und_Ingenieurbau.rvt`，通过 `GoldenNuggetExportTests.Export_AllDatasetTables_WithLinkedDocuments` 以默认 v23、全部 UI 可选表、已加载链接内容、DatasetContext/DatasetLinks、无网格、不写回 ID 导出。原始 ZIP（`.data/golden-nugget-v23-fixed.zip`，2175526 字节）保留在受控私有区，不提交项目模型或导出内容。

**实模发现并修复的三项问题：**

- **同一类型跨表导致 CLI 误报类型/族冲突。** 真实模型同一 name-only 系统类型 UID 同时出现在 wall 与 structure_wall（3 个类型）、beam 与 brace（3 个类型）。原 v14 name-only 族隔离键包含表名，使同一类型在不同表算出不同族代号，触发“类型与族身份冲突”。按契约改为仅按私有 `FamilyName` 归并，同一类型的所有表引用共享同一类型/族节点；新增跨表回归测试。observed 可加载族仍按 Family UniqueId 归并。此问题是 CLI 过度约束了合法系统类型复用，不需要改原始类型 UID。
- **链接机电文档把实例绑定共享参数误记为 type owner。** 原导出遍历 `instance.Parameters` 与 `type.Parameters`，Revit 会把 `InstanceBinding` 的共享参数也暴露在 `ElementType.Parameters`，导致链接 D1 有 671 条 `owner:"type"` 而文档绑定为 instance 的记录（如 Luftvolumenstrom、SC_Typ、DIN 276）；CLI 的绑定/owner 一致性校验正确拒绝。Revit 导出现在在读取共享参数前按 `ParameterBindings.get_Item` 的 `InstanceBinding`/`TypeBinding` 校验实际 owner，只保留匹配位置的真实观测；链接 D1 的 present 参数由 36010 降为 35339（移除 671 条误记），绑定/owner 不一致为 0，宿主参数不变。未放宽 CLI 校验。
- **真实规模打包触发 V8 字符串长度上限。** 180487 条候选生成 text-QA 147 MB、text-QRA 178 MB、PAL-QRA 841 MB、偏好对 1051 MB 时，`bim-dataset package` 将数组一次 `join` 成巨大字符串报 `Invalid string length`。命令层 `emit` 改为每约 4 MB 有界块同步写入并同时更新 SHA-256，避免单个巨大字符串；实际包 2334592679 字节（约 2.33 GB），5 个文件的 SHA-256 全部与清单一致，默认 Node 堆即可完成。流式输出字节与 JSONL 格式未改。

**真机导出与审核结果：**

- Revit 导出耗时约 1m39s，退出成功；仅有 5 条既有的 `Area room ... The input solid is not a closed geometric volume` 非致命面积特征警告（`priorWarnings=5`），对象行无失败。这些房间的面积/覆盖特征只可视为提取不完整，不能当作零值或阴性证据。
- 宿主清单 v23：1815 行 = 1726 原生 + 89 派生（connector-port 26、slab-opening 63），failed 0，全部 observed。实际有内容的表 28 张；cable_tray/column/conduit/duct 为空。宿主包含 87 种材料、85 个观测构造类型、20 项固定实体层串联热阻复算和 15 项解析热阻对照，materials 缺失 0、提取失败列表 0；226 个已观测类型、75 个族（按名称/UID 去重）；2 个阶段、3 个设计选项（observed designOption 行 78）、workset 全为 not-workshared；group/assembly 均 none；生命周期 created observed 1527、demolished observed 31，派生行无原生元数据。
- 一个根链接已加载并导出 D1 `BIM_Projekt_Golden_Nugget-Gebaeudetechnik`：7197 行 = 5782 原生 + 1415 派生 connector-port，failed 0；表的行数：level 39、wall 1、slab 1、duct 277、pipe 2381、cable_tray 12、mep_node 2447、equipment 175、terminal 449、connector 1415；priorWarnings 0、91 个共享定义、材料清单存在。该子文档另有一个未加载链接（路径 E2281/E17761）；没有递归读取未加载内容。宿主根链接 loaded 1、变换均 identity。
- 构建后的 CLI 已成功读取修复后的 ZIP：`bim-dataset project` 输出 v23/contextVersion 23、180487 条去标识候选，failed 0，trainingPermission pending；`coordination={phases:2,designOptions:3,worksets:0}`、`membership={groups:0,assemblies:0}`、`typeSummary={types:226,families:75}`、`containment={rooms:69,spaces:0}`。按题型：relation 80177、attribute 47627、conversion 14882、text-attribute 22698、two-hop 13199、count 330、footprint-area 88、projection-area 448、higher-level 390、missing-room 85、room-side 119、boundary-count 84、neighbor-count 52、room-chain 23、filtered-count 281、link-status/link-offset 各 2；图边 83318、解析 69051、missingRelations 2175（未解析边不等同提取失败）。空间复核 D1：定位 roomToSpace 57、noHit 33；3×3 网格 roomToSpace 411、noHit275、differentHeightPairs4、multiSourceTargets1、distinctPairs57；切片 sameHeight380、bothAtAllSamples17、midpoint both31、reference both17；未出现提取失败或映射失败。子文档 MEP 轮询：owners5741、ports11545、systems96、pairs5361、paths2336、failedSystems0、failed0。
- `bim-dataset package --allow-pending` 实际生成 dev-unapproved 包：180487 examples、去重 0、auditPassed true、reward `bim-project-reward@1`、toolset `bim-project-tools@1`。仅作为本地开发复核包，不是授权训练集，也没有运行模型训练。

验证：修复后 Revit 插件与测试项目 Debug 构建 0 警告 0 错误；真机全表导出测试再跑通过（1m39s）；CLI ESM/DTS 构建通过、`tsc --noEmit -p cli` 0 错误、`bim-dataset` 22 文件 248 项通过；实际 180487 条打包及 5 个文件摘要复验通过。新增明确真机入口 `GoldenNuggetExportTests`（允许并报告既有 area 非致命警告；其他错误拒绝）。未提交 Git；包保留在 `.data` 且源模型包含真实项目文本，需按受控私有数据处理。

### 2026-12-18 · Revit V24 修复与 V25 原生三维实体交叠导出

- **修复 V24 链接 MEP Space 几何失败。** `DatasetVerticalSegments.TryExtractClosedSolids` 在 Revit 2026 对链接 MEP Space 调用 `SpatialElementGeometryCalculator.CalculateSpatialElementGeometry` 抛 `InvalidOperationException: Failed to calculate the room 3d geometry.` 时，改用 `SpatialElement.get_Geometry(Options)` 返回的原生 Solid；仍只接受体积正且有面的原生闭合实体，绝不由包围盒/层高/采样合成实体。验证了同一 Space 的 `Volume > 0`、`CanCalculateGeometry == true` 但计算器失败，而原生 `get_Geometry` 返回相同体积 Solid。先前失败的 Snowdon Architectural 竖向交叉复核恢复通过，V24 显式测试 5/5 通过。
- **V25 Revit 原生导出落地。** 新增 `DatasetSolidOverlaps`：同阶段、异类别的宿主 Room 与链接 MEP Space 候选由变换后的 8 角点包围盒筛选并合入 v22 网格命中（`grid-and-bbox` / `bbox-only` / `grid-only`）；以原生闭合 Solid 的 `BooleanOperationsUtils.ExecuteBooleanOperation(...BooleanOperationsType.Intersect)` 计算交叠体积，源/目标/交叠体积由 ft³ × 0.028316846592 输出 m³。输出 `hostRevision`、`linkedDocumentId`、`linkedRevision`、`placementPath`、`host-internal-xyz`、`ft3`/`m3`、`finish`、容差、`solid-volume-overlap@1`、预算（默认最多 2000 对）、遗漏统计、每对候选来源/状态/交叠关系及 `solidMeta`。包围盒只筛选，绝不算体积；镜像降级 `degraded-mirror`，无效实体记 `degraded-invalid-solid`，不伪造零值。每条完成记录同时原生输出 `sourceRatio`/`targetRatio`（零分母为 null），每个有完成记录的源对象输出 `unionCoverageM3`：无正体积交叠为 0、单一正目标用该交叠、多目标由 Revit 布尔并集合成后取体积；并集失败时省略该可选字段，绝不直接相加充当并集。
- **设置与链路。** `ExportSettings` 增加默认关闭的 `DatasetSolidOverlaps`；Revit 导出弹窗在同时勾选数据集增强、链接内容时提供 V24/V25 两个附加复选框。V24 写版本 24，V25 写版本 25，关闭时仍写 v23；标志与版本沿宿主、链接子文档传递，保留既有 V24/V23 输出。CLI `project.ts` 接受版本 25，使原生 V25 包可进入审核、PAL 与打包链路。更新了 Revit/CLI README、dataset 契约 v24/v25 说明与 roadmap。

**实际执行结果（Revit 2026）：**

- Debug/Release 插件与 Debug 测试项目编译 0 警告 0 错误；CLI ESM/DTS 构建通过，`tsc --noEmit -p cli` 0 错误；`bim-dataset` 22 个测试文件 247 项通过。
- `DatasetVerticalSegmentsTests` 5/5 通过（含修复后的 `V24_Snowdon_Architectural_VerticalSegments_CrossCheck`，四例此前已通过），总耗时 4m39s；`DatasetSolidOverlapsTests` 2/2 通过，总耗时 2m34s，含直接多链接复核与 v24+v25 同时打开的完整 `ExportPipeline.RunExport`。
- Snowdon Architectural 的 V25 原生结果（`EnabledTables=["space"]` 端到端导出、保存于 `.data/v25-arch-pipeline.zip`）：6 个已加载根链接中 Plumbing / HVAC / Electrical 分别完成 118 / 194 / 216 条候选，共 528 条全部 `completed`；positive-overlap 33 / 43 / 48 共 124 条，余下 404 条为无界面接触的布尔空交集、分类 `disjoint`；0 touch-only、0 unavailable、0 extraction-failed。v24 竖向同时保留且全部完成。三项有交叠链接的 v23/v24/v25 三层交叉为 consistent 117/193/215、grid-missed-but-solid-overlap 1/1/1、conflict 0。V25 完整 `budget` 均 maxPairs 2000、未截断；`omissions` 分别记录 bbox-only 网格漏采等诊断。
- 构建后的 CLI 对实际 V25 ZIP 的 `bim-dataset project` 退出 0（contextVersion 25、54 个对象、2611 条候选；仅 space 表验证范围），CLI 独立通过版本 25 的实体交叠单位、体积上下界、预算、遗漏及三层交叉校验；`bim-dataset package --allow-pending` 打包 2611 条通过脱敏审计，`bim-project-tools@1`，`dev-unapproved`。

- **V25 可选比例与多目标并集补全。** completed 记录输出 sourceRatio/targetRatio（零分母 null）。对每个有 completed 记录的源对象输出 unionCoverageM3：无正目标为 0，单一正目标取该交叠，多个正目标时仅对正体积原生交叠实体逐次执行 `BooleanOperationsType.Union` 后取体积，失败则省略该源字段。复测 Plumbing 118、HVAC 194、Electrical 216 条记录均通过 CLI 比例/并集复算，unionChecksPassed 45/53/53 共 151 个源对象；HVAC 一处两正目标交叠为 169.426683、375.935950，报告并集375.935950（不是直接相加的545.362633）；Plumbing 一处两正目标198.757719、170.534047报告并集369.291766。更新后的原生 V25 pipeline 测试通过（2m09s），实际包经 CLI project 完整校验退出0。

边界：本轮仅对随附 Snowdon Architectural 真机验证；V25 仍是原生布尔观测并标记待独立几何复核，不是规范合规或面积确认；工作共享/其他专业/授权实模、镜像链接正向求交暂未覆盖。未提交 Git。

### 2026-12-18 · `engineering` C1 规则包语义审计与 C2 JT-11 条件依赖/跨对象影响重诊

- **C1 规则包语义审计与版本新鲜度**：`cli/src/engineering/rule-package.ts`（经 `cli/src/lib.ts` 导出）新增 `auditRulePackageSemantics` 与 `checkRuleBindingFreshness`，在 `verifyRulePackageV1` 之后拦截未审核候选（`unreviewed-candidate`，停留在 C1 不放行至 C3）、检测同类型同适用范围规则冲突（`duplicate-applicability-conflict`）与同文档多版次混用（`mixed-source-edition`），并按规则版本校验既有绑定的 `fresh`/`stale`/`missing` 状态。
- **C2 JT-11 外窗条件依赖图**：新增 `cli/src/engineering/window-feasibility-plan.ts`（`diagnoseWindowProtection`），基于 `ConditionalRequirementRule` 与 `diagnoseDependencies` 构造逐窗条件依赖图，仅当窗台净高严格低于触发限值时挂载 `guard` 防护证据依赖；覆盖等值不触发（`ready`）、缺防护精准定位至 `['rule', 'conditional-requirement@2', 'guard']`、飘窗非可踏面起算冲突（`semantic-mismatch`）、旧版证据（`stale-version`）及确认排除（`not-applicable`），直接兼容 `buildFeasibilityWorklist`。
- **C2 跨对象变更影响分析与补证后重诊**：`cli/src/engineering/feasibility-graph.ts` 新增 `analyzeCrossObjectImpact` 与 `rediagnoseAfterSupplement`，支持全局节点与 `<objectKey>::<nodeId>` 作用域节点的反向影响追踪（含环路拦截），补证后仅重诊受影响对象、跳过未受影响对象，并输出 `resolved`/`newly-blocked`/`still-blocked` 状态迁移明细。
- **本机验证（macOS ARM64）**：新增 `cli/src/engineering/c1-c2-mainline.test.ts`（3 项测试）；`npm test --workspace=cli -- src/engineering --testTimeout=30000` 通过（29 文件 **98/98**）；CLI 全量 `npm test --workspace=cli -- --testTimeout=30000` 通过（103 文件 **606/606**）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。

### 2026-12-18 · 阶段 4 跨版本变更对（`diff-revisions`）接入 PAL 与统一打包链路

- **C3 变更分析工具与布尔答案支持**：`cli/src/bim-dataset/pal-tools.ts` 新增 `read_change_kind@1`、`read_change_after@1`、`count_change_kind@1`（`change-impact` 复用 `count_distinct@1`），并将 `Value` 与 `sameAnswer` 安全扩展至支持 `boolean`（用于布尔 `change-field` 答案）。`project-reward.ts` 仅对变更题型在 `pal-qra` 视图追加变更分析工具声明，既有题型系统提示保持字节级不变。
- **偏好对、计算轨迹与统一打包**：`cli/src/bim-dataset/preference.ts` 新增 `wrong-change-kind`（混淆修改与复制重建等）与 `before-instead-of-after`（误用变更前旧值）单点扰动；`package.ts` 扩展 `buildCandidateTrace` 与 `packageProjectDataset`，可直接混合接收 `bim-dataset project`（v4）与 `bim-dataset diff-revisions`（v1）审核目录，统一执行授权门禁、按 `projectGroup` 隔离、脱敏审计、三视图 SFT/DPO/RLVR 打包，并与 `curate` 和 `check-curated` 全链路打通。
- **本机验证（macOS ARM64）**：`cli/src/bim-dataset/change-pairs-typed.test.ts` 新增端到端测试（`buildChangePairs -> packageProjectDataset -> curateProject -> checkCuratedDataset`）；`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（22 文件 **247/247**）；CLI 全量 `npm test --workspace=cli -- --testTimeout=30000` 通过（102 文件 **603/603**）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。

### 2026-12-18 · 抽样数据集训练前质检门禁与训练器格式导出（`check-curated`）

- **训练前质检与导出器**：新增 `cli/src/bim-dataset/train-readiness.ts`（经 `cli/src/lib.ts` 导出）与 `cli/src/bim-dataset/train-readiness.test.ts`（2 项端到端测试），并在 `cli/src/bim-dataset/command.ts` 注册 `bim-dataset check-curated <curated-dir> -o <report.json> [--max-tokens 4096] [--forbid <tokens...>] [--export-dir <out-dir>]`。
- **核对项**：校验 `curate` 产出的 `manifest.json` 全部文件 SHA-256 摘要与行数、`text-qa`/`text-qra`/`pal-qra`/`rlvr` 逐行对齐、`[system, user, assistant]` 角色模板、PAL `executionDigest` 复算、DPO 前缀一致与 `chosenReward > rejectedReward` 奖励差、保守中英文估算 token 分布（`min/p50/p95/max` 与预算溢出拦截，显式标明 `conservative-cjk-latin-heuristic@1`，不替代具体模型 BPE 分词器）及脱敏复扫；仅当全部通过时可选导出 OpenAI chat SFT 与 TRL DPO JSONL，并强制保留 `dev-unapproved-only` 权限标记，不提升训练许可。
- **本机验证（macOS ARM64）**：`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（22 文件 **246/246**）；CLI 全量 `npm test --workspace=cli -- --testTimeout=30000` 通过（102 文件 **602/602**）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。

### 2026-12-18 · V25 三维实体交叠离线契约、纯几何/数值校核与三层交叉检查

- **V25 可选契约**：在 `spec/dataset_context.schema.yaml` 新增 `solid_overlaps_v25`（默认关闭，保留 v23/v24 兼容），规定 `ft3 -> m3` 单位、边界选项、遗漏统计（`gridMissedPairs`、`noBoundingBoxCount`、`incomparableCount`）、预算截断（`budget.truncated` 与 `unprocessedPairs`）、镜像/无效实体降级状态及 `nativeReviewStatus: "pending-independent-geometry-check"` 约束。
- **V25 纯计算与数值约束模块**：新增 `cli/src/bim-dataset/solid-overlap.ts`（经 `cli/src/lib.ts` 导出）与 `cli/src/bim-dataset/solid-overlap.test.ts`（5 项测试），实现 8 角点保守包围盒变换（`transformAabbCorners`）、包围盒筛选与 v22 网格漏采识别（`screenSpatialBboxCandidates`）、体积上下界守恒与分母非零比例复算（`verifyVolumeOverlapMetrics`，满足交换对称性）、多目标并集覆盖守恒核对（`verifyMultiTargetUnionCoverage`，禁止直接相加）及 V23/V24/V25 三层交叉一致性检查（`crossCheckSpatialLayers`）。
- **CLI 校验接入**：`cli/src/bim-dataset/linked-spaces.ts` 接入可选 `spatialCheck.solid` 校验（拒绝 `<= v24` 携带 `solid`），统计互斥终态、预算截断、多目标并集复核、三层交叉计数，并通过 `onDiagnosis` 对接 V26 `solid-volume-overlap` 诊断。
- **本机验证（macOS ARM64）**：`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（21 文件 **244/244**）；CLI 全量 `npm test --workspace=cli -- --testTimeout=30000` 通过（101 文件 **600/600**）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。Revit 原生三维实体布尔求交与已知尺寸真机夹具仍待 Windows/Revit 2026 环境实施与对照。

### 2026-12-18 · V24.6 回归对比报告工具（CLI 与合成回归）

- **V23 vs V24 回归对比器**：新增 `cli/src/bim-dataset/regression-report.ts`（经 `cli/src/lib.ts` 导出）与 `cli/src/bim-dataset/regression-report.test.ts`（2 项测试），并在 `cli/src/bim-dataset/command.ts` 注册 `bim-dataset compare-regression <baseline-review-dir> <candidate-review-dir> -o <report.json> [--markdown <report.md>] [--metrics <metrics.json>]`。
- **核对项**：逐放置汇总并校验 V24 竖向终态互斥守恒（`requested === positiveOverlap + confirmedDisjoint + touchOnly + boundaryIndeterminate + unavailable + failed`，未完成项不计为零）；对比 `graph.jsonl` 节点与边一致性；对比既有题型 `candidates.jsonl` 输入指纹、答案与 `verifiedReferencePlan` 计划及 `executionDigest`；单独验证新增 `vertical-overlap` 候选；透传模型版本、输入选择、耗时、包大小与峰值内存，输出 JSON 报告与可读 Markdown 摘要（`v24-regression-report@1`），不通过时返回非零退出码。
- **本机验证（macOS ARM64）**：`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（20 文件 **239/239**）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。真实 Snowdon V23/V24 真机包回归仍待 Windows/Revit 2026 环境生成后直接运行该命令验收。

### 2026-12-18 · V26 端到端 CLI 主链路与双人复核裁决工作流

- **V24/V26 竖向交段候选接入主链路**：
  - `cli/src/bim-dataset/linked-spaces.ts` 新增无侵入式可选回调 `onVerticalRecord` / `onDiagnosis`（不改变既有 `verifySpatialLink` 返回值），在完成 v24 单位、共线、变换往返与 v23 交叉验证后，将源/目标区间平移至局部最小端点 0 剔除绝对 Z 坐标，并生成 V26 C2 诊断。
  - `cli/src/bim-dataset/project.ts` 为 v24 非冲突、非不确定记录生成去标识 `vertical-overlap` 候选，并汇总 `spatialReviewChecklist`（`v26-review-checklist@1`）；v23 及更早导出包保持 0 变化。
  - `cli/src/bim-dataset/pal-tools.ts`、`project-reward.ts`、`preference.ts`、`package.ts` 接入 `vertical-overlap`：`referencePlan` 映射至 `vertical_interval_overlap@1`，`projectMessages` 仅对 `vertical-overlap` 追加竖向区间工具声明（旧题型系统提示字节级不变），`preference` 构造 `source-length-as-overlap` 与 PAL 错指针/降级工具版本负例，`packageProjectDataset` 输出三视图 SFT、偏好对与 RLVR。
- **V26 双人独立标注、裁决与发布门禁**：
  - `cli/src/bim-dataset/spatial-correspondence.ts`（并经 `cli/src/lib.ts` 导出）新增 `mergeSpatialAnnotations`、`adjudicateSpatialChecklist` 与 `validateAdjudicatedChecklistForRelease`：强制双人审阅人 ID 不同、统计一致率与分歧列表、拒绝未完成双人标注的裁决、要求分歧与诊断覆写附带非空理由、禁止将 `semantic-mismatch` 裁决为 `match`，并在发布门禁校验脱敏（路径/后缀/UUID/自定义禁用词）及跨集合 `pairDigest` 隔离。
  - `cli/src/bim-dataset/command.ts`：`bim-dataset project` 在存在诊断时额外写出 `spatial-review-checklist.json`，新增 `bim-dataset spatial-review merge|adjudicate|verify` 子命令。
- **本机验证（macOS ARM64）**：`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（19 文件 **237/237**）；CLI 全量 `npm test --workspace=cli -- --testTimeout=30000` 通过（99 文件 **593/593**）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。真实授权项目双人人工标注/裁决、Windows/Revit 2026 真机导出验证（V24.3/24.5/24.6、V25）与模型权重训练仍待后续推进。

### 2026-12-18 · V26 离线核心（C1/C2 诊断与 C3 有界工具）及 CLI 类型债清理

- **V26 C1/C2 空间对应语义与诊断**：新增 `cli/src/bim-dataset/spatial-correspondence.ts`（已由 `cli/src/lib.ts` 导出）与 `cli/src/bim-dataset/spatial-correspondence.test.ts`（6 项测试）。显式分离 `point-containment`、`vertical-line-overlap`、`solid-volume-overlap` 与 `human-confirmed-correspondence` 四类概念，按 `(placementPath, documentId, revision, phaseId, kind, objectId)` 隔离作用域，禁止由离散点或一维线段推算面积/体积比例；C2 诊断输出 `one-to-many`、`many-to-one`、`one-way-hit`、`geometry-conflict`、`near-boundary` 及 `missing-phase-map` / `invalid-transform` / `document-mismatch` / `missing-solid` / `human-review-required` 等缺证/负例阻断；提供去标识双人复核清单构造器 `buildSpatialReviewChecklist`（`v26-review-checklist@1`）。
- **V26 C3 有界工具注册**：在 `cli/src/bim-dataset/pal-tools.ts` 新增受限端口 `metric-intervals`（单侧上限 64 段、有限且非逆序）与注册工具 `vertical_interval_overlap@1`（复用 `intersectVerticalIntervals`，容差内不确定边界由 `C3-07` 阻断输出确定值），并在 `cli/src/bim-dataset/project-reward.ts` 保持既有 `pal-qra` 提示与旧工具版本回放完全不变。
- **基线 24 项 `tsc` 类型错误清理**：修复 `cli/src/area/project.test.ts`、`cli/src/area/shanghai-property.test.ts`、`cli/src/engineering/allocation.test.ts`、`cli/src/engineering/overlap.test.ts`、`cli/src/engineering/rule-package.test.ts`、`cli/src/engineering/window-study.test.ts` 中的 24 项联合类型收窄/类型标注错误（未改断言逻辑）。
- **本机验证（macOS ARM64）**：`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（19 文件 **234/234**）；CLI 全量 `npm test --workspace=cli -- --testTimeout=30000` 通过（99 文件 **590/590**，macOS 下 `initProject` 4/4 通过，Windows 下 `initProject` 单位失败仍需在 Windows 环境复查）；`node node_modules/typescript/bin/tsc --noEmit -p cli/tsconfig.json` **0 错误**；`npm run build --workspace=cli`（ESM + DTS）通过。真实授权项目人工双人标注/裁决、Revit 2026 原生几何提取（V24.3/24.5/24.6、V25）与模型权重训练仍待后续推进。
- **V24.3 / V24.5 Revit C# 端到端导出链路已起草（未编译验证）**：新增 `revit-addin/DatasetVerticalSegments.cs`、`revit-addin/Tests/DatasetVerticalSegmentsTests.cs`（含 `ExportPipeline.RunExport` 端到端 V24 导出测试与 Snowdon 交叉复核），并在 `ExportSettingsForm.cs`（`DatasetVerticalSegments = false` 默认关闭）、`ExportPipeline.cs`、`DatasetLinkExport.cs`、`DatasetContextExporter.cs` 与 `DatasetLinkedSpaces.cs` 完成可选 V24 开关、宿主/子文档 `version = 24` 同步、`placementPath` 传递与 `spatialCheck.vertical` 挂载（关闭时保持原 v23 导出完全不变）。本机无 Windows / .NET 8 / Revit 2026，尚未执行 `dotnet build` 或 Revit 集成测试。

### 2026-12-18 · v24 竖向线段契约、纯区间运算与 CLI 复算（24.1 / 24.2 / 24.4）

- **24.1 契约定义**：在 `spec/dataset_context.schema.yaml` 新增可选 `vertical_segments_v24` 与 `spatialCheck.vertical` 规范（默认关闭，保留现行 v23 导出与切片兼容），固定文档与修订、放置路径、对象类别与 ID、源/目标阶段、网格索引、参考坐标系（`linked-internal-xyz`）、原始/规范单位（`ft`/`m`）、几何来源、容差、算法版本（`vertical-line-interval@1`）及 `not-requested` / `unavailable` / `extraction-failed` / `completed` 四态。
- **24.2 纯区间运算**：新增 `cli/src/bim-dataset/vertical-intervals.ts`（并从 `cli/src/lib.ts` 导出）与 `cli/src/bim-dataset/vertical-intervals.test.ts`（11 项单测），覆盖空集、多段、相切、嵌套、逆序与非有限值拒绝、去重、内部重叠合并、真实空隙保留、容差内微小缝隙/交叠不确定状态、负高程、`ft/mm/m` 单位换算、双方交换对称性、整体平移不变性及标量采样点分类。
- **24.4 CLI 校验与复算**：`cli/src/bim-dataset/linked-spaces.ts` 与 `cli/src/bim-dataset/project.ts` 接入可选 v24 校验与复算（兼容 v23 及旧包，拒绝旧版携带 `vertical`），校验修订/文档/放置路径、引用范围与阶段映射、英尺转米、端点共线、变换往返与 `parallelToHostZ`，复算区间交集及上界守恒，互斥统计请求/交叠/无交/相切/边界不确定/不可用/失败/跳过数，并对照 v23 三采样高度分别报告一致、近边界、冲突与不可判定。`cli/src/bim-dataset/linked-spaces.test.ts` 新增 3 项测试覆盖镜像旋转变换、倾斜变换、v23 三点交叉诊断及各类篡改拒批。
- **本机验证（macOS ARM64）**：`npm test --workspace=cli -- src/bim-dataset --testTimeout=30000` 通过（18 文件 **228/228**，较 v23 基线 214/214 新增 14 项），`npm run build --workspace=cli`（ESM + DTS）通过，`tsc --noEmit` 在 `bim-dataset` 下 0 错误。本机无 Windows / Revit 2026 / `dotnet`，**24.3（Revit 原生实体线求交）、24.5（Revit 集成测试）与 24.6（实模回归报告）**未在本机执行。

### 2026-12-18 · v23 链接空间同高切片复核

- 在链接坐标系固定网格命中点 XY。对有高差的点，在高差中点及目标参考高度复核原来两个对象的包含状态，CLI 核验高度、坐标变化与结果结构。仅为离散点证据。
- Revit 2026 Snowdon 建筑和暖通链接测试均通过。建筑 947 个命中点中 760 个同高，其余 187 个在三个高度均被双方包含。暖通 320 个命中点中 271 个同高，其余 49 个中有 47 个在三个高度均被双方包含。切片无读取失败或缺证。
- 建筑、暖通双向仍有 42 对一致关系。v22 新增的单向关系对应网格索引 1、2（从零起算）。两点在暖通采样高度及下移 1.7399 m 处均被双方包含，下移 3.4798 m 至建筑参考高度后仅被 Room 包含。不能由三个高度推算完整交叠体积或认定模型错误。
- CLI 与 Revit 测试项目构建通过，dataset 214/214。全量 568/570，initProject mm、ft 仍失败。全局类型检查有 area、engineering 测试 24 项错误。V22、V23 两专业四包通过 CLI 复读与 PAL 验证，候选内容摘要按模型一致。未部署。

### 2026-12-18 · v22 跨文档网格采样

- 保留 v21 单点，另取同高 3×3 包围盒网格，源对象外部点和失败点不查询。按链接实例统计源目标对和高差，多来源统计隔离宿主阶段。采样不能证明空间分割合并或面积比例。
- Revit 2026 Snowdon 建筑、暖通链接集成测试均通过。按全部加载链接汇总，建筑命中 947 点、121 对，其中 22 对存在采样高差。暖通命中 320 点、43 对，其中 7 对存在高差。源点和查询失败均为 0。仅对照建筑与暖通这对文档，原有 42 对双向命中保留，暖通向建筑增加 1 对。该空间 9 点中 2 点在源外，其余 5 点命中原房间、2 点命中另一房间。后两点在最小 Y 一排，较目标房间参考点高 3.4798 m，反向网格未命中该关系，仍需同高复核。
- CLI 与 Revit 测试项目构建通过，dataset 212/212。全量 566/568，initProject mm、ft 仍失败。全局类型检查仍有 area、engineering 测试 24 项错误。V21 与 V22 建筑、暖通四包通过 CLI 复读和 PAL 验证，候选内容摘要按模型一致。未部署。

### 2026-12-18 · v21 跨文档空间采样

- 启用 DatasetLinks 和 space 后，按直接链接实例读取 GetPhaseMap，转换源对象定位点上方 1 m 的内部坐标。源点须在源对象内，命中后以目标包含测试复核。CLI 复算变换，检查目标类别、阶段及采样覆盖。私有数据包含未放置的 Room 和 MEP Space，不生成跨文档训练标签。
- Revit 2026 Snowdon 建筑、暖通两个链接集成测试通过，各有 6 个加载链接。建筑 600 次查询含 121 次命中、41 次有同阶段目标但未命中、438 次无已知对应类别。暖通 402 次分别为 42、25、335。查询失败、阶段未映射及目标点复核冲突均为 0。单独对照两个 ZIP 的建筑与暖通空间目录及阶段序列，双向命中的 42 对身份完全相同。两文档间为单位变换，旋转和平移仅有合成测试。单点结果不证明唯一匹配或几何等同。
- Revit 测试项目和 CLI 构建通过，V21 两包及 V16 链接包通过 CLI 复读和 PAL 参考计划验证。dataset 210/210，全量 564/566（initProject mm、ft 失败），全局类型检查仍有 area、engineering 测试 24 项错误。未部署。

### 2026-12-18 · v20 空间点位复核

- 按阶段和引用记录 Revit 空间点包含结果，私有坐标使用文档内部英尺。原生成对点没有方向假设。缺少原生点时，直立直墙门窗采用插入点 XY、包围盒中间高度、沿墙法向两侧各半墙厚加 100 mm 的诊断采样，其他适用实例可使用插入点。点位不能证明整体包含或归属正确性。
- Revit 2026 Snowdon 建筑 578 条引用，墙侧采样 541 条，其中 536 条至少一点在内、5 条全部在外（门 FromRoom 3、窗 ToRoom 2），37 条无适用点位。暖通 1351 条插入点引用，1318 条在内、33 条在外（机电节点 23、末端 10）。两包均无原生单点或成对计算点正例。无点位和全部在外留待复查，未自动修改原生归属。
- Revit 建筑原生元数据、暖通端口集成测试通过。V19、V20 建筑和暖通四包通过 CLI 复读及 PAL 参考计划验证，候选摘要按模型一致，点位提取失败 0。
- CLI 与 Revit 测试项目构建通过，dataset 207/207，全量 561/563，initProject mm、ft 失败。全局类型检查仍有 area、engineering 测试 24 项错误。未部署。

### 2026-12-18 · v19 族实例跨阶段空间归属

- 按阶段读取原生 Room、FromRoom、ToRoom、Space。CLI 校验阶段顺序、已知生命周期、目标目录和创建阶段一致性，候选及版本差分仍用创建阶段。
- Revit 2026 原生元数据、暖通端口及临时测试门三项集成测试通过。建筑 249 条有效、498 条不适用，暖通 1543 条有效、1543 条不适用。与 v18 的 7168 个创建阶段字段一致。两扇临时创建的门分别覆盖新建、既有、拆除和同阶段创建拆除，关闭时未保存模型。测试门未验证跨阶段房间目标发生变化或几何包含。
- 三个 v19 包和两个 v18 包通过 CLI 复读和 PAL 参考计划验证。v19 阶段及引用读取失败均为 0，未核验空间目标为 0。CLI 和 Revit 测试项目构建通过，dataset 207/207。全局 tsc 仍有 area、engineering 测试的 24 项错误。未部署。

### 2026-12-18 · v18 房间与机电空间目标核对

- Revit 2026 重新导出 Snowdon 建筑、暖通项目。建筑目录含 49 个 Room 和 36 个 MEP Space，暖通目录含 40 个 MEP Space。与 v17 建筑、v16 暖通对照，996 和 6172 个归属字段的目标 ID 或状态逐项一致，引用提取失败均为 0，未核验目标分别由 36、40 降至 0。
- Revit 测试项目与 CLI 构建通过，原生元数据和暖通端口集成测试通过，dataset 207/207。新旧四包均通过 CLI 复读与 PAL 参考计划验证，候选数分别保持 38465、63501，图节点无重复。仅核对创建阶段引用及目标身份，未验证几何包含。未部署。

### 2026-12-18 · v17 修复 v12–v15 复核问题

- Revit 增加文档阶段序列、直接成员目录和阶段读取异常隔离。CLI 按文档检查身份冲突、创建与归属阶段一致性及成员双向证据。失败行及缺少完整覆盖依据的单侧缺失不判增删。
- Revit 2026 构建通过，Snowdon 建筑和临时工作共享项目测试通过，分别核对 45 个分组和 1 个装配。v17 两包与 v16 建筑、暖通、链接三包均通过 CLI 复读及 PAL 参考计划验证，无重复图节点。建筑包 36 个、暖通包 40 个空间目标未在对象表核验。旧包不具备 v17 阶段顺序及反向成员证据。
- CLI 构建通过，dataset 207/207。全量 561/563，initProject 的 mm、ft 用例失败。tsc --noEmit 在 area、engineering 测试中报告 24 项错误。未部署。

### 2026-12-18 · v12–v15 复核及 v16 机电端口

现有 v12–v15 已有生命周期、组织归属、类型与族、创建阶段房间和空间引用。本轮补齐跨放置协调代号隔离、同类型族冲突与归属阶段校验。宿主版本差分比较有证据的原生身份，跳过单侧缺证或阶段不一致的空间归属并报告 skippedMetadata。跨版变更以合成测试验证，未完成授权多版本实模人工验收。

[原生机电取证](../revit-addin/DatasetConnections.cs) 与 [CLI 拓扑](../cli/src/bim-dataset/mep-topology.ts) 只使用同域、双向确认的物理端口对。新增 peer_owner@1 和 mep_chain@1。路径题仅表示同系统构件邻接，不能证明内部通路、运行流向或故障。设备所属房间及空间沿用创建阶段观测。

Revit 2026 真机 Snowdon HVAC 初始四类机电表及楼层，2607 行，5155 个端口，148 个系统，2528 对物理连接，854 条同系统两跳构件题。37 个明确开口，62 条引用无法定位到已观测对端构件。63501 条候选逐条 PAL 复算与开发打包审计通过，仅 dev-unapproved。建筑包 38465 条、含六份链接的示例 78362 条、旧 v11 建筑包 36018 条均通过逐条复算。给排水示例 12414 个端口、5786 对连接、2753 条两跳构件题，135439 条候选通过复算。

电气回归初次发现线管及桥架因读取不适用的流向而漏行。修复标准段端点与 connector.csv 流向提取。临时线管正例通过后已移除，原版 Electrical 样例及独立 connector.csv 宿主绑定测试复跑通过。原版 3014 个物理端口、645 对双向连接，26314 条候选通过复算。896 个非目标端口被排除，1 个构件无端口管理器，59 个连接未解析，607 条引用未定位到已观测对端构件。未观测到物理端口系统身份，不生成同系统路径；不能据此判定没有电气回路。

CLI ESM/DTS 构建通过，dataset 16 文件 196 项通过。全 CLI 延长超时后 550/552，既有 initProject mm 和 ft 断言未通过。独立 tsc 仍有 area 与 engineering 测试 24 项错误。后续验收范围见 [路线图](BIM_DATASET_ROADMAP.md#v12-以后的剩余验收)。

### 2026-12-18 · Revit 增强导出 v15 原生房间与空间引用

v15 为原生 observed `FamilyInstance` 增加创建阶段下的房间/空间引用观测 `containment`，完整保留 v14 类型/族、v13 membership、v12 lifecycle、v11 材料构造、v10 共享引用及全部旧投影；v14 及更早包不要求也不产生 containment 题。

- **原始导出。** [DatasetContextExporter.cs](../revit-addin/DatasetContextExporter.cs) 对非 `FamilyInstance` 记 `not-applicable`；对 FamilyInstance 取 `CreatedPhaseId` 对应 `Phase`，调用 `get_Room/get_FromRoom/get_ToRoom/get_Space(phase)`，分别记录私有目标 UniqueId/原名（observed）、空（none）或异常（extraction-failed）。阶段缺失时 phase 为 unavailable、四个引用为 extraction-failed，不伪造归属。仅记录创建阶段的直接 API 返回；Room 与 MEP Space 保持区别，不推断其他阶段、占用合规或防火分区。派生行、失败行不写该字段。
- **CLI 校验与投影。** [project.ts](../cli/src/bim-dataset/project.ts) 对 v15+ 原生行校验 not-applicable/evaluated、phase 状态及私有 ID、四个引用状态/名称/非自引用；未观测记录不得携带标识名称。observed 引用用目标私有 UniqueId 映射到与导出房间共用的 E 代号，未导出目标可得到未解析代号。observed 引用在原生节点 edges 增加 `room/fromRoom/toRoom/space` 并生成“所属房间 / 起始房间 / 终止房间 / 所属空间标识是什么？”关系题；复用 `read_edge@1`。评审清单 `containment` 只统计该放置不同已观测房间目标（room/fromRoom/toRoom）与空间目标（space），链接子放置同样携带自己的计数；原始房间/空间名与目标 UniqueId 不进入评审输出。工具集保持 `bim-project-tools@1` 22 个。

真机实测（Revit 2026 Snowdon Architectural，表 level/space/wall/window/door/roof/slab/stair）：插件及测试构建 0 警告 0 错误；显式测试 `DatasetContext_ReadsNativeMetadata`（v15，含 containment 逐项对照 API）通过。原始 v15 共 1699 行：1687 原生 observed 均有 containment，12 派生均无。`not-applicable` 1438；`evaluated` 249，全部 phase observed。引用状态：`room` observed 133 / none 116；`fromRoom` observed 158 / none 91；`toRoom` observed 162 / none 87；`space` observed 125 / none 124；合计 578 个 observed 引用。observed 分布：门 fromRoom 75、toRoom 139、room 93、space 87；窗 fromRoom 83、room 40、toRoom 23、space 38。共引用 49 个不同房间目标与 36 个不同空间目标。CLI 输出 `containment = {rooms:49, spaces:36}`，候选总数 38465（较 v14 的 37887 增加 578 条引用题：所属房间 133、起始房间 158、终止房间 162、所属空间 125）；`relation` 6310，图边 13450 / 已解析 4096（新增边 578，其中 453 指向已物化的已导出房间/对象）。v14 `typeSummary={types:115,families:27}`、v13 membership、v12 coordination、材料/参数/文本/链接候选保持。原始房间/空间名与 UniqueId 扫描未进入评审输出。真实 v15 审核目录打包 38465 条通过脱敏审计，`toolset=bim-project-tools@1`，输出 `dev-unapproved`。

验证执行：CLI ESM/DTS 构建通过；`bim-dataset` 15 个测试文件 186 项全部通过。新增 v15 合成测试覆盖 evaluated/not-applicable、room/fromRoom/toRoom/space 四个局部代号、fromRoom 指向已导出房间时解析到同一节点、参考计划逐条复算、计数/边数变化，以及缺失 containment、非法状态、不适用记录携带引用、缺 phase、unavailable 携带 ID、phase 自引用或携带原名、引用非法状态/缺 ID/缺名/自引用、none 携带 ID、空间自引用、缺引用字段、extraction-failed 携带名称等拒绝。仍仅 dev-unapproved，未执行授权实模人工校验、其他阶段引用、跨版本 containment 比较或权重训练；既有 initProject、area/engineering 问题未触及。

### 2026-12-18 · Revit 增强导出 v14 原生类型与族身份

v14 为原生 observed 行增加 `typeIdentity`（Revit `ElementType` 与族身份），完整保留 v13 分组/装配、v12 生命周期、v11 材料构造、v10 共享引用等全部字段；v13 及更早包不要求也不物化类型/族节点，冻结候选不变。

- **原始导出。** [DatasetContextExporter.cs](../revit-addin/DatasetContextExporter.cs) 对每个原生 observed 行记录被引用类型的私有 UniqueId/名称；`FamilySymbol` 解析到 `Family` 元素时 `family = observed`（私有 UniqueId/名称），其他系统类型使用 `FamilyName` 记 `name-only`，不可用为 `none`，类型缺失/非 `ElementType` 为 `unavailable`，异常 `extraction-failed`。不复制族几何、族参数、未引用类型或族目录；派生行、失败行不写。实测 54 个房间的类型不是 `ElementType`，正确保留 `unavailable`。
- **CLI 校验与物化。** [project.ts](../cli/src/bim-dataset/project.ts) 对 v14+ 校验 typeIdentity 状态、名称、非自引用及 family 字段；observed 类型的局部代号必须等于原生 `relations.instanceOf`。每个文档放置按首次出现将不同已观测类型物化为类别“构件类型”的 E 节点（复用既有类型代号），将不同 observed 族（按族 UniqueId）或 name-only 族（按私有名称隔离键）物化为类别“族”的 E 节点。类型节点增加 `belongsToFamily` 并生成“E# 的所属族标识是什么？”关系题；原生 instanceOf 边解析到类型节点。类型/族节点参与局部计数、`edges` 与 `resolvedEdges`，链接放置携带各自 `manifest.typeSummary`。原始类型名/族名/UniqueId 不进入评审输出；工具集仍为 `bim-project-tools@1` 的 22 个，仅扩展 `read_edge@1` 题面解析。

真机实测（Revit 2026 Snowdon Architectural，表 level/space/wall/window/door/roof/slab/stair）：插件及测试构建 0 警告 0 错误；显式测试 `DatasetContext_ReadsLifecycleMembershipAndTypeIdentity`（v14）通过并逐行对照 Revit API。原始 v14 共 1699 行：1687 原生 observed 均有 typeIdentity，12 派生均无。类型状态 observed 1633 / unavailable 54；family 引用 observed 249（18 个不同族元素 UniqueId） / name-only 1384（9 个不同系统族名）。原始不同已观测类型 115、族 27。CLI 输出 `typeSummary = {types:115, families:27}`，总数 37887 条候选，较 v13 的 37767 增加 120：115 条所属族关系题（每类型一条）与 5 条类别计数题（115 类型按每块 32 条为 4 条，27 族为 1 条）；`relation` 5732、`count` 63，图边 12872 / 已解析 3643。v13 的 `membership={groups:45,assemblies:0}`、v12 `coordination={phases:2,designOptions:2,worksets:0}`、材料/参数/文本/链接候选保持。对原始类型名和族名做精确值扫描未发现进入评审输出（通用 `Level` 子串仅出现在公开边名 `belongsToLevel`）。真实 v14 审核目录打包 37887 条通过脱敏审计，`toolset=bim-project-tools@1`，输出 `dev-unapproved`。

验证执行：CLI ESM/DTS 构建通过；`bim-dataset` 15 个测试文件 170 项全部通过。新增 v14 合成测试覆盖类型/族节点物化、共享 observed 族与 name-only 系统族、局部代号、instanceOf 解析、belongsToFamily 参考计划逐条复算、类型/族计数，以及 v13 无 typeSummary 的冻结兼容；拒绝缺失 typeIdentity、非法状态、unavailable 携带 ID、类型缺名、name-only 携带 ID、非法族状态、类型与 instanceOf 不一致、自引用类型/族、族缺名/缺记录、none 带名等。仍仅 dev-unapproved，未进行授权实模人工标注、跨版本 type/族比较或权重训练；既有 initProject、area/engineering 问题未触及。

### 2026-12-18 · Revit 增强导出 v13 分组与装配归属

v13 为已观测原生对象增加模型组织元数据 `membership`（Revit 编辑分组与装配实例），完整保留 v12 生命周期、v11 材料目录/构造层、v10 共享定义/引用、v9 链接快照及旧参数投影；v12 及更早包不要求也不产生 membership 候选。

- **原始导出。** [DatasetContextExporter.cs](../revit-addin/DatasetContextExporter.cs) 在原生 observed 行写 `group`（由 `Element.GroupId` 解析 `Group` 的私有 UniqueId/名称，或无/异常状态）与 `assembly`（由 `Element.AssemblyInstanceId` 解析 `AssemblyInstance` 的私有 UniqueId/名称/成员数，或无/异常状态）。派生行和失败行不写；不展开组成员、嵌套组、链接内成员或装配内部几何。实测发现 Revit `GroupType` 属性返回类对象而不是稳定标量枚举，故未写入该字段，避免输出无意义 `Autodesk.Revit.DB.GroupType` 字符串。
- **CLI 校验与投影。** [project.ts](../cli/src/bim-dataset/project.ts) 对 v13+ 原生行校验 membership 结构、状态、名称/计数与禁止自引用，拒绝未观测记录携带标识名称计数；相同原始组 UniqueId 名称或相同装配 UniqueId 的名称/成员数冲突时失败关闭。每份文档放置按首次出现分配局部 `G1…`/`A1…`，在原生节点 `edges` 增加 `group`、`assembly` 并生成“分组标识 / 装配标识”关系题；none/extraction-failed 不出边不出题，代号不属于 E 对象节点、不展开成员。评审清单 `membership` 只列出该放置不同分组/装配种数，链接子放置同步保留自己的计数；原始名称、UniqueId、成员清单不进入输出。工具集保持 `bim-project-tools@1`（22 个），复用 `read_edge@1`，参考计划解析新增分组/装配题面。

真机实测（Revit 2026 Snowdon Architectural，表 level/space/wall/window/door/roof/slab/stair）：插件与测试构建 0 警告、0 错误；显式测试 `DatasetContext_ReadsLifecycleMetadata`（已扩为校验 v13 membership，同时核对 v12 lifecycle）通过。原始 v13 1699 行：1687 原生 observed、12 派生（派生均无 lifecycle/membership）。membership 状态：`group` observed 419 / none 1268；`assembly` observed 0 / none 1687。observed 分组分布于 wall 337、slab 45、door 37，共 45 个不同原始组；该示例无装配实例，observed 装配路径由合成 CLI 测试覆盖。构建版 CLI 从真实 ZIP 生成 37767 条候选（较 v12 的 37348 增加 419 条分组题，即 observed group 行数），`coordination = {phases:2, designOptions:2, worksets:0}` 保持，`membership = {groups:45, assemblies:0}`，关系候选 5617 条。原始组名、装配名、UUID、阶段/选项名与路径扫描未进入评审输出。真实 v13 审核目录打包 37767 条通过脱敏审计，`toolset=bim-project-tools@1`，输出 `dev-unapproved`。

验证执行：CLI ESM/DTS 构建通过；`bim-dataset` 15 个测试文件 156 项全部通过。新增 v13 合成测试覆盖 G/A 代号分配与复用、仅 observed 出题、分组/装配边被 `read_edge@1` 正确读取、原名称不泄露、v12 无 membership 字段冻结输出，以及缺失 membership、组名冲突、装配名/成员数冲突、自引用组/装配、none 携带标识、非法状态、零成员数、缺名称等拒绝。本轮未重跑 Revit 其他显式集成测试、全 CLI 其余命令套件、独立 tsc、授权实模验收或权重训练；既有 initProject/area/engineering 问题未触及。

### 2026-12-18 · Revit 增强导出 v12 对象生命周期与协调元数据

v12 为已观测原生对象记录 Revit 创建阶段、拆除阶段、设计选项和工作集；保留 v11 材料目录、v10 共享定义/引用、v9 链接快照及全部旧字段。旧包继续读取且不要求或投影 `lifecycle`，真实 v11 材料候选保持冻结。

- **原始导出。** [DatasetContextExporter.cs](../revit-addin/DatasetContextExporter.cs) 在每个原生 observed 行的私有 `lifecycle` 中写入 `phaseCreated`、`phaseDemolished`、`designOption`、`workset`；派生行与失败行不写。阶段/设计选项仅在 Revit API 可解析时保留原始 UniqueId 与名称；无效 ID 为 `none`，异常 `extraction-failed`。工作集仅在 `doc.IsWorkshared` 时读取 WorksetId、名称、类别、isOpen、isEditable，非工作共享记录为 `not-workshared`，不编造工作集。原始名称/ID 只留私有包。
- **CLI 校验与投影。** [project.ts](../cli/src/bim-dataset/project.ts) 仅在 v12+ 校验生命周期形状、状态、布尔/整数字段、自引用和缺失观测不得携带标识名称；同一文档相同阶段/选项 UniqueId 的名称、相同工作集 id 的名称+类别签名冲突时拒绝。每个文档放置按首次出现分配局部 `P#`/`O#`/`W#`，为已观测项在原生节点 `edges` 增加 `phaseCreated`/`phaseDemolished`（阶段代号）、`designOption`、`workset` 并生成中文 `relation` 题；none/not-workshared/extraction-failed 不出边不出题。它们是协调代号而非 E# 对象节点。评审清单 `coordination` 仅汇总观测到的阶段/选项/工作集种数，链接放置按子文档汇总，不输出原始名称、ID、工作集状态或路径。
- **工具与轨迹。** 复用既有 `read_edge@1`，`bim-project-tools@1` 保持 22 个工具；关系参考计划解析新增“创建阶段/拆除阶段/设计选项/工作集”题面。未改跨版本变更对；生命周期变更比较属后续工作。

真机实测（Revit 2026 Snowdon Architectural，表 level/space/wall/window/door/roof/slab/stair）：插件与测试构建 0 警告 0 错误；新增显式测试 `DatasetContext_V12_ReadsLifecycleMetadata` 通过并逐行对照 Revit API。原始 v12 共 1699 行：1687 原生 observed、12 派生（派生行均无 lifecycle）。原生生命周期观测：`phaseCreated` observed 1615 / none 72；`phaseDemolished` observed 6 / none 1681；`designOption` observed 36 / none 1651；`workset` not-workshared 1687（该示例非工作共享，observed 工作集路径仅由合成 CLI 测试覆盖）。共解析 2 个不同阶段、2 个设计选项、0 个工作集；CLI `coordination = {phases: 2, designOptions: 2, worksets: 0}`，生命周期题 1657 条（1615+6+36）。构建版 CLI 从真实 v12 ZIP 生成 37348 条候选，保留材料/文本/链接题，原始阶段名、选项名、工作集名、UUID 与路径扫描未进入评审输出。真实 v12 审核目录打包 37348 条通过脱敏审计，`toolset=bim-project-tools@1`，输出 `dev-unapproved`。

验证执行：CLI ESM/DTS 构建通过；`bim-dataset` 15 个测试文件 145 项通过，其中新增 v12 合成测试覆盖 P/O/W 局部代号、阶段复用、设计选项/工作集边、关系题参考计划逐条复算、v11 无 coordination 冻结投影，以及缺失 lifecycle、名称冲突、自指选项、非法状态、none 携带 ID、工作集字段缺失、阶段缺名称等拒绝。Revit 显式测试 `DatasetContext_V12_ReadsLifecycleMetadata`、`DatasetContext_ReadsTypedBuiltInsAndSharedValues`、`DatasetContext_V7_ReadsThermalAndLoadDensities`（含材料与构造回归）在 v12 构建下通过。未修改或重跑全 CLI 其余命令套件，既有 initProject 两项失败与 area/engineering 类型检查问题未触及；授权实模人工复核及权重训练仍待开展。

### 2026-12-18 · Revit 增强导出 v11 材料与构造层

[材料契约](../spec/dataset_context.schema.yaml) 按文档记录所选对象的材料、热工资产、复合构造层和本体及涂装用量。CLI 校验目录摘要与引用、层序、英尺和米换算、固定构造总厚度。新增 series_resistance@1，仅计算有完整正值证据的固定各向同性固体层，忽略表面热阻和热桥。未使用材料、实际安装状态和节能合规未验证。

Revit 2026 插件和测试项目构建通过，Snowdon 建筑及链接两项真机测试通过。建筑包 1668 行，62 种材料，46 项热工资产观测，68 个构造类型，191 层，3494 条本体和 92 条涂装用量，3 处材料未解析。16 个可复算构造的未舍入串联热阻与 Revit 解析热阻最大绝对差为 1.11×10⁻¹⁶ m²K/W。一个竖向可变构造层厚总和不等于类型宽度，已排除在固定厚度校验及串联计算之外。

构建版 CLI 逐条 PAL 复算通过，v11 建筑 36018 条，含 6 份链接文档的另一示例 59745 条。v10 两包复读分别为 28742 和 52523 条。CLI ESM/DTS 构建、dataset 135/135 通过。全 CLI 延长超时后 489/491，initProject 的 mm、ft 断言仍失败。独立 tsc 仍有 area 和 engineering 测试 24 项错误。

### 2026-12-18 · Revit 增强导出 v10 共享定义、引用及电气参数

[数据契约](../spec/dataset_context.schema.yaml) 新增私有 sharedDefinitions、共享 ElementId 引用、电流和电气频率。两种导出均写 v10，linksEnabled 区分链接模式。仅已解析引用生成局部关系题，未赋值或特殊 ID 保留原因。项目绑定信息只覆盖遇到的定义，不枚举未绑定项。

Revit 2026 插件及测试项目构建 0 警告、0 错误。共享参数、Snowdon 建筑与链接三项真机测试通过，受控材料引用、6 A 与 50 Hz 读取通过。建筑示例 3282 次共享参数观测全部记录，此前不支持的 1614 次均为同一个类型级图片引用未赋值。实际 ZIP 经构建版 CLI 复读，v10 建筑 28742 条、链接 52523 条，分别与 v8、v9 示例候选数量相同，四包逐条参考计划复算通过。已赋值引用的 CLI 投影和异常输入用合成测试验证。未验收授权项目或图片内容。

CLI ESM/DTS 构建和 dataset 125/125 通过。全 CLI 30 秒超时配置下 479/481，既有 initProject mm、ft 两项断言仍失败。独立 tsc 在 area 和 engineering 测试中仍报 24 项错误。

### 2026-12-18 · Revit 增强导出 v9 链接文档

[可选链接导出](../revit-addin/README.md#选择链接内容) 按文档保存只读数据快照。CLI 校验各子清单和对象绑定，按放置路径分配局部标识，生成所属链接关系和可复算候选。默认关闭时维持 v8。仅在导出包内区分身份，不推断碰撞、跨专业空间关系或跨版本对应。

Revit 2026 插件及测试项目构建通过，新增链接测试及原宿主窗测试通过。Snowdon Architectural 示例选择 level、wall、beam、duct。ZIP 复读宿主 1087 行，6 份链接文档 2327 行，24 个下级链接未加载。3444 个图节点标识互异，52523 条候选经 verifiedReferencePlan 逐条复算通过。旋转与平移组合、重复实例、循环引用、路径及摘要异常使用合成测试。未验证真实多层加载项目、人工工程裁决和授权实模。

CLI ESM/DTS 构建通过，dataset 专项 117/117。全 CLI 默认 5 秒在并发运行时出现超时，30 秒复跑 471/473，剩余 initProject 的 mm、ft 两项断言失败。独立 tsc 仍有 area、engineering 测试 24 项错误。

### 2026-12-18 · Revit 增强导出 v8 质量诊断

[导出契约](../spec/dataset_context.schema.yaml) 在清单中保留选择表、逐表执行结果、原始与最终行数、已观测对象共享参数分类统计。链接加载未知保留 null，文件与变换分开取证。[CLI](../cli/src/bim-dataset/README.md) 校验清单与对象行并兼容 v1–v7。表执行完成不保证对象完整，未绑定共享参数和链接文档内部对象仍未采集。

Revit 2026 插件及测试项目构建 0 警告、0 错误。Snowdon 示例 DatasetContext 集成测试 6/6 通过。CLI ESM/DTS 构建通过，dataset 110/110 通过，含 v8 合成异常与重复共享参数观测。独立 tsc 在 area、engineering 测试仍报 24 项错误。Snowdon 建筑示例另行导出 v8 ZIP 并经构建后的 CLI 复读，8 表 1668 个对象，失败 0 行，28742 条候选，6 个链接均已加载。共享参数共检查 3282 次，记录 1668 次，存储类型不支持 1614 次，分类异常 0 次。观测次数包含重复类型，不等同于独立参数数。尚未验收授权真实项目。

### 2026-12-18 · JG-03 反事实批次与 IFC 分层抽样

[slab-batch 与 curate](../cli/src/bim-dataset/README.md#楼板反事实批次与冻结包抽样) 已接入 CLI。JG-03 生成 384 条 PAL 开发样本，pass、fail、indeterminate 各 128 条，352 对单字段变化，96 个单位等价组。原 41 题冻结 dataset.json 逐字节一致。沿用同一合成项目，不计入独立留出。

从 5432 条 IFC 开发数据按题型上限 100 抽取 1161 条，保留 16 个题型。面积、投影、楼层比较三类占比由 59.0% 降到 25.8%。门网络两类是非题各含 50 个正例和 50 个反例。三视图与 RLVR 编号顺序一致，另输出 2120 对 DPO 对话，全部保持 dev-unapproved。两个命令重复导出文件一致。CLI 构建通过，dataset 103 项、全 CLI 459 项通过，额外 tsc 检查仍有 area 和 engineering 共 24 个错误。未进行权重训练或训练器兼容性验证。

### 2026-12-18 · 合成底层门网络推理

[四类门网络题](../cli/src/bim-dataset/README.md#门网络推理) 已接入开发批次。128 个双层模型生成 27669 条候选，同组去重后 5432 条，另有 9127 对偏好数据。新增 1491 条，含最少门数 265、移门后可达 586、必经门 586、连通分量 54。两类是非题共享端点，答案互补，可达题中 431 条为是。样本数不能代表独立拓扑数量。仅 dev-unapproved，无跨项目留出或新模型推理。

CLI 构建通过，dataset 101 项及全 CLI 457 项 Vitest 通过，额外 tsc 检查在 area 和 engineering 仍报 24 项错误。两次打包文件一致，新增批次和上轮 3941 条旧包均通过 validate-split。未在实模验证。

### 2026-12-18 · 双层 IFC 布局与门网络

[synthetic-ifc --layout](../cli/src/bim-dataset/README.md#双层房间与门网络) 增加链式、分支、环路和错位跨层投影。128 个合成夹具含 1106 个房间、892 扇门和 1106 个正面积投影。逐房间位置与面积、逐门连接与宽度、邻接数量、边界墙数和投影面积集合核对通过。24613 条候选按组去重后保留 3941 条，另生成 6145 对偏好数据。冻结包校验通过，仅有 dev-unapproved 一组。几何审核标记 387 个待复核簇。去重后面积、投影与楼层高低题合计 3203 条，房间链路题只有 32 条。未验证真实户型或训练效果。

### 2026-12-18 · 本机反事实推理与合成 IFC 批次

[命令与计分口径](../cli/src/bim-dataset/README.md#反事实评测和单房间-ifc-批次)。本机 Gemma4 12B 结构化 PAL 对 10 个共享端点全部返回格式有效的结果，判定正确 3/10，应阻断的 6 题中 5 题回答通过。要求改变结论的 4 对和保持结论的 3 对均无两端同时正确。样本来自既有失败题，未作独立泛化评价。

首个三维网格派生轮廓面积 12.280184 m²，与矩形参考 12.2816 m² 有偏差。改用显式二维 FootPrint 生成 128 个开发夹具，逐一导入并核对面积、门名义宽度及候选复算。4096 条候选组内去重后保留 203 条（128 条面积题），生成 270 对偏好数据。仅 dev-unapproved 一组，冻结包校验通过。50 mm 网格命中 36 个待复核簇，含房间和楼层两种统计。未进行权重训练。CLI 构建、dataset 97 项与全 CLI 453 项测试通过，额外 tsc 检查仍有 area 和 engineering 共 24 个错误。

### 2026-12-18 · 房间与楼层指纹、IFC 跨版本身份

[audit-geometry 与 diff-revisions](../cli/src/bim-dataset/README.md#几何近重复复核与-ifc-身份) 已接入 CLI。合成轮廓验证镜像、平移、厘米偏差、孔洞及房间相对位置，web-ifc 单房间导入夹具通过指纹读取。IFC 跨版本测试覆盖 STEP 编号互换、宿主保持、GlobalId 缺失与重复、旧包显式兼容。CLI ESM/DTS 构建通过，dataset 95 项及全 CLI 451 项通过。独立 tsc 检查仍有 area 和 engineering 共 24 项错误。尚未验证真实多版本项目、户型分组或近重复召回率。

### 2026-12-18 · 单字段反事实开发样本

针对两份历史 PAL 报告共同误放行的四道合成题，[counterfactual](../cli/src/bim-dataset/counterfactual.ts) 生成 7 对开发样本，含 5 个新增外窗输入。修复过期版次后仍有量测口径冲突、补充适用性后仍缺净高，两种情况继续阻断。固定原因码列表避免提示随参考答案变化。CLI 构建及全量 449 项测试通过，两次导出逐字节一致。未进行新模型推理、训练或独立评价。

### 2026-12-18 · 数据集本地审核与合成评测复算

新增 [audit、validate-split 与 analyze-failures](../cli/src/bim-dataset/README.md#本地审核与失败分析)。合成夹具覆盖参数分母、零值、同题异答、跨组同输入、组归属冲突、文件篡改、乱序回复及提示摘要不符。当前仅核对规范化后完全一致的输入，近似户型及跨源同模识别仍待完成。未在真实授权项目上验收。

复用本地 Gemma4 12B 的两份历史全量报告，按同一 41 题冻结输入离线重计。普通 PAL 和结构化 PAL 的格式失败分别为 27 和 0。计入原始 JSON 明确表态但格式无效的回复后，二者均在同样的 4/31 道参考为 indeterminate 的题上回答 pass（JT-11 三题、GG-12 一题）。结构化 PAL 有 37/41 条计划与参考不一致。此结果仅用于合成回归，未新增推理或训练。

本机 CLI ESM/DTS 构建通过，dataset 92 项、全 CLI 448 项 Vitest 通过。额外运行 tsc --noEmit -p cli，area 和 engineering 仍有 24 个类型错误，bim-dataset 无报错。未运行 Windows/Revit 集成测试。

### 2026-12-16 · Revit 增强导出 v7：热工解析参数与房间负荷/送风密度

[dataset_context](../spec/dataset_context.schema.yaml) 升至 v7。Revit 插件新增六类量纲与四类沿用 `number` 的无量纲字段；清单新增 `typedInstanceSince7`/`typedTypeSince7`，仅 v7+ 要求，v1–v6 旧包继续按旧字段集校验且候选保持冻结（真实 v6 HVAC 复读仍为 27644 条、无 thermal 字段）。

- **新增量纲与 whitelist。** `thermalResistance`（m2K/W）、`heatTransferCoefficient`（W/m2K）、`thermalMass`（J/m2K，对应 `SpecTypeId.HeatCapacityPerArea` 而非质量比热）、`coolingLoadDensity`/`heatingLoadDensity`（W/m2）、`airflowDensity`（m3/s/m2）。墙/幕墙/结构墙/板/结构板/屋顶/天花类型的解析热阻、传热系数、按面积热容与吸收比；门/窗类型的解析热阻、传热系数、太阳得热系数与可见光透射比；房间计算冷/热负荷密度、计算送风密度与吊顶静压箱照明系数（`Factor` 并入无量纲 `number`）。共享参数同样按实际 spec 分类；文本、URL 等策略不变。[DatasetContextExporter.cs](../revit-addin/DatasetContextExporter.cs) · [revit-profile.json](../cli/src/bim-dataset/revit-profile.json)
- **单位与缺失。** Revit 解析热阻/传热系数/按面积热容/吸收比/无量纲系数的内部数值已是规范量纲值；负荷密度保持 raw；`airflowDensity` 由 Revit 升每秒每平方米除以 1000 得 m³/(s·m²)，等价于内部 `raw × 0.3048`。未设置保留 `unset`/null，不补零；不再使用的 `SpecTypeId.ThermalMass` 误判已在集成测试中纠正为 `HeatCapacityPerArea`。这些是 Revit 解析/计算观测，不证明围护合规、负荷计算完成或设备选型。
- **CLI 与轨迹。** v7 仍复用 `attribute` 与 `read_quantity@1`，证据带新 `quantity`/`unit`/规范 `value`。确定性校验热工及负荷密度 `value == raw`（因子 1），`airflowDensity` 校验 `raw × 0.3048`；`airflowDensity` 非零值可生成内部单位误当规范值的 `unit-confusion` 偏好负例，其余因子 1 字段沿用加一扰动，零值/空值仅保留 PAL 对或不生成候选。v7 新字段或种类出现在 v6 及更早包中会被拒绝。

真机实测（Revit 2026，Snowdon Architectural 示例，表：level/space/wall/window/door/roof/ceiling/slab，1668 个原生对象）：原始清单 v7；CLI 生成 28742 条候选，参数状态 `present 22003, unset 4455`，含链接题各 6。新增候选计数：`thermalResistance` 1317、`heatTransferCoefficient` 1317、`thermalMass` 1299；无量纲 `number` 新字段合计 1438（墙/板等吸收比 1348、静压箱照明系数 54、窗太阳得热系数 18、可见光透射比 18），另有旧有的房间人数等 `number`。真实非零样例：墙解析热阻 7.3435254249 m²K/W、传热系数 0.1361743770 W/(m²·K)、按面积热容 482573.555425 J/(m²·K)、吸收比 0.7、静压箱照明系数 0.2；窗太阳得热系数 0.76、可见光透射比 0.81。示例中三项计算房间负荷/送风密度均为 54 条 `unset`（正确保留为空，不出候选）；热阻与传热系数各 present 1317/unset 279，按面积热容 present 1299/unset 49，窗两系数各 present 18/unset 230。真实 v7 审核目录打包 28742 条通过脱敏审计（`dev-unapproved`），`unit-confusion` 偏好计数 19477。

验证执行：Revit 插件与测试构建通过（0 警告、0 错误）；新增显式集成测试 `DatasetContext_V7_ReadsThermalAndLoadDensities` 通过，`DatasetContext_ReadsTypedBuiltInsAndSharedValues`（新增共享热工/负荷/因子类型）与 `DatasetContext_ExpandsDerivedRowsAndReportsCoverage` 在 v7 下通过。CLI ESM/DTS 构建通过；新增 [revit-context-v7.test.ts](../cli/src/bim-dataset/revit-context-v7.test.ts) 10 项覆盖规范值、无量纲、亲和字段门禁、错误因子/单位/种类/缺失及偏好对；全 CLI 443 项中 441 项通过，2 项失败仍为未改动的 `initProject` 单位换算测试。授权实模人工复核、其他未白名单量纲及权重训练仍待开展。

### 2026-12-16 · 跨版本变更对消费 v3–v6 带类型数值、布尔与白名单文本

[change-pairs.ts](../cli/src/bim-dataset/change-pairs.ts) 的 `diff-revisions` 原仅比较 Revit 长度 `metres`，现同步消费导出增强产生的字段，且不改变原始契约版本（Revit 仍为 v6）：

- **数值。** 长度继续比较规范 `metres`；v3–v6 带类型数值比较规范 `value`，含面积、体积、角度、数、整数以及 v5 的流量、速度、压力、比摩阻、粗糙度、功率、功率密度。键为 `owner:BuiltInParameter`，共享参数为 `shared:` 加原键 SHA-256 前 8 位，不输出 GUID。数值差超过 1e-9 才记为变化；显式 0 是有效值，与缺失/删除区分。
- **布尔。** 布尔 `true/false` 单独比较并可成为 `change-field` 答案，避免把 `false` 当作缺省；字段删除仍留在 `modified` 事件的 `changedFields`，但不生成“新值是什么”题。
- **文本。** 仅角色为 `attribute` 的内置白名单字段经与候选相同的 `normalizeTextCandidate` 后参与比较；共享文本、角色 `raw`（如房间部门）、空值及含路径/邮箱等被过滤值不进入差异输出。因此仅空白差异规范化后相同不会报告；原始文本仍只留私有源包。
- **不泄露。** 输出不含原始 UniqueId、参数显示名、共享 GUID 原文或原始文本；布尔/字符串/数值答案类型扩展仅影响 `change-field` 审核候选，未引入自由代码执行或新的 PAL 工具。

在真实 v6 HVAC 导出副本上人工将一条风管 `RBS_DUCT_FLOW_PARAM` 的规范值由约 0.0471947432 m³/s 改为 0.0943894864 m³/s，并另存为合成修订目录；`bim-dataset diff-revisions` 输出 1 个 `modified` 事件、3 条候选（变更类型、新值、按类型计数），新值题正确给出规范流量，输出扫描无项目名、UUID、路径或原文。该人工副本仅用于命令联调，不代表实际设计变更或 Revit 重导出。

验证执行：CLI ESM/DTS 构建通过；新增 [change-pairs-typed.test.ts](../cli/src/bim-dataset/change-pairs-typed.test.ts) 两项测试覆盖长度+面积+无量纲/整数变化、显式 0 到缺失、true→false、类型删除、共享数值哈希键、白名单文本规范化与原始/不安全文本抑制；既有 IFC 变更对测试通过。全 CLI 433 项中 431 项通过，2 项失败仍为未改动的 `initProject` 单位换算测试。本轮未改动 Revit 插件源码；上一阶段 v6 构建与显式集成测试记录保持有效。

### 2026-12-16 · Revit 增强导出 v6：宿主链接实例进入局部关系图与可验证链接题

将 [dataset_context](../spec/dataset_context.schema.yaml) 升为 v6。原始链接描述自 v3 已采集，v6 固定其评审投影契约；Revit 插件版本常量升为 6，v1–v5 旧包继续读取并保持各自冻结候选不变。链接描述仍只覆盖宿主 `RevitLinkInstance`，不读取或导出链接文档内部构件。

- **图节点与关系。** CLI [project.ts](../cli/src/bim-dataset/project.ts) 仅为 v6 起的宿主链接实例分配对象数据之后的局部 `E#` 代号，类别为“链接模型”，以 `typeUniqueId` 的局部代号形成原生 `instanceOf` 边，并参与类别计数。标题、原始 UniqueId、类型名、文件路径及旋转基向量均不进入评审候选。评审清单增加去标识 `linkNodes`（对象、类型代号、受控状态、是否加载、是否有变换、是否非恒等、平移长度）；原 `linkedInstances` 汇总保留。链接节点不含 `belongsToLevel`/`hostedBy`，不参与两跳、分层筛选或几何题，也不假设宿主与链接内部对象的关系。
- **受控链接题。** `link-status` 仅接受 Revit `LinkedFileStatus` 枚举名（Invalid、Loaded、Unloaded、Imported、NotFound、CanBeUpgraded、InClosedWorkset、LocallyUnloaded），提取失败等非枚举值保留节点但不伪造题。`link-offset` 对存在总变换的实例读取米制平移向量，答案为其三维欧氏长度并保留六位小数，零平移显式输出 0；该数值不是到任何构件的距离、净距、碰撞或拟合结论。重复链接标识、与对象标识冲突、自指类型目标或畸形变换均拒绝生成。
- **工具、轨迹与奖励。** `bim-project-tools@1` 增至 17 个纯函数工具，新增 `read_link_status@1`（读取 `/status` 枚举）与 `vector_length_m@1`（校验三元有限向量并计算长度，六位小数）。`link-offset` 计入数值准确率；`link-status` 按字符串精确匹配。文本偏好对为错误链接状态（`wrong-link-status`）及向量长度多计一米（`wrong-vector-length`）；PAL 对分别使用错误证据指针、降级未注册工具版本，均经奖励复核。

真机实测（Revit 2026，v6 插件重新导出随附 Snowdon 示例子集）：

| v6 子集 | 原生对象 | 评审候选 | 宿主链接 | 链接题 | 关键事实 |
|---|---:|---:|---:|---|---|
| HVAC（level/duct/mep_node/terminal） | 2570 | 27644 | 6，均已加载 | `link-status` 6，`link-offset` 6 | 1 个非恒等变换，平移长度规范值为 1.24448 m；其余 5 个为零平移 |
| Plumbing（level/pipe） | 3062 | 36758 | 5，均已加载 | `link-status` 5，`link-offset` 5 | 均为恒等变换，平移长度显式 0 |

HVAC 的 v6 原始清单含 6 个链接；评审 `graph.jsonl` 中这些链接作为独立节点，类型目标为局部代号；字节扫描未发现 `Snowdon`、`Towers`、原始链接 UUID、标题或路径。真实 v6 HVAC 审核目录打包 27644 条通过脱敏审计，输出为 `dev-unapproved`；6 条 `link-status` 与 6 条 `link-offset` 均进入 RLVR/PAL 参考计划，并各自带受控文本偏好对。对旧真实 v5 Architectural 目录复跑，当前 CLI 仍输出原 23246 条候选且不新增链接节点，验证版本门禁保持历史快照。

验证执行：Revit 插件与测试构建通过；显式集成测试 `DatasetContext_ReadsEngineeringQuantities`（v6 HVAC/Plumbing 实际导出）、`DatasetContext_ReadsTypedBuiltInsAndSharedValues`、`DatasetContext_ExpandsDerivedRowsAndReportsCoverage`、`DatasetContext_ExportsHostWindows` 通过。CLI ESM/DTS 构建通过；`bim-dataset` 12 个测试文件 75 项通过，新增 [revit-context-v6.test.ts](../cli/src/bim-dataset/revit-context-v6.test.ts) 覆盖链接节点/类型边/状态/长度、旧 v5 不投影、重复与冲突拒绝、`read_link_status@1`/`vector_length_m@1` 计划及两类偏好对。全 CLI 431 项中 429 项通过，2 项失败仍为未改动的 `initProject` 单位换算测试。授权实模标注、链接文档内部取数与权重训练仍未开展。

### 2026-12-16 · Revit 增强导出 v5：多专业工程物理量及共享数值类型扩展

将 [dataset_context](../spec/dataset_context.schema.yaml) 升为 v5；v1–v4 继续读取，仍为 `trainingPermission: pending` 的私有原始观测。

- **新增七类可换算物理量。** [DatasetContextExporter.cs](../revit-addin/DatasetContextExporter.cs) 按参数实际 `SpecTypeId` 白名单校验，并用 `UnitUtils.ConvertFromInternalUnits` 产生规范值，同时保留 `raw`：`flow` m³/s（HVAC AirFlow、管道 Flow，内部立方英尺/秒）、`velocity` m/s（HVAC/管道流速，内部英尺/秒）、`pressure` Pa（HVAC 压力）、`friction` Pa/m（HVAC 比摩阻）、`roughness` m（HVAC/管道粗糙度）、`power` W（HeatGain 与电气功率）、`powerDensity` W/m²（电气/HVAC 功率密度）。压力、比摩阻、功率等内部标度由 Revit API 实测并与 CLI 因子互校；不再把不同量纲都塞入无量纲数或面积体积。
- **Revit 字段白名单。** [revit-profile.json](../cli/src/bim-dataset/revit-profile.json) 扩展风管流量/附加流量、风速、动压、压降、比摩阻、类型粗糙度；管道流量、流速、粗糙度；机电节点压降；末端实例流量和类型最大/最小流量；房间照明/电力设计与实际负荷、对应功率密度、人员总/显热/潜热得热。共享参数按同一组实际数据类型与 spec 分类。零值以 `present` 的 0 保留，未设置/缺失不补零；功率密度等未经换算的值不伪造精度。
- **CLI 契约、校验与轨迹。** `buildProjectCandidates` 接收 v5，按确定性因子验证 `raw/value`（流量 ×0.028316846592，速度/粗糙度 ×0.3048，压力 ÷0.3048，比摩阻与功率 ÷0.09290304，功率密度 ×1）。新物理量仍以 `attribute` 候选、规范 `unit` 与 `quantity` 输出，经 `read_quantity@1` 复算；非零值生成单位混淆文本偏好对，零值只留 PAL 对。v3/v4 不要求 v5 字段且拒绝携带 v5 新种类的旧版本包；真实 v4 导出已复读回归。现有文本、派生、链接、覆盖契约保持不变。

真机实测（Revit 2026，随附 Snowdon 示例子集，仅协议联调）：

| 子集 | 原生对象 | 评审候选 | 参数状态 | v5 新物理量候选（按数量） |
|---|---:|---:|---|---|
| Architectural（level/wall/door/window/space/slab/ceiling） | 1648 | 23246 | present 16580, unset 3198 | power 378, powerDensity 216；文本候选仍 1236 |
| HVAC（level/duct/equipment/terminal/mep_node） | 2607 | 27850 | present 18827, unset 4641, absent 5184 | flow 2615, pressure 3041, friction 1053, velocity 1053, roughness 1053 |
| Plumbing（level/pipe） | 3062 | 36742 | present 24419, unset 3062 | flow 3051, velocity 3051, roughness 3051 |

Architectural 较 v4 新增 594 条功率/功率密度候选，装修文本等候选未回退；房间功率密度非零样例含设计照明 10.7639104167 W/m²，人员得热样例总/显/潜热约 131.882/73.268/58.614 W。HVAC 非零审核样例包括风量约 0.0471947 m³/s、风速 1.4553 m/s、压降约 0.0175106 Pa、比摩阻约 0.172348 Pa/m、粗糙度 9.144×10⁻⁵ m；Plumbing 管道含流量约 9.4635×10⁻⁴ m³/s、流速约 6.7247 m/s、粗糙度约 2.54×10⁻⁶ m。Revit API 集成测试对 HVAC 与 Plumbing 每个 present 项按独立因子复算 `raw/value`，并要求每个白名单物理量至少出现一个非零观测。所有值只是模型原始/设计/计算参数，不证明实测性能、系统平衡或规范达标。

端到端验证：真实 v5 Architectural 与 HVAC 评审目录分别经 `bim-dataset package --allow-pending` 打包 23246 与 27850 条，脱敏审计通过，输出 `dev-unapproved`；文本及工程项目标识扫描干净。CLI ESM/DTS 构建通过；`bim-dataset` 11 个测试文件 68 项通过，新增 [revit-context-v5.test.ts](../cli/src/bim-dataset/revit-context-v5.test.ts) 覆盖七类换算、显式零、错误因子/单位/种类、缺字段、旧版夹带新种类拒绝、`read_quantity@1` 参考计划与单位混淆偏好；全 CLI 424 项中 422 项通过，2 项失败仍为未改动的 `initProject` 单位换算测试。Revit 插件及测试构建通过；显式集成测试 `DatasetContext_V5_ReadsEngineeringQuantities`（HVAC/Plumbing 实际数值）、`DatasetContext_ReadsTypedBuiltInsAndSharedValues`（含新增共享物理量类型）、`DatasetContext_ExpandsDerivedRowsAndReportsCoverage`、`DatasetContext_ExportsDisciplines` 与 `DatasetContext_ExportsHostWindows` 均通过。授权实模标注、链接内容导出与权重训练仍未开展。

### 2026-12-16 · Revit 增强导出 v4：白名单文本属性与共享文本原始观测

在 v3 基础上把 [dataset_context](../spec/dataset_context.schema.yaml) 升为 v4；v1/v2/v3 仍可读取。仍为私有源包、`trainingPermission: pending`，以下示例仅作协议联调。

- **原生文本白名单与角色。** [共用清单](../cli/src/bim-dataset/revit-profile.json) 新增 `textInstance`/`textType`。`attribute` 角色包括门/窗类型操作与构造类型（试点样本多为未设）、门实例面层与框材、门类型耐火等级原文、墙类型的 `Fire Rating` 原文，以及房间用途与四项装修做法；房间部门标记为 `raw`，仅留在私有源包。房间名称、编号、注释、标记等标识性字段及未列入清单的文本不读取。文本记录带 `kind: "text"`、`unit: "text"`、`raw: null`、原始 `value`；未设置为 null，显式空字符串与缺失分开保留。文本是模型原始录入，不构成工程复核结论。
- **共享文本按 GUID 采集。** 共享参数分类新增纯文本与多行文本；URL 类不采集。所有共享文本只作原始观测，永不进入评审候选；GUID 在评审清单仍映射为 `S#`。
- **CLI 文本候选与安全过滤。** v4 仅将白名单 `attribute` 内置文本转为 `text-attribute`：跳过空值/纯空白、控制字符、超过 64 个码点、含 `/`、`\`、`@`、URL 协议、UUID、连续 7 位以上数字及常见模型/文档扩展名样式；保留值仅去除首尾空白并合并水平空格。原文与角色 `raw`、被过滤值及共享文本只留源包。词法过滤是保守卫生措施，不构成匿名化证明，也不能验证耐火等级、装修做法或用途的正确性；模型文档中的文本始终只作数据。
- **可验证轨迹与奖励。** 新候选类别 `text-attribute`，答案按精确文本匹配，不计入数值准确率，也不将值为 `unknown` 等的合法文本误算作弃答。`bim-project-tools@1` 增至 15 个纯函数工具，新增 `read_text@1` 读取规范化 `/value`；文本参考答案计划、PAL 轨迹与打包均按字符串执行。文本无安全单词替换负例时只生成 PAL 错证据指针偏好对，文本 QRA 正例仍进入 SFT/RLVR。

实跑（Revit 2026，Snowdon Architectural 子集：level/wall/door/window/space/slab/ceiling，1648 行原生对象，0 对象失败）：v4 参数状态 `present: 15986, unset: 3198`。原始文本观测中，内置 `DOOR_FIRE_RATING` 类型值 present 812、unset 399；`ROOM_DEPARTMENT` present 41（仅 raw）；房间四项装修做法各 present 52、unset 2；`ROOM_OCCUPANCY` present 53、unset 1；门实例 `CASEWORK_FINISH` 与 `DOOR_FRAME_MATERIAL` 各 present 124、unset 18；门/窗类型 `DOOR_OPERATION_TYPE` 与 `GENERIC_CONSTRUCTION_TYPE` present 0、unset 248。共享文本为每对象一个未设参数（1648 条 unset，无 present 值）。CLI 生成审核候选 22652 条，其中 `text-attribute` 1236 条：耐火等级原文 796（其余含显式空值或被过滤）、门面层/框材各 124、房间用途 39、四项装修做法 41/46/27/39（按 base/ceiling/floor/wall）。输出的规范化答案只含模型录入文本，未出现共享 GUID、原始显示名、对象 UUID、项目名或路径。HVAC 子集 2607 行生成 19035 条候选，无文本候选（该子集类别无白名单文本值）；Structural 子集 1149 行生成 8651 条候选、无文本候选。实际 `bim-dataset package --allow-pending` 对 Architectural v4 审核目录打包 22652 条通过脱敏审计，1236 条文本题均带 PAL 轨迹和错指针偏好对，输出为 `dev-unapproved`。

验证执行：Revit 插件及测试项目构建通过（0 警告、0 错误）；显式集成测试 `DatasetContext_V4_ReadsTypedBuiltInsAndSharedValues`（数值及共享文本原始值，含显式内部空格）、`DatasetContext_V4_ExpandsDerivedRowsAndReportsCoverage`（派生行与真实内置文本观测）通过；原有 `DatasetContext_ExportsDisciplines` 与 `DatasetContext_ExportsHostWindows` 在本轮 v4 重新运行通过。CLI ESM 与类型声明构建通过；`bim-dataset` 10 个测试文件 57 项通过，新增 v4 测试覆盖白名单角色、规范化、空值/疑似标识文本过滤、共享文本不进候选、错误单位/非空 raw 文本/缺失带值/超范围字段/类型绑定拒绝，以及 `read_text@1`、`text-attribute` SFT/PAL 轨迹与偏好。全 CLI 413 项中 411 项通过，2 项失败均为未改动的 `initProject` 单位换算相关测试。本轮未重新运行 Revit 非显式全量套件；v3 阶段实测为 93/94 通过，唯一失败为 `SlabTests.RoundTrip_Slab_ExportThenCsv`。仍未开展授权实模人工标注、链接内容导出或权重训练。

### 2026-12-16 · Revit 增强导出 v3：带类型数值、派生对象、覆盖统计与链接描述

在 Revit 2026 宿主插件中把 [dataset_context](../spec/dataset_context.schema.yaml) 从 v2 升为 v3，配置仍由 [共用清单](../cli/src/bim-dataset/revit-profile.json) 提供，CLI 继续读取 v1/v2。源包保持 `trainingPermission: pending`；本节数据仅为示例模型上的协议联调，不是授权训练样本或工程判定。

- **更多类别与派生来源。** 清单由 27 张原生表扩展到 32 张，新增 `stair`、`stair_run`、`stair_landing`、`opening`、`connector`。原生行显式标记 `origin: "element"`，关系补充楼梯部件的所属楼梯和洞口的宿主。多层重复楼梯按放置楼层展开的行、楼板内环派生的洞口以及连接件端口写为 `origin: "derived"`，保留 `derivation` 与 `derivedFrom` 原生来源，不复制参数；派生楼梯本体、梯段和平台的复合键在 `_PlacementMap.csv`，派生洞口和连接件键在 `_IdMap.csv`。派生行是来源可追的附加节点，不冒充新的 Revit 实例。
- **带类型参数。** 内置白名单除原有长度外新增面积、体积、角度、无量纲数、整数和布尔（如房间毛面积/体积、主机实体面积/体积、梁截面转角、楼梯实际踢面数、墙体房间边界标记）。共享参数按实际存储类型与数据类型识别，采集长度、面积、体积、角度、数及整数/布尔并保留 GUID 对应；文本与其他类型不采集。每条带 `kind`、`unit`、`status`、内部 `raw` 与规范 `value`（m²、m³、rad、1、count、bool）；缺失状态保留空值。原生参数定义仍是模型观测，不将房间毛面积、名义尺寸或主机体积当作已复核的工程口径。
- **覆盖与链接。** `coverage` 记录每张已尝试表的检查候选数、导出器输出行、过滤数和提取失败数，以及原生/派生/失败行汇总。导出器此前静默跳过的提取失败现在显式计数。`linkedInstances` 记录宿主文档中链接实例的类型、加载状态及总变换（平移为米），不导出链接文档内容。CLI 评审清单只保留覆盖计数与链接数量汇总，不输出原始链接名称或标识。
- **CLI 契约与轨迹。** `buildProjectCandidates` 校验 v3 的来源、类型、换算、共享参数种类一致性、派生来源及覆盖恒等式；数值参数生成带 `quantity`、`unit`、规范 `value` 的 `attribute` 候选，布尔不生成候选。PAL 纯函数工具集新增 `read_quantity@1`（v3 时为 14 个工具，v4 再增 `read_text@1`）只读规范值，不做二次换算；长度仍走原工具。受控偏好对为非零面积/体积/角度/数生成单位混淆负例，零值等无不同负例时只保留 PAL 对。评审清单版本仍为 4，`contextVersion` 为 3。

本机 Revit 2026（.NET 8）Snowdon 示例实测，六份独立宿主文档均导出 v3、对象提取失败 0：

| 示例宿主 | 原生行 | 派生行 | 对象行合计 | 有值参数 | 未设/缺失参数 | 评审候选 | 链接实例 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Architectural | 2570 | 60 | 2630 | 17044 | 1839 | 26690 | 6 |
| Structural | 1225 | 28 | 1253 | 5024 | 2245 | 9538 | 6 |
| HVAC | 2622 | 657 | 3279 | 10012 | 6138 | 19729 | 6（1 个非恒等变换） |
| Plumbing | 6216 | 283 | 6499 | 22508 | 8996 | 45087 | 5 |
| Electrical | 1676 | 0 | 1676 | 4895 | 3629 | 9815 | 5 |
| Facades | 195 | 0 | 195 | 1306 | 180 | 2361 | 0 |

表中参数列为 `present` 与其他状态的合计；Architectural 的 `present/unset/absent` 为 17044/660/1179。六份示例的链接实例均已加载；Architectural、Structural、Plumbing 和 Electrical 的链接为恒等变换，HVAC 有 1 个非恒等变换，Facades 无链接实例。Architectural 派生 48 个楼板内环洞口、12 个楼梯放置副本；HVAC 派生 657 个、Plumbing 派生 283 个连接件端口。覆盖统计暴露了标准 CSV 中看不到的提取失败：Architectural 连接件检查 286 个端口全部提取失败、Electrical 线管检查 530 段全部失败、连接件检查 2205 个端口全部失败；Architectural 显式洞口检查 18 个、原生输出 9 行、8 个因无宿主过滤、1 个提取失败。上述失败仅为 Revit API 提取状态，不推断模型缺失真实构件。

验证执行：Revit 插件及测试项目构建通过（0 警告、0 错误）；新增显式集成测试 `DatasetContext_V3_ReadsTypedBuiltInsAndSharedNumbers`（面积/体积/角度/数共享参数实测）与 `DatasetContext_V3_ExpandsDerivedRowsAndReportsCoverage`（楼梯/洞口派生、覆盖与链接）通过，原有 `DatasetContext_ExportsHostWindows` 与 `DatasetContext_ExportsDisciplines` 通过。Revit 非显式全量 94 项中 93 项通过；`SlabTests.RoundTrip_Slab_ExportThenCsv` 单独复跑仍因顶层板被 `SlabFunction` 分类为 `roof` 而失败，本次未改动该分类逻辑或该测试，列为既有无关失败。CLI ESM 与类型声明构建通过；`bim-dataset` 9 个测试文件 49 项通过，其中新增 v3 测试覆盖换算错误、缺/多参数、非法派生、类型绑定、共享种类冲突、覆盖不一致、未绑定放置键的拒绝，以及 `read_quantity@1`、派生 `read_edge@1` 参考计划与偏好对。全 CLI 405 项测试中 403 项通过，2 项失败在未改动的 `initProject` 单位换算测试（`src/commands/init.test.ts`）。六份真实 v3 导出均由 CLI 成功生成去标识评审目录，UUID、原始名称和共享 GUID 未进入评审 JSON；`bim-dataset package --allow-pending` 对真实 Facades（2361 条）和 HVAC（19729 条，含派生关系与无量纲数值题）评审目录完成打包并通过脱敏审计，输出标记为 `dev-unapproved`。尚未开展授权实模人工标注、文本共享参数采集、链接内容导出或权重训练。

### 2026-12-16 · 完成面轮廓与跨层投影

复用四份 Snowdon v2 导出 ZIP，未更改或重跑 Revit。CLI 输出清单 v4 生成 39236 条审核候选。仅建筑包包含房间，54 个房间中 53 个取得完成面轮廓和同基准项目标高，1 个缺少轮廓引用。包围盒筛选后记录 186 对正面积交集和 64 对零面积交集。新增 53 道轮廓面积、215 道交集面积（含 29 道零值）、186 道所属标高比较题。

CLI 构建通过，数据集、面积及叠合 Vitest 共 108 项通过。用 [独立复算脚本](../scripts/check-dataset-geometry.mjs) 核对全部 454 道新增题，面积最大绝对误差约 5×10⁻⁷ m²，符合六位小数舍入。全 CLI 独立类型检查仍报 24 个本次改动文件外的错误。几何为未复核模型观测的派生值，不证明相邻楼层、同阶段或产权面积口径。候选仍需授权、脱敏、去重及人工审核。

### 2026-12-16 · 分阶段空间关联及组合查询

复用前次四份 Snowdon v2 ZIP，未改插件或重跑 Revit。CLI 输出清单 v3、[空间图与任务](../cli/src/bim-dataset/README.md#空间关系和组合查询输出清单-v3)。建筑 17690、结构 6483、暖通 12691、幕墙 1918，共 38782 条审核候选。新增房间端点 320、未绑定状态 408、边界墙计数 53、邻居计数 43、两门查询 10、楼层与类别组合计数 185。基于输出关系和题内数据独立脚本复算 1019 条新增答案一致，未人工复核源模型。

建筑包 74 扇双侧绑定门中 31 扇两侧同房间，43 扇建立邻接。解析到 510 条房间与墙引用，210 个边界目标引用未解析，1 个房间无已解析墙引用。幕墙包跨两个阶段，232 个端点均未绑定。CLI 构建、数据集 Vitest 16 项通过。全 CLI 独立类型检查仍报 24 个改动范围外错误。样本未去重，未获训练授权。

### 2026-12-16 · BIM 数据集 v2 多专业增量

沿用 v1 读取，新增 [27 张原生表清单](../cli/src/bim-dataset/revit-profile.json)、共享长度参数、局部关系图和宿主楼层两跳候选。选定表按宿主文档分别导出，未合并专业模型。下表为 Revit 2026 Snowdon 示例 ZIP 经 CLI 处理的记录数。

| 模型 | 对象 | 有值参数 | 非空关系 | 两跳 | 全部候选 |
|---|---:|---:|---:|---:|---:|
| Architectural | 1648 | 6626 | 3472 | 241 | 17020 |
| Structural | 1149 | 2102 | 2234 | 0 | 6476 |
| HVAC | 2607 | 3668 | 5167 | 0 | 12587 |
| Facades | 159 | 615 | 375 | 68 | 1680 |
| 合计 | 5563 | 13011 | 11248 | 309 | 37763 |

Revit 插件和测试构建通过，两项 DatasetContext 集成测试通过。实测出现 15 类，所选增强行无对象提取失败。暖通复测已识别 1061 条原先未识别的专用尺寸。未观察到共享长度参数，GUID 处理仅有合成 CLI 测试。两跳题只给子对象的宿主引用，防止直接抄子对象楼层。候选未去重，不能据此主张训练效果或源模型完整覆盖。后续核对源对象覆盖率、链接实例、共享参数实测、授权及脱敏。

### 2026-12-16 · BIM 后训练数据第一阶段（部分实现）

- [四阶段规划](BIM_DATASET_ROADMAP.md) · [增强导出契约](../spec/dataset_context.schema.yaml) · [CLI 用法](../cli/src/bim-dataset/README.md)。Revit 常规导出可选宿主门窗白名单参数和三种关系。CLI 从目录或 ZIP 校验并生成局部代号的审核候选。授权保持 pending。
- Revit 2026 插件及测试项目使用本机缓存依赖构建通过。显式测试 `DatasetContext_ExportsHostWindows` 通过。设置 `BIMDOWN_SAMPLE_CONTEXT_ZIP` 为不存在的临时 ZIP 文件可将随附 Snowdon Towers Sample Facades 测试导出交给 CLI。实跑 68 个窗对象，0 个对象提取失败，204 条有效参数、136 条未设置，生成 615 条候选（属性、换算、关系各 204 条，局部计数 3 条）。仅为接口联调，不代表独立训练样本量或授权。
- CLI workspace build 通过，Vitest `src/bim-dataset` 9 项通过。额外全 CLI `tsc --noEmit` 有 24 个错误，均在本次修改范围外。
- 门使用合成夹具验证，尚未在 Revit 中单独验收。链接实例、共享参数、源文档覆盖率、正式项目授权、脱敏复核、去重及独立切分待做。未训练模型。

### 2026-12-14 · Revit 补充导出

已实现同源目录合并、楼层内编号预留、CSV 字段与 GeoJSON 要素基线比较、人工证据按旧版归档、并发变更检查和原目录备份。[使用方法与旧包限制](../revit-addin/README.md#补充导出到已有项目文件夹)。Revit 2026 插件和测试项目编译通过，宿主内 `EngineeringExportTests/Supplement_*` 3 项通过，覆盖临时 RVT 新增房间与 Web 房间同号、连续补导、跨层同号、不同项目、入户门、旧证据与并发保存。另以两份实际旧 ZIP 的解压副本模拟目录合并，测试配置的 SHA-256 未变。未直接更新用户工作目录，未执行实际生产模型的交互式 Revit 到 Web 重算验收。

记录日期：2026-11-18。以下描述本地研究增量，不替代上游功能文档。后续修改应同步更新已执行检查及环境限制。

| 能力 | 代码状态 | 已知验证与限制 |
|---|---|---|
| 面积、计入系数、分摊树 | 已有原型 | CLI构建及Engineering和面积模块17项Vitest测试通过 |
| BIMDown项目面积适配 | 支持目录及压缩包 | Vitest验证目录与压缩包结果一致并拒绝重复选取；目录CLI算例复算为100 m² |
| Revit 工程证据与房间轮廓 | 已接入工程观测、版本和空间轮廓导出 | Revit 2026 合成测试及 Snowdon 建筑、结构样例通过，项目实测和逐条复核仍待完成 |
| 网页模型问答 | 已有只读取数、兼容模型接入和云端设置 | 合成案例验证对象与分户证据，浏览器验证保存、刷新和恢复默认，模拟服务验证连接测试及转发 |
| 自然语言到规则/PAL计划 | 网页可编译候选规则并生成受限工具配方 | 现有网页链路支持查库、生成候选、验证启用和跨条款复用；工具生成用模拟模型验证，尚无真实模型生成准确率基准 |
| 可计算性诊断及导出反馈 | Web 支持已注册核查工具的证据诊断和 BIMDown 导出建议 | 导出建议覆盖既有层高、净面积、净高以及工具库证据，尚无通用派生依赖图 |
| 核查表对应规则集 | 有独立标量规则包和网页核查原型 | 原工作簿 97 条可导入。JT-01 可使用已确认的建筑层高，JT-02 可使用已确认的完成面净高和使用面积证据，其余条款保留为待处理项。尚无正式规则包 |
| 统一证据链与研究基准 | 待建设 | 面积JSON和单元测试可作为起点 |

## 按核心贡献映射

C1（语义表示）尚未实现通用规则schema、概念字典或PAL转换。C2（可计算性诊断）尚未实现语义契约与依赖诊断；局部输入检查仅为基础。C3（可验证执行）有面积确定性计算和局部JSON记录，但尚无通用计划器、验证框架与证据图。BIMDown适配、Revit特征和现有算法归入支撑层，不代表PAL闭环已完成。架构重划本身不改变代码验证状态。

## 主要技术缺口

多边形自交/重叠检查、测算边界确认、分户与服务范围、作用域ID、精度与尾差、压缩包资源限制、真实Revit集成验证。旧BIMDown通常缺少完成面、有效通行宽度、有效开启面积及工程用途等数据，不得静默替代或推断。

## MVP首批增量

已新增`cli/src/engineering/`：手工审核标量规则的运行时校验、精确concept匹配、数据确认/来源检查、单位维度检查、阈值执行及局部证据；新增`engineering-check`批量入口和`research/benchmarks/scalar-*`合成基准。C1是手工类型化规则而非自然语言转换；C2尚无派生依赖图；C3仅标量执行与记录，尚非通用执行框架。适用条件目前由调用方确认，不自动求值。

首轮Node原生检查覆盖合成基准、单位一致性、审核门禁、维度检查和非法阈值拒绝。后续完整验证见下文。

### 独立标量规则包

2026-11-24，只读检查住宅核查工作簿。主表 97 个唯一编号，覆盖 10 个专业，表内分类为几何 39 条、属性 34 条、关系 24 条。判定表达式、阈值和适用条件需联合解读。例如 FH-10 对临界值的表述在不同列中不一致，GS-03 引用了表内不存在的 JT-19。表中提出的属性缺失管理要求应作为独立的模型完整性检查；测量证据缺失时，对应工程结论仍为无法判断。此次未核定规范或项目适用性。

新增 `engineering-rule-set`，按规则版本和作用域对象绑定人工确认过的适用性与标量证据。以同一组合成层高证据在构建后的 CLI 分别运行 3 m 和 3.1 m 下限，3000 mm 的楼层分别为通过和不通过。只有净高证据的楼层为无法判断，已确认排除的屋面标高点为不适用。CLI 构建与 Engineering、面积模块 31 项 Vitest 测试通过。真实项目取数、适用性表达式、Excel 候选规则导入、PAL 与网页入口均待实现。

## MVP面积分摊接入

新增 `executeAreaAllocation` 和 `engineering-check` 的 `area-allocation` 用例，沿用现有面积算法和接口。接入范围为审核后的显式分摊输入。执行记录包含模型版本、规则来源、输入摘要、完整分摊明细和各建筑守恒残差。BIMDown目录和压缩包仍由原有 `area-project` 适配器处理。

Node原生检查复算了合成案例的洞口扣减和多级分摊，两户总面积分别为78 m²和52 m²，守恒残差为0。审核门禁、缺失分项、单位错误、循环、重复ID、跨建筑分摊、数值溢出和原标量基准均已检查。

2026-11-18联网重试成功。使用Git for Windows的 `rm` 和 `cp` 执行 `npm run build --workspace=cli`，ESM、类型声明及schema复制均完成。该轮Engineering和面积模块通过17项测试，包含目录与压缩包回归。构建后的CLI通过面积分摊和标量基准检查，退出码分别为0和1，另通过 `area-project` 目录示例。

## MVP跨层空间投影叠合

`engineering-check` 接入 `space-overlap`，复用审核规则校验与JSTS几何运算。输入为同一模型版本、同一共享XY坐标系中两个已确认的楼层轮廓。报告带对象作用域、测量来源、输入轮廓、完整面状交集、交叠面积和阈值。合成算例复算为6.5 m²；5 m²为合成阈值。

CLI构建及Engineering和面积模块21项Vitest测试通过，覆盖孔洞、多片交集、接触零面积、单位换算、临界值、短ID复用、审核门禁和无效几何。构建后的混合批次CLI检查验证三个工具的状态、退出码和报告几何。BIMDown自动取数、规则适用性推断、三维碰撞和PAL仍待实现。

## BimEditor 网页模型核查

2026-11-24，在打开 BIMDown 模型后增加模型核查侧栏。浏览器导入 Excel 条款和审核后的 JSON 规则包，复用标量规则执行器。首版处理用户确认的建筑标高差及模型记载的房间 `net_area`，按作用域定位不通过的楼层或房间。报告包含条款位置、证据来源、状态、阈值和模型证据指纹，可下载 JSON。

Chrome 使用原工作簿与合成 BIMDown 模型，验证导入 97 条、执行 JT-01 并得到一个通过、一个不通过、一个不适用的楼层结果，另有 96 条待处理。验证了跨层定位、同名短 ID 的房间定位、关闭侧栏后恢复报告、导出及重复条款拒绝。网页生产构建、网页规则导入 2 项测试和 CLI Engineering 与面积 31 项测试通过。测量证据及条款适用范围仍由使用者复核，PAL 编译和其他条款的计算工具待接入。

2026-11-24，层高核查按最近且唯一的更高标高预填。用户可复核配对、改选标高、录入建筑层高和出处或排除楼层。Chrome 使用原 Excel 和合成模型验证了 2.85 m 不通过并定位、3.000 m 边界通过、最高标高保留待确认、改选后重新计算，以及补充依据后的 3.25 m 手工值执行。网页规则导入与层高 5 项测试及网页生产构建通过。

2026-11-24，导入 JT-02 的三个参数并执行通用净高局部例外规则。报告保存完成面最低净高、使用面积、限定高度以下的面积、占比及来源，失败后可定位房间。核对 GB 55038-2025 第 4.1.2 条第 2 款的限值及第 3 款的坡屋顶适用范围。Chrome 用原 Excel 和合成模型验证了两个边界同时满足时通过、两种独立不通过原因、证据缺失、坡屋顶另查、跨层同 ID 房间定位和导出。CLI 与网页构建通过，Engineering 18 项、网页导入与层高 6 项测试通过。当前需录入已复核证据，完成面到上方障碍的净高分布尚不能自动计算。

2026-11-24，Excel 改为通过现有语言模型网关编译候选规则。浏览器读取条款单元格并保留行号，服务端校验候选的工具与参数，数值从原文引用解析。候选经用户确认后交给本地执行器，审核后的 JSON 规则可重跑。Chrome 与本机模拟模型验证了原有 97 条工作簿分批编译、JT-01 与 JT-02 执行、新写法的建筑层高条款出报告、伪造数值和缺工具条款保留诊断，以及规则包重跑。网页构建、网关和导入等 12 项网页测试、18 项 Engineering 测试通过。真实模型转换准确率、通用表达式和更广的工程证据需要继续验证或扩展。

2026-11-24，加入两个反馈链路。数据侧按规则与对象的无法判断结果输出 BIMDown 文件、字段、口径与适用范围建议。工具侧将已启用配方加入 PAL 的编译上下文；缺工具时可生成受限的读取或高程差配方，持久化后由用户确认并通过固定用例才能启用。Chrome 以模拟模型验证候选入库、审批、缺证据诊断、后来条款复用同一版本、合成 120 mm 通过与 90 mm 不通过、定位和证据版本不符拦截。重新创建网关验证了工具库持久化。另用真实导出只读验证了 21 条楼板记录均无法判断并返回所需字段。网页与 CLI 构建通过，工程与面积 36 项、网关与网页导入等 13 项测试通过。Revit 尚未接入工程证据导出。工具生成仅组合已注册的原语和测量口径。

## 网页跨入口 PAL 与开发任务交接

2026-11-24，面积侧栏接入 PAL 测算和轮廓计划，保留配置审核与范围确认。文本条款与 Excel 共用核查编译和报告流程，面积和底部问答可将需求原文交给核查。问答以类型化计划读取模型或执行已启用量测工具，候选和核查共用持久化工具库。缺数据按文件、字段及工程口径生成导出建议，缺少可表达的工具保留诊断。

增加功能建议表单、版本化 JSON 和 Codex CLI 交接脚本。网页只生成开发任务，开发者可将任务交给 agent，或明确指定包含所需代码基线的干净工作目录启动。CLI 与网页生产构建通过，CLI 工程与面积 36 项、网页定向 21 项测试通过。Chrome 使用模拟 PAL 和合成 BIMDown 验证 80 m² 套内与 20 m² 分摊、自然语言条款核查及定位、问答工具生成与审批、缺数据导出建议和补数后读取 120 mm，文本核查复用同一工具，以及下载开发任务。脚本使用模拟 Codex 验证了任务预览、参数与正文交接和有未提交改动时的拒绝。真实 PAL 服务的转换准确率和真实 coding agent 执行未在本次验证。

2026-11-25，使用Codex、原住宅强条工作簿和现有`dgsh` BIMDown导出离线核查。校验工作簿哈希与97条原文。生成房间最低完成面净高、现浇实心楼板有效结构层厚和门有效通行净宽三项配方。前两项经现有固定用例验证后用于本轮执行，门净宽保留候选，JT-12还需用途分档和量测证据。JT-01、JT-02、JT-03及JG-03的100 mm基本限值分别产生19、31、31、21条无法判断记录，报告保留证据或适用性缺口及补导建议。其余93条保留待处理。JT-01标高差预检得到17组3.10 m和1组4.50 m，建筑标高口径与适用楼层仍待确认。报告及工具库保存在本地`.data/model-check-2026-11-25/`。工具库另写入网页默认路径，当时运行的服务仍返回内存中的空库。本轮没有使用Revit或验证Chrome现有标签页的模型状态。

### BIMDown 数据契约与六条离线回放

2026-11-25，扩展可选工程证据字段和楼层口径，接入 JT-02 的净高面积分析证据、JT-12 的四类门净宽规则与 JT-08 的二维跨层叠合。对同一合成模型回放基础、补证据、口径冲突和过期四种数据，并核对目录与压缩包读取结果一致。补证据后得到 12 个通过、6 个不通过、10 个不适用、2 个无法判断，基础和过期样例各有 30 个无法判断。覆盖量测边界、异层同短 ID、名义板厚口径、重叠洞口和接触零面积。见[离线回放](benchmarks/pal-offline.md)。

以原工作簿的已复核提取行重新验证 6 条计划，复跑既有 `dgsh` 并保留 512 条对象级无法判断与 91 条待编译。新增进入执行器的 JT-08 和 JT-12 分别有 31 条房间、379 条门的证据或适用性缺口。原 93 条待处理原因已按缺数据、缺工具、缺规则表达和缺外部依据初筛，标签可重叠，仍需逐条审核。回放报告和样例包在本地 `.data/pal-offline-benchmark/`。网页和 CLI 生产构建、网页 28 项及 CLI 36 项定向测试均通过。真实 BIMDown 重导出、量测复核和浏览器交互待验证。

2026-11-25，核对反馈「全部无法判断」。本地运行服务返回三个已启用工具，既有 `dgsh` 无工程证据文件和工程版本标识。模型核查新增明确住宅层高下限的本地解析，结果将待处理条款与对象级无法判断分开计数。以原表和 `dgsh` 回放验证，JT-01 导入后可直接审核，未确认时19个楼层记录待定，模拟确认 F1 至 F17 的建筑标高配对后17组3.10 m达到表内限值，屋顶与机房顶仍待确认。网页构建和30项定向测试通过，确认5174提供新版核查面板。此回放未读取用户浏览器的模型会话，也未确认项目工程适用性。

### 问答驱动的编辑器操作

问答入口新增类型化视图切换和房间识别操作。常用明确定向命令可离线解析，其他表述可由现有 PAL 网关提出候选，校验器核对命令中的视图或楼层范围。视图复用编辑器的 2D/3D 切换。房间识别复用面积侧栏的预览和批量创建，用户确认并选定区域后执行，整批可撤销。网页生产构建及覆盖网关、模型证据查询、跨层视图和批量建房的 20 项定向测试通过。浏览器验证入口超时，新增问答操作尚未完成浏览器端点验。

2026-11-25，问答入口使用统一命令表，覆盖视图与楼层、平面显示、编辑历史、房间识别、面积流程、模型核查和功能建议。可在输入框查询命令示例。面积测算和核查复用各自的审核状态，生成轮廓和批量建房沿用各自的确认步骤。普通问题及未通过命令校验的候选转入模型证据查询。网页生产构建和 56 项定向测试通过，确认 5174 服务返回新版问答模块。浏览器验证入口超时，界面端到端交互待验证。命令目录见[模型问答使用说明](../web/area/README.md#模型问答)。

「显示 F1 的 2D 视图」现在作为一条命令识别。指定楼层唯一匹配后，编辑器切换到该楼层的二维视图。网页生产构建和 21 项定向测试通过，覆盖指定楼层识别、错误目标拒绝和普通问题回退。已确认本地服务提供新版命令模块。浏览器验证入口超时，界面操作待验证。

模型问答在配置 LLM 后由模型先识别操作、查询或澄清意图。本地命令匹配用于无模型的情况。受控执行器检查已登记动作和参数，楼层操作核对输入中的指代与当前项目，房间和面积写入沿用已有确认流程。网页生产构建和 58 项定向测试通过，模拟模型接口覆盖口语操作、普通问答、范围澄清及无效动作和楼层参数。已确认本地服务提供新版问答模块，真实云端会话的意图识别尚未验证。

模型问答可把当前二维或三维模型视图放大或缩小一档。二维复用平面缩放变换，三维复用轨道相机的远近控制。收到画布确认后才反馈缩放成功。网页构建和 58 项定向测试通过，三维相机的缩放方向和距离边界另经本地测试。浏览器连接超时，界面操作待验证。

## BimEditor 网页面积测算与分摊

本地 BimEditor 增加面积侧栏。支持 v2 项目目录或 Revit 导出包、平面图选房间、审核配置、分户结果、分摊明细、面积平衡、模型分项定位和 JSON 下载。浏览器与 CLI 共用项目证据绑定和面积算法。启动与验证样例见 [使用说明](../web/area/README.md)。

2026-11-19，CLI 与本地 BimEditor 生产构建通过。Engineering 和面积模块 22 项 Vitest 测试通过，其中样例的浏览器文本绑定报告与 CLI 文件绑定报告完全一致。Edge 无界面测试验证了内置样例房间渲染、导入项目配置、审核计算和从报告定位房间，结果为套内 80 m²、分摊 20 m²、合计 100 m²。网页端真实 Revit 导出包与人工审核流程尚未验证。

### 按入户门归户

本地编辑器根据 Revit 门—房间证据预览同楼层的户内连通房间，用户确认后将候选房间一起加入指定户号。作用域依赖新版 `_IdMap.csv` 的 UUID 到目录映射。未确认的边界或缺失轮廓仍需单独审核。2026-11-21 网页生产构建通过，Engineering 和面积模块 26 项测试通过，浏览器用合成模型验证了客厅及卧室归入同一户、排除公共走廊并复算 104 m²。Revit 2026 插件在独立输出目录构建通过，尚未在 Revit 中验证重新导出。

2026-11-21，本地网页增加楼层加载状态及读取失败提示，目录清单与文件时间扫描分离。共享编辑器源码变更触发开发页面整页刷新。Chrome 验证内置样例在源码变更后回到首页，并重新打开实际 Revit 导出目录，确认 F1、F2 可切换且均能显示平面和图层。楼层加载、自动创建房间和空间边界的 13 项 Vitest 测试通过。

2026-11-21，按门归户增加当前平面模式。使用当前楼层的墙体、门宿主及门位置推断相邻闭合区域，并将网页房间种子点映射到区域。归户草稿记录几何推断来源，户内侧、归属和测算轮廓仍需审核。网页生产构建通过，网页端三组共 9 项回归测试和 CLI 面积 16 项测试通过。实际导出目录的 F1 只读验证为同一户号生成了 8 个网页自动创建房间的内存草稿。

2026-11-21，归户区域新增户号及房间数列表，点击户号可选中并定位该户在对应楼层的房间。浏览器在内置样例中验证从平面归户到选择 101 户的流程，客厅、卧室同时高亮，公共走廊保持未选中。生产构建及 8 项定向测试通过，覆盖定位边界和楼层切换时的短 ID 复用。

2026-11-22，归户按钮显示缺少的操作条件，已归户列表保留空状态，确认后定位到列表。编辑器同步楼层图层到项目时，已读取的归户预览保留。浏览器使用内置样例验证了未选门、未选择户内侧、户号为空及确认后显示 101 户两间房的流程。生产构建和 8 项定向测试通过。

2026-11-22，归户楼层的剩余房间默认列为待设置的共用区域，逐房间保存分摊规则。网页保留既有面积配置格式，结果及下载报告标明待设置的共用房间。浏览器通过两户合成配置验证公共走廊自动列出，保存后分摊 18.4615 m² 和 5.5385 m²，合计 24 m²。网页构建及 8 项定向测试通过。

2026-11-22，增加按房间名称或 ID 搜索多选、导入平面选中对象以及批量归户。已有归属的房间需确认改归，独立的共用房间分摊规则随改归移除。浏览器样例验证同批归入 102 和确认将一间改归 101 后两户房间数更新。网页构建、11 项网页定向测试及 6 项 CLI 归户测试通过。

2026-11-22，共用房间改为多选列表，可批量设置待分摊房间或修改已设置房间的分摊方式和依据。每间房独立保存。浏览器样例验证两间房从待设置到批量保存，并再次批量切换分摊方式。生产构建和 11 项定向测试通过，含混合批次保留既有字段和失败时整批不提交。

2026-11-23，网页增加按楼层批量删除房间及删除户。删除房间清理作用域内的面积分项与已生成轮廓，删除户解除归属并移除分摊接收引用。浏览器样例验证按钮可用性，18 项定向测试覆盖同名短 ID、共有池保留、接收户清理及模型删除、撤销和重做保存。生产构建通过。

2026-11-23，网页打开项目时自动恢复根目录的 `project-config.json`。归户、分摊和删除操作保存至当前数据源，压缩包通过下载更新后的 ZIP 或保存到文件夹持久化。浏览器重开内置样例导出的 ZIP，恢复了 102 户、公共走廊等份分摊和分摊依据。网页生产构建、21 项网页定向测试与 21 项 CLI 面积及项目结构测试通过。测试覆盖模拟目录重开、项目隔离、保存重试和外部修改保护。当前 Windows 环境的 CLI 构建脚本未能执行 `rm` 和 `cp`，CLI 全量类型检查在现有工程测试中报告类型错误。

### 自动创建房间

本地编辑器复用墙线闭合识别和房间面积算法，预览本层或全模型的候选，按楼层名和项目内连续编号创建原生房间种子点。整批通过原生撤销和保存路径处理。2026-11-21 网页生产构建通过，房间自动创建和墙线算法共 10 项测试通过，覆盖跨层编号、已有房间、未闭合区域、嵌套区域、单位换算、保存和撤销。另用本地导出模型做了只读预览和内存重复检测。网页界面尚未执行点击验收。

2026-11-23，面积侧栏可以按当前或全部楼层沿墙中心线补齐房间测算轮廓，按楼层写入 `space.geojson` 并保留已有轮廓。缺少闭合边界、重复房间和嵌套轮廓时提供诊断。浏览器以缺轮廓的合成 ZIP 验证了提示、生成三间轮廓和运行分摊，汇总 100 m²。本地导出模型只读验证了首层 31 个配置房间均可生成轮廓。网页生产构建、16 项网页定向测试和 35 项 CLI 面积及轮廓测试通过。

2026-11-23，网页在运行测算前检查必填的规则来源，留空或仅填写空白时显示中文提示并定位到输入框。浏览器样例验证补填来源并审核后完成分摊。网页生产构建通过。

2026-11-23，二维选择楼层后进入 3D 时仅显示选中层。楼层右键菜单可直接隔离一层和恢复全部楼层。网页生产构建及 23 项视图、楼层图层、相机和剖切定向测试通过。浏览器用内置多层样例核验了顶部 3D、右键隔离和恢复整栋。

### 网页模型问答

2026-11-23，网页底部新增模型问答。浏览器按当前楼层、指定楼层或选中对象提取带来源的模型证据，复用面积测算结果。服务器将问题和匹配证据交给已配置的兼容语言模型，未配置时显示本地查询证据。网页生产构建及 14 项定向测试通过。合成样例在浏览器核对了房间面积、归户和净高的证据缺口，并验证问答引用本次套内 80 m²、分摊 20 m² 的结果。兼容接口经本地模拟服务完成 HTTP 验证。真实模型服务和自然语言到工程规则的编译仍待验证。

2026-11-23，模型问答增加 DeepSeek、OpenAI 和阿里云百炼（北京按量付费）的云端设置。支持测试连接、保存会话设置和恢复服务端默认模型，API 密钥保存在本地服务内存。网页生产构建及 17 项定向测试通过。浏览器用合成样例和模拟密钥验证了保存生效、刷新保留和恢复默认。模拟上游验证了测试请求只含固定消息、会话隔离和错误处理。未使用真实云端密钥测试。

## Revit 工程观测与房间轮廓导出

2026-11-25，Revit 导出加入 `engineering_evidence.json`。每包的工程版本与元数据匹配，观测按目录、表、短 ID 和 Revit UniqueId 绑定。自动导出楼层标高和配对候选、房间用途线索、结构板复合层和名义门宽。房间完成面轮廓在同层 `space.geojson` 保留洞口，曲边有折线近似标记，无效轮廓有逐房间诊断。有效净高、结构层厚度、通行净宽及规则适用性仍需带来源的复核。上海房产面积专项后续项继续按独立阶段推进。

Revit 2026 插件和测试项目构建通过。Revit 合成测试验证含洞口的轮廓和版本标识随 ZIP 导出，并验证自动观测保持待复核。Snowdon 建筑和结构样例验证了工程观测和 CSV 的对象绑定，以及建筑样例存在同层完成面轮廓。CLI 构建及面积和工程模块 37 项测试通过，包含异层同短 ID 回归。构建后的面积样例复算为套内 80 m²、分摊 20 m²、合计 100 m²。尚未在用户项目中复核完成面、实际结构层和有效通行净宽。 [导出操作与适用范围](../revit-addin/README.md#工程证据导出)

## 重导出模型的 PAL 证据预检

2026-11-25，网页接入 Revit 导出的观测记录。报告按条款和对象区分缺对象、适用性待确认、缺指定口径的量测、用途与测线、跨层关系及坐标基准冲突。候选标高差、名义尺寸与复核量测分别显示。JT-08 核对导出轮廓声明的坐标基准与复核配对。待核定对象可从核查结果定位，报告按阻断原因汇总。

使用同一网页执行器只读回放新 `dgsh` 目录和六条基准规则。工程版本匹配，419 个有对象的结果均无法判断，另有 JT-02、JT-03、JT-08 三条缺房间对象。独立的模拟确认试验验证 17 组 3.10 m 标高差通过 3.00 m 基准限值，两处屋面标高继续待确认。网页生产构建和 35 项定向测试通过。真实目录回放在本机执行，未调用云端模型、修改模型文件或确认项目工程适用性。本次未做浏览器点击验收。 [回放方法与逐条结果](benchmarks/pal-offline.md#revit-重导出目录的只读回放)

## P0 本机工作流与房间导出诊断

2026-11-25，底部工具栏支持删除选中对象，问答支持按当前楼层选择、编号或类别请求删除并确认，沿用撤销。模型核查支持导入版本化 Codex 候选包、核对原文与验证记录并刷新本机工具库。条款追踪和报告按原表行与作用域对象保留状态和证据。可保存、下载或重新读取基线，按补证据建议复跑受影响条款。

浏览器用可撤销的合成门对象、97 条合成工作簿和隔离工具库验证了删除与撤销、问答取消、候选导入和审核、条款计数及单条复跑对比。网页构建及 69 项定向测试通过，含真实 `dgsh` 旧导出的只读回放、基线重新读取及补证后的状态变化。原始 97 条工作簿尚待本轮复验。

优先推进 D-06。Revit 导出增加 `roomExport` 房间统计和诊断，PAL 预检读取匹配版本中的摘要。默认 DLL 正由运行进程占用，已在独立目录构建。两项 Revit 2026 集成测试通过，验证了含洞口的有效轮廓、未勾选房间和宿主无房间三个分支。新版尚需用 `dgsh` 源 Revit 模型重导，现有导出目录无法反推缺房间原因。 [房间导出说明](../revit-addin/README.md#工程证据导出)

## 上海 2022 版单幢房产面积

2026-11-25，按本地规范第 1.2.1、1.2.2、3.3.1、3.3.2 和 3.3.3（1）节实现适用新测算的整幢住宅复算。C1 增加与导出版本绑定的专项证据和复核轮廓契约。C2 校验任务范围、套界口径、几何、全幢受益对象及独立共有台账。C3 由 CLI 与 Web 共享确定性差额法、面积取位、尾差和报告，不依赖云端模型。 [项目证据契约](../spec/property_area.schema.yaml) [Web 操作说明](../web/area/README.md#上海-2022-版单幢房产面积) [规范发布通知](https://fgj.sh.gov.cn/fdcsc/20220620/625681b8a2994896b81de1da99f9b09f.html)

CLI 和网页生产构建通过，面积与工程模块共 42 项测试通过。同一合成模型走通 CLI 目录、CLI 压缩包以及网页 ZIP、证据复核与报告下载，三份报告内容一致。合成幢总面积 260 m²，扣除 20 m²，待分摊 40 m²，两户套建筑面积为 96 m² 和 144 m²。试运行新版 `dgsh` 导出，报告缺少专项任务、幢独立总量及已审核套界、共有台账、扣除项及全幢受益范围，没有生成分户面积。 [合成算例](../sample_data/shanghai-property-example/property_area.json)

后续仍需开发 Revit 专项取数、逐段水平边长取位、平面边界叠加、复杂阳台的几何判定、第 1.2.3 节限差及历史和多级分摊。真实项目的专项数据需经复核后才能用于当前入口。

### 从 dgsh 导出补充候选证据

2026-11-25，依据新版导出的板和洞口投影推进 D-13、T-11、S-08 和 S-12 的候选取证子集。CLI 和网页共享按楼层合并板和屋面投影、绑定同层宿主及计算有效扣洞的工具。报告保留构件来源、模型版本、同标高提示和待补房间清单。缺失的投影面积使用空值，跨层井道和标高层计入范围待审核。

实际导出识别出 19 个标高层、21 个有效楼板轮廓、52 个宿主已绑定的洞口。F1 板面合并投影为 328.35 m²，应用三处洞口后为 306.42 m²。19 个标高层均缺房间记录和有效房间轮廓，真实项目仍停在专项补证阶段。结果仅作为模型投影候选。

CLI 和网页构建通过，45 项面积及工程测试和 17 项空间边界测试通过。只读目录与 ZIP 的报告一致，并在浏览器用该模型验证切层、定位二层楼板和下载报告。 [操作与报告口径](../web/area/README.md#上海-2022-版单幢房产面积)

### 网页建房后验证房间取证

2026-11-25，实测网页保存后的导出包含 18 个标高层的 564 条房间定位记录。项目此前没有保存 `space.geojson`。共享取证工具结合墙和分隔线读取全部 564 个房间的墙中心线候选轮廓，保留种子点、来源和面积，区分已保存轮廓、只读推导轮廓和待核房间。房间面积口径保留在报告中，产权边界和权属资料仍需审核。

F1 的 31 间和 F2 的 33 间均推导出有效候选。真实模型目录、ZIP 和网页下载的报告一致。浏览器定位 F1-room1 并显示 1.70 m² 的墙中心线候选面积。在隔离 ZIP 中补齐 F2 的 33 个轮廓，旧预览随即清除，重新提取后读取了 33 个已保存的墙中心线轮廓。CLI 与网页生产构建、64 项 CLI 定向测试和 7 项网页房间测试通过。 [现有房间取证操作](../web/area/README.md#上海-2022-版单幢房产面积)

### 专项 PAL 计划与复算预检

2026-11-26，将上海 2022 版候选取证和整幢住宅差额法预检接入面积侧栏和模型问答。C1 类型化计划经现有网关验证，C2 预检与正式复算共用模型版本、适用范围、产权轮廓和台账校验。C3 延用用户复核后运行的差额法。模型服务只接收计划请求文本，本机读取专项证据。 [专项入口](../web/area/README.md#上海-2022-版单幢房产面积)

CLI 和网页生产构建通过。合成样例预检两户，正式复算得到 96 m² 和 144 m²。CLI 48 项及网页 64 项定向测试通过，覆盖两个入口、拒绝模型附加确认字段和 `dgsh` 只读回放。专项预检在 `dgsh` 报告缺少 `property_area.json`、独立幢总量与套内分项、共有台账及扣除项。已确认 5174 返回新版专项模块。浏览器连接超时，真实模型会话未验证。

### 基于入户门和交通空间的自动归户

门的实例属性可标记入户门，房间可指定楼梯间或电梯间。当前平面以本层已标记的入户门作为连通分界，根据能够到达交通空间的一侧生成公共侧和户内侧预览。方向有歧义时报告原因。确认后保存户内归属和带来源的共用草稿。自动规划楼层的其余房间保留为待归户，共用草稿等待分摊设置。

隔离的 Chrome 样例验证了属性设置、公共侧 1 间与户内侧 2 间的预览，以及确认后显示待分摊。只读加载 `dgsh` 的 F2，以两樘假设入户门和一个假设楼梯间在内存试跑，两樘门各得到 8 间户内候选，共用同一组 5 间公共侧候选。未为 dgsh 确认真实入户门或房间用途。 [操作说明](../web/area/README.md#自动规划户内与公共区域)

### 楼层多入户门批量分户

以同层所有已标记入户门为分界，每个普通门连通区域只计算一次。同一区域接到至少两樘入户门时作为公共侧候选，单樘门独有的另一侧作为户内候选。整层预览支持房间定位和户号编辑，确认时一次保存户内归属及公共侧待分摊记录。两侧重合、缺少共同区域、入口可绕通和已有归属冲突会阻止整批写入。

CLI、网页生产构建及 30 项 CLI 面积测试、16 项编辑器定向测试通过。隔离的 Chrome 样例验证了多门标记、公共侧预览、重复户号拦截及整批确认。读取 `dgsh` 的 F2 后，只在内存临时标记两樘门，使用默认房间用途得到两户各 8 间、共同公共侧 5 间、待归户 12 间。实际模型当天读取时未记录 F2 入户门标记，试跑未写入项目。 [操作说明](../web/area/README.md#本层批量分户)

### 按入户门位置跨层归户

面积面板和底部问答均可指定参照层、目标层。使用参照层已归户的入户门和项目同一平面坐标系匹配目标门，预览以目标层闭合区域和普通门连通关系重新计算。确认后保存目标门标记和带位置来源的分户结果。门表和归户配置同时校验版本，后续配置保存失败时尝试恢复已写的门表。

读取 `dgsh` 实际已保存的 F2 归户记录，3366、3378 号门分别匹配到 F3 的 3392、3404 号门，平面偏差均为 0 m。F3 得到两户各 8 间、公共侧 5 间、待归户 12 间。CLI 和网页生产构建、43 项定向测试通过。Chrome 使用隔离的 dgsh ZIP 和模拟 PAL 返回验证了自然语言切层、预览、归户和门标记保存。原 dgsh 目录用于只读复验。 [操作说明](../web/area/README.md#按参照楼层的位置归户)

### 问答发起本机开发任务

底部问答可将程序改进要求整理成可编辑的开发任务。明确确认后，限本机同源的开发服务复制当前源码到独立 Git 目录，复用 Codex CLI 启动方式。网页显示状态、执行与测试日志、按初始副本计算的差异。应用差异前复核原文件、校验补丁，再写入当前源码。任务结果随网页服务在内存保留。

网页生产构建和 22 项定向测试通过，验证当前源码快照、跨域拒绝、显式启动、并发限制和已有编辑冲突。使用当前仓库的隔离副本验证复制编辑器及依赖后可重新构建。Chrome 使用模拟网页模型和模拟 Codex 进程，配合真实开发接口，走通草稿、启动、日志、差异和确认应用。当前本机 5174 接口已加载，真实 Codex 模型开发任务尚待验证。 [操作说明](../web/area/README.md#将功能建议交给-coding-agent)

### 系统改进入口和分户预览着色

「系统改进」和「软件改进」前缀进入专用草稿编译入口，语言模型整理失败时保留可直接提交的原文草稿。通过本机网页接口实际启动 Codex，在隔离源码副本里开发分户预览着色。本机服务停止后，从已保存的 Codex 执行记录恢复实现和测试，再同步到 BimEditor。预览色层复用现有房间边界，侧栏色标与平面对应。

网页生产构建、19 项编辑器测试和 22 项开发服务及问答测试通过。Chrome 使用 dgsh ZIP 副本验证 F2 两户各 8 间与公共区 5 间显示三种颜色及对应色标，切换 F3 后清除原楼层着色。使用原问题及模拟模型拒绝响应验证草稿仍可编辑与提交。 [分户预览操作](../web/area/README.md#本层批量分户)

### 已归户列表楼层排序（2026-11-26）

网页 `UnitRoomList` 仅在渲染时按楼层标高升序排列户列表，同层及相同标高记录保持配置顺序。跨层户取最低有效标高；无有效楼层证据及空户稳定置后。未修改归户、保存和测算算法。需求中的排序方向尚未确认，升序是本次实现选择，不能视为已获业务确认。

验证在额外临时副本中执行，使用完整复制的本地依赖与合成样例，无联网安装。`node web/area/setup.mjs` 成功。实际测试及构建命令：

- 在副本 `.bimeditor-local/app`：`../node_modules/.bin/vitest run src/area/unit-list-order.test.ts src/area/UnitRoomList.test.tsx src/area/manual-room-assignment.test.ts src/area/area-deletion.test.ts src/area/project-area-storage.test.ts`，5 文件 17 项通过。包含合成归户后组件静态渲染的 F1、F2、F10 顺序，同层稳定、负标高、跨层户、缺失/非有限标高、配置和房间集合未改变。
- 在副本根目录：`npm test --workspace=cli -- src/area`，6 文件 30 项通过。
- 在副本根目录：`npm run build --workspace=cli`，ESM 及类型声明构建通过。
- 在副本根目录：`npm --prefix .bimeditor-local run build --workspace=app`，TypeScript 与 Vite 生产构建通过。保留原有 Vite 配置、CSS import 顺序、分包大小及混合静态/动态导入警告。

失败与修复记录：上述四条命令首次执行均失败，原因是准备副本时误排除了依赖包的 `dist` 目录；完整复制依赖后重跑，网页测试和两项构建通过。CLI 面积测试该轮 24 项通过、6 项因副本缺少 `shanghai-property-example` 合成样例而失败；补齐样例后 30 项全部通过。

未运行：浏览器中实际点击确认归户、交互定位及刷新恢复的端到端验收；Revit 编译及集成测试。排序方向的业务确认和与其一致的最终验收仍待完成。组件静态渲染测试不替代这些交互验收。

### 平面房间边界复核

上海 2022 专项候选取证新增按房间复核。二维平面按已有归户、共用和待归户范围叠加轮廓，可定位房间，查看候选面积、口径和来源。支持保留、GeoJSON 调整及待核。调整校验房间定位点、有效轮廓和正面积重叠。记录保存到 `property-boundary-review.json`，保留原轮廓、复核轮廓及人工依据，按模型候选和归户指纹恢复。正式单幢复算继续使用专项证据。

网页生产构建、11 项应用层及 17 项编辑器定向测试通过。Chrome 通过 dgsh 临时 ZIP 验证 F2 的 33 个候选轮廓、16 个已归户房间、5 个共用房间、房间定位、复核记录保存与重新提取恢复，以及切换到 F3 后的图层清除。专项幢外围、产权套界、阳台与洞口图层及原构件逐段追溯仍待开发。 [操作说明](../web/area/README.md#测算边界复核)

### 共有部位与受益户复核

房间边界复核增加套内专有、共有可分摊、计入但不分摊和独立使用空间四类用途。共有房间可选配置内本幢全部户或部分户，保留来源和幢内户清单。候选楼层台账汇总已复核面积并列出待核项。轮廓变化或幢内户清单变化后需重新确认。

网页生产构建通过，16 项网页定向测试和 30 项 CLI 面积测试通过。在 Chrome 通过 dgsh 的临时 ZIP 从 F2 选一个共用房间，验证预览全幢和部分户、保存范围和依据、改为计入但不分摊后重新读取。临时包的全幢预览使用当时已有的 8 户配置记录。 [操作说明](../web/area/README.md#共有部位与受益户复核)

### 整幢候选台账与独立幢总量对账

网页按用户确认的自然层范围汇总已复核的房间几何、用途与受益范围，核对独立幢总量减去套内及两类扣除项后的差额，按 0.01 m² 与共有候选台账比较。证据不足时保留待核，记录相关楼层或房间，可下载带复核依据及楼层快照的 JSON。部分户共有单列，正式专项量测仍通过 `property_area.json` 提交。

网页及 CLI 构建通过，37 项网页面积测试和 30 项 CLI 面积测试通过。两层合成算例验证单位换算、跨层短编号复用、分户与扣除、舍入、差额、缺证据和轮廓重叠。在 Chrome 使用 dgsh 临时 ZIP 验证 B1 仅选 F2 时显示待核，列出 33 条房间边界待核项，可定位 F2 房间和下载报告。该验证未录入独立幢总面积。 [操作说明](../web/area/README.md#整幢台账与对账)

## 模型核查基线与复跑追溯

2026-11-27，按 S-06 增加逐条的规则与工具、读取证据和人工确认指纹，避免把整批报告与单条复跑的读取范围差异当作该条证据变化。对象按楼层、表和编号匹配，记录状态和阻断原因变化。层高配对和净高录入修改后需重新审核。旧版复跑基线可继续导入，缺指纹的来源变化保留待核。

Chrome 使用原始 97 条工作簿和 dgsh 临时 ZIP，验证 97 行追踪、JT-01 的模型定位、基线下载和重新导入。测试确认下，JT-01 有 17 层达到表内限值、两处标高待确认。取消 F1 配对并重新审核后，复跑标为本地人工确认变化，F1 从通过变为无法判断。另 96 条保留待编译。此验证未调用云端模型或确认工程适用性。 [操作说明](../web/area/README.md#导出建议与-pal-工具库)

网页生产构建通过，网页面积与核查测试共 60 项、CLI 面积与工程测试共 50 项通过。合成测试覆盖补证据、规则和配方变更、旧基线及重复作用域记录。另以六条合成基准规则只读回放当前 dgsh，得到 2,111 个无法判断对象结果。

## GG-07 楼梯分档净空核查

2026-11-27，按 T-05 接入组件分档最小值规则。PAL 或 Codex 候选分别引用梯段和平台的原文下限，遗漏分支、原文冲突或超出支持范围的例外保留待澄清。执行按楼层、构件表和编号绑定适用性、同测点量测和障碍覆盖，随报告记录分支、临界值和来源。多层重复实例待独立导出。

Chrome 导入原始 97 条工作簿，通过本机 Codex 候选包审核第 31 行的 GG-07。dgsh 临时副本返回缺楼梯构件的无法判断结果及补导建议。合成 ZIP 中两条梯段在表内限值处通过，平台 1.90 m 未达表内下限，可从报告定位并选中。网页生产构建和 64 项面积与核查测试通过，覆盖未见条款写法、范围冲突、同短 ID、证据版本和测点冲突。 [操作说明](../web/area/README.md#gg-07-楼梯分部位净空)

## ZT-08 整项目住房配建聚合

2026-11-27，按 T-05 接入逐户计数和比例下限规则。候选参数逐项绑定到原文最低套数与比例，完整范围和同版本逐户分类按幢号与户号绑定。判定前核验清单行数与独立核定总户数、项目适用性、已确认配建依据和限值一致性。比例用整数运算向上取整，报告保存项目数量、差额、分类及来源。

Chrome 导入原始 97 条工作簿并审核本机 Codex 候选包中的 ZT-08。dgsh 临时副本缺项目编号及整项目住房清单，结果为无法判断，附证据文件与字段建议。合成 ZIP 均确认 1 套无障碍住房，50 户样例通过，51 户样例应配 2 套并显示缺 1 套。网页生产构建通过，网页定向测试 68 项、CLI 定向测试 50 项通过。项目实际适用依据和逐户分类仍待复核。 [操作说明](../web/area/README.md#zt-08-整项目无障碍住房配建)

## JT-11 外窗防护条件核查

2026-11-27，按 T-05 接入外窗防护条件规则。候选须保留严格低于的触发方向和设置防护的要求。绑定逐窗适用性、窗台净高、起算面和量测范围，低窗台再读取同一范围的防护复核。可分别诊断适用性、量测及防护缺口，并记录逐窗结果与来源。

Chrome 用原始 97 条工作簿和本机 Codex 候选审核第 21 行 JT-11。dgsh 临时副本读取 18 层 276 扇窗，均因逐窗适用性未确认而无法判断。合成模型验证了等于 0.90 m 时通过、低窗台有防护时通过、低窗台缺防护确认时无法判断，以及确认未设防护时不通过并可定位。网页生产构建、72 项网页测试及 50 项 CLI 测试通过。 [操作说明](../web/area/README.md#jt-11-外窗窗台与防护)

2026-12-02，对照导出清单 D-08，Revit 导出补充逐窗窗台与窗头参数、窗族类型、宿主和标高来源。Revit 2026 对 dgsh 的 RVT 副本重新导出，18 层的 276 条窗观测与 `window.csv` 逐条匹配，均取得窗台和窗头参数，其中两个窗台参数为 0 m。用新导出目录回放 JT-11，276 条诊断均显示原始窗台参数并保留为无法判断，缺项为逐窗适用性复核。窗台净高的量测基准和低窗台防护继续按条款逐窗复核。 [导出说明](../revit-addin/README.md#工程证据导出)

## JT-02 净高与面积的证据绑定

2026-11-29，网页核查要求已确认的最低完成面净高和面积分析引用同一使用面积边界，并按楼层、表、房间编号及工程版本绑定。最低净高缺少 `boundaryRef` 时提示补录，两个引用不一致时报告输入冲突。两类结果均为无法判断。报告记录边界、面积来源、原始量测单位和量测来源，复跑指纹记录新版执行器。旧证据可继续读取，适用的 JT-02 对象需补齐边界引用才能自动判定。网页人工复核录入和 JT-03 的单项净高量测沿用各自流程。 [操作说明](../web/area/README.md#jt-02-房间净高)

网页和 CLI 生产构建通过。网页核查与面积共 75 项测试通过，另 1 项需要实际 BIMDown 目录的可选回放跳过。CLI 工程与面积共 50 项测试通过。合成回放覆盖跨层同编号边界冲突、缺失及空白引用、补齐后的报告对比和人工录入。未执行浏览器交互或 Revit 项目验证。 [合成回放](benchmarks/pal-offline.md)

## 复跑逐条证据对比

2026-11-29，复跑按构件表、量测概念和规则适用性选取证据，整次报告继续保留模型读取指纹。合成六条规则同批复跑验证，只补 JT-02 的边界引用时只有 JT-02 记录证据变化。也验证了 JSON 排版、量测等独立记录重排、量测工具切换及旧版基线兼容。旧版指纹仍可导入，证据变化显示待核，判定、阻断原因、规则和人工确认变化可继续核对。

网页生产构建通过，网页核查与面积 76 项测试和 CLI 工程与面积 50 项测试通过。实际 BIMDown 目录回放和浏览器交互未运行。 [复跑操作](../web/area/README.md#导出建议与-pal-工具库)

## 本机 Gemma 核查编译

2026-11-30，Ollama 0.40.19 的 `gemma4:12b` 通过 BimEditor 编译两条合成规则时达到 60 秒超时。启用 Ollama 的 JSON 输出并关闭思考后，同样请求在 15.5 秒返回层高和净高局部例外候选。八条同批请求仍出现空列、等价单位和上下限误判，以及不同条款之间串用阈值。网页现优先解析表内明确的住宅建筑层高要求，并按配置将剩余条款逐条发给 Ollama。原文校验与人工审核继续作为放行条件。 [服务设置](../web/area/README.md#配置服务端默认模型)

最终使用合成工作表行走通导入、分流、真实接口和候选绑定。八条中五条层高由本地解析，一条净高由 Gemma 生成并通过原文校验。一条数值冲突和一条未能绑定原文参数的净高条款保留待处理。末次三条实际请求共耗时 23.7 秒。网页生产构建和 97 项定向 Vitest 测试通过，另跳过 1 项需要真实 BIMDown 目录的回放。未运行原始工作簿或浏览器交互验收。

## Codex 编译原始住宅核查工作簿

2026-11-30，Codex 逐条编译原始工作簿的 97 条记录。9 条候选通过现有结构、原文和工具校验，其中 3 条需启用对应量测工具。其余 88 条写入候选包的待处理诊断，包含 47 条缺工具、24 条缺外部证据、17 条待澄清。候选包导入接受显式待处理说明，保留原文核对和候选审核，对参数无效的候选仍拒绝整包。 [候选包操作](../web/area/README.md#导出建议与-pal-工具库)

六包与原表逐条比对，并通过本机 BimEditor 的导入接口。工具库登记 3 项待审核草案。合成回放在隔离的测试审核下执行 9 条，产生 33 条对象或条款结果。网页生产构建及 98 项网页测试通过，原始表的候选生成与合成回放另经 1 项集成检查。未在浏览器会话中绑定条款或执行真实项目。候选、待处理说明和编译报告保存在本地 `.data/codex-pal-2026-11-30/`。

## GG-02 和 ZT-09 完整清单与分组计数

2026-11-30，新增共用的清单去重、独立总数核对及分类计数，现有 ZT-08 逐户计数也复用这些操作。GG-02 按幢和住宅单元绑定电梯清单，核对已复核的轿厢、井道和开门净宽。ZT-09 按整项目绑定固定车位，核对充电设施或预留条件及配电和桥架。报告保留每组及每个成员的作用域、判定与来源，按证据配置分别比较复跑差异。 [证据和操作](../web/area/README.md#gg-02-担架电梯与-zt-09-固定车位)

原表第 10 行和第 26 行的两条 Codex 候选通过本机 BimEditor 导入接口。合成回放覆盖异幢同编号、重复成员、已确认零成员、总数不符、证据缺失与过期、充电条件两个分支及同批证据变化。网页与 CLI 生产构建通过，网页 101 项、CLI 工程与面积 50 项测试通过，网页另有 1 项实际目录回放跳过。未运行浏览器交互或真实 Revit 项目验证。项目仍需提供已复核的清单和条件证据。

## Revit 实体顶底面与实际重导出

2026-11-30，优先完成 D-13 的楼板与屋面实体面导出。新增观测记录 Revit 宿主内坐标下的顶面、底面、三维边界环及水平面标高。曲线使用 Revit 离散点，倾斜和非平面使用边界点高程范围。每侧保留可用、部分可用或无法提取的状态。CLI 候选取证按工程版本及楼层、表、ID 绑定，网页可按构件查看两面和诊断。

Revit 2026 用用户项目的独立 RVT 副本成功重导出 19 个标高层和 21 个楼板对象。20 个对象取得完整顶底面，机房顶的一件楼板边界无法连接，保留诊断。F1 的建筑面层顶面 0 m、底面 -0.05 m，两面各有 4 个环。源 RVT 中宿主房间、MEP 空间和链接实例均为零。新导出用于几何验证，既有网页创建的房间保存在其工作目录。实际样本未包含 `roof` 表记录。

真实模型重导出检查 1 项及合成 Revit 测试 3 项通过。CLI、网页生产构建及 51 项 CLI 面积与工程测试通过。同一真实导出在目录、ZIP 和网页得到一致的候选报告。浏览器核对了 F1 顶底高程、机房顶诊断和下载操作。实体边界供高程、上盖和构造复核使用，净高、结构层厚度和适用性仍须相应证据。 [网页操作](../web/area/README.md#上海-2022-版单幢房产面积)

## 网页统一房间墙中心线面积

2026-11-30，网页自动建房预览、房间标签、房间明细表、出图标注、普通面积分摊和房产面积候选取证采用墙中心线面积。旧项目的完成面轮廓继续保存供复核，普通测算可从房间定位点和墙线为本次执行推导中心线。缺有效围合时指定待补房间。正式上海专项复算仍从专项审核证据读取各分项采用口径。

浏览器使用合成 ZIP 验证 4 m × 5 m 的房间从自动建房预览、普通测算到上海专项候选均为 20 m²。网页生产构建通过，33 项编辑器和 52 项 CLI 面积及工程测试通过，覆盖旧完成面轮廓、毫米坐标、明细表和出图面积。 [网页操作](../web/area/README.md#自动创建房间)

## ZT-02 地下室与半地下室房间布置

2026-11-30，按 GB 55038-2025 第 4.1.3 条新增房间布置核查。原工作簿对半地下室一律禁设且未覆盖厨房，导入和 PAL 候选验证将该原表条目标为待澄清。可单独导入核对后的规则包。按楼层、表、房间编号和导出版本绑定适用性、用途及位置确认。半地下室逐项核对合理布置、通风、防潮、排水和安全防护，结果记录条件状态、依据及待补证据。 [操作与证据说明](../web/area/README.md#zt-02-住宅房间布置) [正式条文](https://ghzrzyw.beijing.gov.cn/biaozhunguanli/bzzl/202506/P020250609570099619169.pdf)

网页生产构建与 47 项核查测试通过，另 1 项既有可选回放跳过。浏览器验证原工作簿导入、修订规则包审核、合成模型的通过、不通过、无法判断及报告下载。当前 dgsh 导出返回缺房间清单。含网页房间的历史副本识别 564 间，均缺逐房间适用性确认，保留无法判断。

2026-11-30，新增网页版 ZT-02 逐房间复核入口。按楼层和房间编号录入条款适用性、用途、位置和半地下室五项条件的依据，保存至当前项目工程证据，复跑读取同一份记录。保存校验工程版本、重复对象和并发文件变化。房间或楼层记录变化后，网页保存的旧复核需重新确认。

网页生产构建通过，核查测试 49 项通过、1 项既有可选回放跳过。浏览器使用合成模型验证逐间保存、切换后读取、复跑的三种结果与 ZIP 中的证据。用户创建房间后的 dgsh 只读回放覆盖 18 层、564 个房间，均待确认房间的条款适用性。

## 面积测算与净高复核的房间证据

2026-11-30，面积侧栏按层预检房间墙中心线轮廓，显示已保存、可推导和待处理的房间数，提供面积来源与平面定位。入户归户预览复用普通面积测算的轮廓选择和推导逻辑。JT-02 的人工净高复核改为按层选房，可对照同一房间的墙中心线面积与模型记载净面积，使用面积和低净高面积继续由同一净高分析边界取证。

dgsh 只读回放覆盖 18 个有房间的楼层。564 间均可推导墙中心线轮廓，已存墙中心线轮廓和模型记载净面积均为 0 条。网页生产构建通过，89 项网页应用测试、12 项编辑器定向测试和 52 项 CLI 面积及工程测试通过。合成浏览器样例验证同一房间在两处显示 80 m² 墙中心线面积，JT-02 按独立录入的 12 m² 使用面积和 4 m² 低净高面积核查。 [操作说明](../web/area/README.md#生成测算轮廓)

## JT-02 项目净高复核记录

2026-11-30，网页可逐房间保存和恢复净高复核。记录写入工程证据，绑定项目工程版本、楼层和房间、条款版本与常规限值。适用时保存同一使用面积边界下的最低净高、使用面积、低净高面积与依据。不适用与坡屋顶分支保留适用性依据。房间记录、轮廓或楼层标高变化时要求重新复核，重复记录列为冲突。原有独立量测和面积证据仍可供核查。

网页生产构建及 93 项网页面积与核查测试通过。合成项目在浏览器中保存记录、切换房间后读取并复跑，核对结果和导出 ZIP 中的共同边界及量测。`dgsh` 只读回放覆盖 564 个房间，净高、使用面积分析和适用性仍待补齐。 [操作说明](../web/area/README.md#jt-02-房间净高)

## 面积、核查与问答的房间证据交接

2026-11-30，模型问答与面积侧栏共用房间墙中心线取数，保留已存其他口径轮廓和模型记载净面积。明确查询已保存的净高复核时，网页本机按楼层和房间读取工程证据，与模型核查共用版本和房间指纹校验。面积侧栏和问答结果均可将该房间交给净高复核，用户仍按现有流程审核并执行条款。

网页生产构建、95 项网页面积与核查测试、7 项编辑器轮廓测试和 52 项 CLI 面积与工程测试通过。合成样例验证同编号跨层隔离、中心线与完成面独立取数，以及房间变更后旧复核失效。浏览器验证两处交接、读取共同边界编号和复跑结果。`dgsh` 的面积与核查回放均为只读，覆盖现有 564 个房间。 [问答操作](../web/area/README.md#模型问答)

## JT-11 网页逐窗复核

2026-11-30，模型核查侧栏增加按楼层选窗、定位及复核保存。依据窗型选择完成地面或可踏面的起算口径，支持 m 和 mm，记录适用性、实际最低窗台净高、部位和来源。触发限值时可确认同部位防护或保留待核。适用性、量测和防护分别保存在 `engineering_evidence.json`，以工程版本、窗记录及楼层绑定。旧文件的既有记录仍可读取。已保存的网页复核在窗记录变更后需重新确认。

网页生产构建及 98 项网页面积与核查测试通过。浏览器用合成飘窗验证 850 mm 录入、切换后恢复，以及同部位无防护和有防护的复跑状态。`dgsh` 以合成 JT-11 规则只读回放 276 条窗记录，全部待确认外窗属性及条款适用性。 [操作说明](../web/area/README.md#jt-11-外窗窗台与防护)

## JT-12 网页逐门净宽复核

2026-12-01，按 P2/P4 的数据补充与复跑流程，模型核查侧栏新增按楼层选门、定位和保存复核。沿用现有四档门用途规则与已启用的净宽读取工具，记录适用性、实际有效通行净宽（m/mm）、用途、开启角、测线及各自来源。模型名义门宽不自动作为净宽。保存后重新审核运行，报告继续保留工具、原始量测和用途证据。

记录保存至项目工程证据，并绑定工程版本、作用域门对象、规则版本和规范化楼层记录/门 CSV 行的指纹。新版网页复核的量测与用途须使用同一测线；门或楼层记录变化后，适用性（含排除记录）、用途及量测不能继续用于判定。问答直接取数也检查新版净宽量测的对象指纹。旧版人工证据可继续读取。重复记录、文件变化及竞争保存均阻止写入；其他对象和证据节保留。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过。网页核查、问答取证和网关共 87 项 Vitest 测试通过，3 项需实际项目目录的既有回放跳过；CLI 工程与面积共 52 项测试通过。新增 6 项测试组覆盖四用途临界值、米/毫米、显式排除、缺证据、无效输入、跨层同编号、并发/过期记录、测线冲突、重复证据和保存前后复跑比较，以及同一量测工具在标量条款复用时的过期拦截。浏览器交互、实际 BIMDown 项目量测与 Revit 集成未运行，本次未改动 Revit。

## GG-07 网页楼梯分部位净空复核

2026-12-01，核查侧栏新增按楼层选择楼梯、梯段或平台并定位、保存复核的入口。沿用已审核的分部位限值，保存适用性、最低垂直净高（m/mm）、最低测点、量测来源与结构/管线障碍覆盖依据。净高与覆盖记录引用同一测点。结构或管线覆盖未全部确认时可保存，执行结果仍为无法判断。宿主容器可显式排除；缺少唯一宿主、多层重复实例等既有诊断继续生效。

新版网页复核绑定工程版本、作用域构件、规则版本，并对模型单位、楼层、构件及同层宿主的 CSV 记录和匹配 GeoJSON 要素计算指纹。上述数据变化后，旧量测、覆盖和适用性（包括排除记录）需重新复核。保存前检查工程证据与模型文件变化，拒绝重复构件及所选对象的冲突证据，保留其他对象和证据节。旧版人工证据继续兼容。执行器版本升级为 `component-minimum@2`，复跑证据指纹包含新增绑定。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过。网页核查、问答取证及网关共 96 项 Vitest 测试通过，3 项需要真实项目目录的既有回放跳过；CLI 工程与面积共 52 项通过。新增 9 项测试组覆盖分档临界值、单位、跨层/跨表同编号、部分覆盖、容器排除、无效输入、竞争保存、子构件/宿主/楼层/单位及几何变化、测点冲突、重复记录和其他对象证据保留。未运行浏览器交互、真实项目量测或 Revit 集成；本次未改动 Revit。最低净高和外部障碍覆盖仍依赖人工复核，不代表自动净空测量已实现。

## ZT-08 网页整项目住房复核

2026-12-01，核查侧栏增加整项目无障碍住房复核入口。可添加逐户记录或粘贴带表头的四列工作表文本，按幢号/户号录入无障碍分类及来源，并逐户或显式批量确认。导入不自动确认，修改住户标识、分类或来源会撤销该户确认；增删或修改住户标识以及总户数/范围依据后，需重新确认整项目清单覆盖。列表每页显示 20 户，上限沿用 20,000 户。

独立填写总户数及来源、整项目范围、配建依据版本、最低套数和比例，不使用当前记录数替代独立总数。保存要求清单覆盖完整、计数一致、作用域内无重复及配建依据与审核规则一致；等价比例可复用。分类待核可保存，现有执行器仍返回无法判断。记录写入同工程版本的 `dwellingInventory` 和项目适用性，保留其他证据；显式排除保留原清单。编辑期间项目资料或证据变化时拒绝覆盖，新规则版本需重新复核适用性和配建依据。此次未修改既有确定性计数算法或证据字段。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过。网页核查、问答取证和网关 105 项 Vitest 测试通过，3 项需要实际项目目录的既有回放跳过；CLI 工程与面积 52 项通过。新增 9 项测试组覆盖 51 户的比例向上取整、异幢同户号、等价比例、分类待核后补齐、独立总数不符、重复清单、依据未确认/冲突、候选粘贴及编辑撤销确认、显式排除、证据保留、项目标识/版本与竞争保存、损坏及缺失证据、旧清单纠错和保存前后复跑对比。未运行浏览器交互或真实项目清单验收，未改动 Revit。整项目范围及无障碍住房资格仍依赖人工复核。

## GG-02 / ZT-09 网页分组清单复核

2026-12-01，核查侧栏为担架电梯配置和固定车位充电条件增加共用清单复核入口。电梯按幢/住宅单元分组，包含已确认零电梯的单元；固定车位按整项目唯一分组。独立填写项目分组总数、各组成员总数及来源，显式填写 0 才表示确认无成员。逐成员录入作用域、编号、工程条件三态与复核来源，可按核查类型表头粘贴候选记录，逐条或显式批量确认，按页查看成员。

修改成员标识、条件及来源撤销该成员确认；修改组标识撤销组内成员确认；成员清单及独立总数变化需重新核对完整性。保存拒绝重复组、组内/跨组重复成员、独立总数不符、覆盖未确认及无来源的已确认成员。必要条件待核可保存，沿用既有电梯三条件与车位已建/预留及配电/桥架条件分支。每类清单独立保存，显式排除保留既有清单，其他类型与住房证据继续保留。

住房与分组复核抽取共用项目证据读写模块，沿用 `project_number`、工程版本、项目元数据和证据快照检查及浏览器证据文件锁，兼容原住房入口 API。本次未修改确定性计数算法或证据字段。网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过；网页核查、问答取证和网关 112 项 Vitest 测试通过，3 项需真实目录的既有回放跳过；CLI 工程与面积 52 项通过。新增 7 项测试组覆盖作用域、确认零成员、独立计数、重复成员、充电两个分支、部分证据、跨类型保留与复跑隔离、与住房入口的竞争保存、版本变化、候选导入和确认撤销。浏览器交互、真实项目完整清单及工程条件未验证，未改动 Revit。清单覆盖和尺寸/工程条件仍依赖人工复核。

## JT-08 网页跨层空间叠合复核

2026-12-01，核查侧栏新增房间适用性/用途和上下层配对两项复核入口。按楼层选择并定位房间，记录其作为上层对象的适用性，以及实际用途、空间轮廓公共坐标基准、来源和确认状态。排除上层对象的房间仍可作为已确认用途的下层清单成员；清除用途记录会使依赖它的上层对象保留缺口。配对部分选择标高有序的实际上下层，复核公共坐标基准及下层全部房间清单后保存。两部分分项编辑和保存，沿用相交面积、几何证据及对象定位，不自动校准两层坐标。

新版房间适用性（含排除记录）和用途绑定项目单位、楼层、房间 CSV 及 GeoJSON 快照；配对还绑定上下层、公共坐标基准和排序后的下层完整房间快照。下层新增房间、轮廓或楼层/单位变化使旧配对确认失效。执行器升级为 `space-overlap@2` 检查这些绑定，底层投影相交算法保持原版本。缺失、过期或冲突证据保留为无法判断；已确定的相交违反继续附带其余缺口。旧版人工关系证据兼容。保存前检查证据及模型文件变化，并保留其他模块证据。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过，证据 schema YAML 解析与差异空白检查通过。网页核查、问答取证及网关共 120 项 Vitest 测试通过，3 项需真实目录的既有回放跳过；CLI 工程与面积共 52 项通过。新增 8 项测试组覆盖从基础导出补齐关系证据后的复跑、跨层同编号、用途待核/清除、轮廓变更、下层新增房间、标高/单位变化、配对与来源缺失、竞争保存、证据保留、重复及过期记录，以及毫米坐标下的孔洞、边界接触和 1 m² 相交证据。未运行浏览器交互、实际模型关系与完整清单验收或 Revit 集成。对象用途、实际上下层关系、坐标对齐及下层覆盖范围仍由人工复核。

## JT-03 / JG-03 网页注册量测工具复核

2026-12-01，核查侧栏新增已启用标量量测工具的逐对象复核。支持完成面最低净高、现浇实心楼板结构层厚度直接读取和同测点结构层顶底高程差。按楼层选取并定位对象，明确条款适用性和依据，逐输入记录数值、m/mm 单位及量测来源。高程差须填写共同测点/基准，允许显式零或负高程，最终结果须为正。模型名义值不自动填为复核值，门净宽继续使用专用入口。净高记录可绑定 JT-02 使用面积边界，专用 JT-02 房间复核保持原优先级。

新量测及适用性记录绑定工程版本、对象表/CSV、匹配 GeoJSON、规范化楼层和项目单位。核查及问答取数共用绑定校验；JT-02 独立量测/面积组合路径也拒绝过期最低净高。复跑逐条指纹纳入新绑定所依赖的几何和单位。标量工具链执行标识为 `tool-scalar-threshold@2`，净高组合执行器为 `clear-height-with-local-exception@4`；底层工具原语与计算算法未变。缺号对象增加无法判断诊断，未静默遗漏；排除记录也检查变更。保存拒绝缺值、非法值、来源缺失、重复记录及竞争修改，保留其他概念与模块证据。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过，证据 schema YAML 解析及差异空白检查通过。网页核查、问答取证和网关共 127 项 Vitest 测试通过，3 项需实际目录的既有回放跳过；CLI 工程与面积 52 项通过。新增 7 项测试组覆盖直接量测临界值、同编号跨层、混合单位/同基准差值、零底高程、JT-02 边界和跨入口过期拦截、对象/几何/标高/单位变化及复跑证据对比、排除失效、缺号诊断、缺失/非法输入、竞争保存、重复证据、未启用/不匹配工具及其他证据保留。未运行浏览器交互、真实量测或 Revit 集成。最低净高和有效结构层口径仍需人工复核，不代表自动量测算法已实现。

## JT-01 建筑层高项目复核保存

2026-12-01，工程版本有效的项目使用逐条款版本、逐楼层的建筑层高复核入口。可保存已确认的上方建筑标高配对、带依据的手工层高米值或显式排除，记录在 `engineering_evidence.json` 的 `storeyHeightReviews`。自动配对仅预填候选，未保存记录不因整批审核而直接判定。无工程版本的旧项目保持原会话复核流程；原 `runModelCheck` 会话选择 API 继续兼容。

保存记录优先于会话候选，绑定工程版本、条款/版本/适用文本、所选楼层及项目单位。配对模式额外绑定上方楼层及两标高闭区间内的全部导出标高，新增中间标高需重新复核。手工值和排除记录仅绑定所选楼层与单位，不因无关标高变化失效。重复、损坏或过期记录不得回退到候选配对。保存检查证据和楼层/元数据竞争变更，保留其他模块记录。复跑指纹按条款纳入保存记录，层高执行标识为 `storey-height-review@2`，原标量数值比较和单位换算算法未变。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过，证据 schema YAML 解析和差异空白检查通过。网页核查、问答取证和网关共 135 项 Vitest 测试通过，3 项需实际目录的既有回放跳过；CLI 工程与面积 52 项通过。新增 8 项测试组覆盖候选待确认、保存后恢复、配对临界值、手工值与排除、条款/版本隔离、单位/标高/中间标高变化、无关标高变化隔离、米/毫米精确 3 m 边界、无效输入、竞争保存、重复/损坏记录及其他证据保留。未运行浏览器交互、真实项目建筑标高口径验收或 Revit 集成；建筑标高口径、对象适用性和配对关系仍由人工复核。

## C3 核查离线复算包

2026-12-01，核查运行新增固定文件读值捕获，记录实际读取的模型/证据文本、明确不存在的文件、经既有导入器校验的规则和固定工具、会话层高/净高输入及完整报告指纹。结束前再次核对源文件，运行期间模型或证据变化时拒绝生成混合快照。网页提供离线复算包下载和内存复算入口，导入结果单独显示并可下载，不修改当前模型、工具库或当前项目核查报告。

导入校验文件和输入清单摘要，再使用原规则/工具白名单重建执行绑定并复验固定原语。拒绝篡改、重复/不支持路径、缺少依赖、多个执行绑定、未启用/未注册工具和重复人工输入。包中不存在的文件须显式记录为 null，缺少清单项不能作为“文件不存在”替代。结果分为与原报告一致或不同，原报告中的不通过、无法判断及待处理不会被包装为通过。50 MiB/5,000 文件的快照限额不移除普通核查能力，超限时仍运行普通核查并提示没有复算包。复算验证的是固定输入在当前执行器中的复现，不是独立算法验证、人工确认认证或法规适用性证明。

网页 TypeScript/生产构建及 CLI ESM/类型声明构建通过，差异空白检查通过。网页核查、问答取证及网关 144 项 Vitest 测试通过，3 项需实际目录的既有回放跳过；CLI 工程与面积 52 项通过。新增 9 项测试组验证六规则快照在清除原模型后复现完整报告、待处理条款与会话输入保留、文件/规则篡改拒绝、缺失依赖/重复/越界路径、固定工具和人工输入门禁、结果不同提示、原项目无写入、超限普通核查兼容及捕获期间版本变化。未运行浏览器交互或跨执行器版本回放，未改动 Revit。通用证据图与独立数值算法复核仍待实现。

## ResearchStudio-Idea 研究工作流

2026-12-02，项目接入固定版本的 Paper-Search、Scoop-Check 和 IdeaSpark。Codex 的项目技能列表已识别三项技能。Windows 真实 Crossref 检索取得 5 条公开书目并保存 JSON。Scoop-Check 的取文脚本已提取公开 ARCEAK 预印本全文。以 JT-11 问题验证了 IdeaSpark 的运行初始化和阶段调度，完整提案及逐项创新性审核待开展。研究简报列出了候选贡献、种子文献、对照与消融方向。[接入与使用](RESEARCHSTUDIO_IDEA.md)

## GG-07 Revit 实体楼梯部件导出

2026-12-02，勾选楼梯后，原生宿主、梯段与平台分别写入对应 BIMDown 表并保留同层关系。Snowdon Towers 官方建筑样例导出 27 条楼梯、43 条梯段和 17 条平台，其中 26 条为原生宿主，另有 1 条旧式楼梯留在全局目录。生成了 41 条直梯段定位轴线和 17 个平台轮廓。两个无法用单一直轴表达的梯段保留记录并提示补几何。

Revit 2026 编译和两项集成测试通过。dgsh 的 RVT 副本无原生楼梯、梯段或平台，未产生楼梯表。网页回放官方样例的 86 条楼层对象，51 条待确认适用性，35 条待确认实体部位或放置关系。识别出的 3 个多层重复组保留实际放置楼层，逐实例展开、最低垂直净空及障碍覆盖仍待补证。网页生产构建通过，模型核查测试 119 项通过、3 项回放未启用。CLI ESM 和类型声明构建通过，面积及工程测试 52 项通过。[导出说明](../revit-addin/README.md#工程证据导出)

## GG-07 多层楼梯逐实例导出

2026-12-02，按 Revit 同组放置、实际楼层、等层高和完整子构件验证后，逐层导出重复楼梯。派生实例使用独立的楼层作用域，证据保留源 Revit UniqueId、源标高和 Z 平移。无法核对放置关系的组继续保留待确认。派生实例通过工程证据关联到源模型，写回索引保留原生 Revit 元素。

Revit 2026 构建和两项集成测试通过。Snowdon Towers 官方建筑样例的 3 组展开后新增 3 条楼梯、6 条梯段轴线和 3 个平台轮廓，核对了轴线 Z 和平台相对标高。dgsh 副本仍未检出原生楼梯。网页 GG-07 回放得到 98 条楼层记录，其中 69 个梯段和平台待确认适用性，29 条宿主记录待确认部位或排除。已验证同一 Revit 源件的跨层复核独立。网页版构建通过，模型核查 120 项测试通过，3 项其他回放未启用。[导出说明](../revit-addin/README.md#工程证据导出)

## D-13 护栏路径候选证据

2026-12-03，Revit 导出按楼层目录、表和短 ID 绑定护栏，保存 Railing.GetPath 的原始 XYZ 路径、曲边采样及可用宿主。CLI 和网页候选取证验证工程版本、唯一对象、单位和路径格式，为不完整或缺失的观测保留诊断。实际用途、边侧及覆盖范围继续待复核。

Revit 2026 用 dgsh 副本与 Snowdon Towers 建筑样例各执行 1 项集成测试。dgsh 在 18 个楼层导出 117 条完整路径、277 段，其中 68 段为离散采样。官方样例导出 131 条完整路径，其中 77 条带宿主。CLI 对 dgsh 的前后两版导出配对回放，新版绑定 117 条路径，旧版保留缺证诊断，19 个标高层的板面投影与扣洞投影逐层一致。CLI ESM 和类型构建、网页生产构建、53 项 CLI 面积及工程测试、42 项网页面积测试通过。浏览器交互未实跑。[导出说明](../revit-addin/README.md#工程证据导出)

## D-13 墙体实体侧面候选证据

2026-12-03，Revit 2026 随建筑墙、结构墙及幕墙导出墙种类、类型功能、结构用途和类型标识。墙体内外侧记录 Revit 宿主内部 XYZ 边界环、边界高程范围和提取状态。CLI 和网页按工程版本、目录、表与短 ID 绑定侧面。全局墙保留在全局目录。建筑外围、结构层和产权边界仍需工程复核。

Revit 2026 编译通过，dgsh 副本与 Snowdon Towers 建筑、结构样例各通过 1 项集成测试。dgsh 在 18 个楼层导出 1,596 道墙，均取得两侧实体面。结构样例的 58 道结构墙均取得两侧实体面。建筑样例的 1,069 道建筑墙中有 1,025 道取得两侧实体面，另有 42 道幕墙保留缺证诊断。CLI 回放了三份导出。dgsh 旧版在 18 个楼层显示缺证，前后两版 19 个标高层的板面投影、扣洞投影、房间与护栏结果逐层一致。

CLI ESM 与类型声明构建、网页生产构建、54 项 CLI 面积及工程测试、42 项网页面积测试通过。网页模型核查 123 项全部通过，其中 4 项用本轮导出回放 PAL、房间放置、楼梯和窗台。浏览器交互未实跑。[导出说明](../revit-addin/README.md#工程证据导出)

## D-13 柱水平实体面候选证据

2026-12-03，建筑柱和结构柱新增水平实体面观测。导出按 Revit 正体积实体的面法向区分朝上和朝下，逐面保留宿主内部 XYZ 三维边界环、标高及曲线离散标记。CLI 和网页按工程版本、目录、表与 ID 绑定。全局柱保留全局作用域。指定标高的测算截面仍待取证。

Revit 2026 编译通过，dgsh 副本和 Snowdon Towers 建筑、结构样例各通过 1 项集成测试。建筑样例 118 根建筑柱均有双向水平面，合计 587 个面，83 根存在多面。结构样例 74 根柱中有 54 根取得双向水平面，20 根缺正体积实体并保留诊断。dgsh 宿主副本未导出建筑柱或结构柱。CLI 回放三份导出，前后版板面投影、扣洞投影、房间、护栏和墙体结果逐层一致。

CLI ESM 与类型声明构建、网页生产构建、55 项 CLI 面积及工程测试、42 项网页面积测试通过。网页模型核查 123 项通过，其中 4 项回放本轮导出的实际数据。浏览器交互未实跑。[导出说明](../revit-addin/README.md#工程证据导出)

## D-10、T-10 Revit 面积方案与单幢差额法

2026-12-03，Revit 导出新增 `revit_area_plans.json`。宿主项目的面积对象按方案与楼层绑定，保存原始面积、内外边界环、来源和诊断。网页可选择总建筑面积方案及本幢范围内的对象，确认外围与自然层依据后带入专项草稿。CLI 和网页共享计算器，检查版本、重复对象、同标高冲突、同层重叠和逐对象面积原值，然后汇总未经取位的轮廓面积。曲线离散和缺证对象仍可查看。正式差额法继续核对独立共有台账、扣除项、套内分项和受益范围。

Revit 合成项目的 260 m² 面积原值及带孔边界通过集成测试。CLI 目录和压缩包回放采用两个自然层的合成轮廓，复算幢总量 260 m²、共有 40 m²、两户分摊 16 m² 和 24 m²。CLI 构建、57 项 CLI 面积及工程测试、网页生产构建及 42 项网页面积测试通过。浏览器交互未实跑。 [专项契约](../spec/property_area.schema.yaml)

Snowdon Towers 官方建筑样例用于核对面积线的提取口径。使用 Revit Area 的 Center 边界选项后，14 个总建筑面积对象均取得闭合轮廓，与 Revit 原值逐项取至 0.01 m² 后一致。使用这 14 个实际轮廓分别配合合成台账，通过 14 次差额法回放。其余 87 个可出租面积方案对象取得 85 个轮廓，2 个保留拓扑提取诊断。dgsh 宿主副本未导出面积方案对象。两个实际模型的 Revit 集成测试通过，新旧版的板面投影、扣洞投影、房间、墙体、柱和护栏候选结果一致。

## S-09 整幢台账带入专项草稿

2026-12-03，网页整幢对账可读取专项草稿的独立录入或 Revit 幢总量。对平的全幢台账在确认中心线及专项范围后，可转为套内、两类扣除和全幢共有分项。草稿嵌入米制轮廓、楼层、房间标识和复核来源，带入时重新进入审核。部分户共有及口径待确认的套内或共有轮廓暂留台账。

CLI 与网页从草稿复算轮廓，校验重复使用、同层重叠、楼层标高和 Revit 幢总量楼层范围。两层、毫米模型合成用例以 64 m² 幢总量、6 m² 扣除和 50 m² 套内面积复算出 8 m² 共有，户 101 和 201 分摊 3.20 m² 和 4.80 m²。CLI 通过 `.bimdown` 命令入口复算同一组结果。58 项 CLI 面积及工程测试、45 项网页面积测试及双方构建通过。浏览器交互未实跑。 [操作说明](../web/area/README.md#整幢台账与对账)

## T-12 单用途非住宅分级摊算

2026-12-03，按本地规范附件 3.3.3（2）接入单宗地、单用途非住宅的分级证据和执行器。各范围须明确受益单元、上级、依据和唯一共有分项。低级共有进入上级分母，按套乘上适用范围的系数。拦截重复分项、同一上级下的受益交叠、循环、级别冲突及差额取位不一致。网页可从台账带入待复核范围，并显示逐级分母、系数和各套路径。综合用途及住宅专项例外仍待开发。

三级合成用例的局部、层内和全幢分母为 60、110、230 m²。各套分摊为 31、12、10 m²，逐步结果通过通用面积分摊内核交叉核对。CLI 由 `.bimdown` 复现结果，原住宅样例报告与上版一致。CLI 构建及 61 项面积、工程测试通过。网页生产构建与 46 项面积测试通过。浏览器和实际工程数据回放未执行。 [操作说明](../web/area/README.md#单用途非住宅分级摊算)

## T-13 非成套住宅局部共有等份

2026-12-03，按本地规范第 3.4.12 条接入单幢非成套住宅的局部共用部位。网页可从对平的台账带入轮廓、受益户和来源，逐处复核部位类型及住户清单。专项要求明示权属单元与住户的一一对应关系。全幢共有仅在有独立分项和套内比例分摊依据时纳入。执行器检查重复分项、重复或幢外受益户、幢总量差额及守恒，将局部和全幢原值合计后按户取位。

CLI 压缩包回放中，9 m² 的灶间由 A、C 两户各分 4.50 m²。另有独立核定的全幢共有 8 m²，三户最终分摊分别为 6.10、2.40、8.50 m²。普通住宅与单用途非住宅分级报告同上版一致。CLI 和网页生产构建、64 项 CLI 面积与工程测试、47 项网页面积测试通过。浏览器交互及实际非成套住宅未实跑。 [操作说明](../web/area/README.md#非成套住宅局部共有等份)

## T-14 房屋建筑面积复测限差

2026-12-03，增加按幢或套录入两份独立测算成果、成果编号与来源、基准面积 S 和同范围同口径复核依据。按附件 1.2.3 使用未取位差值比较限差，结果和分摊取位尾差分别记录。网页在当前专项版本和新测算依据齐备时可单独核验。CLI 复测超限或待核返回退出码 2 并保留分摊报告。更换房间台账分项或幢总量来源后，相应复测确认回到待核。

100 m² 基准的 0.59、0.60 和 0.60000000000002 m² 三类差值通过测试。命令行回放验证界内、超限、缺复核及未配置复测四种压缩包，分摊金额保持一致。CLI 与网页构建、66 项 CLI 面积及工程测试、48 项网页面积测试通过。真实复测成果及浏览器交互未实跑，逐段水平边长取位仍待开发。 [操作说明](../web/area/README.md#复测限差复核)

## T-14 逐段水平边长取位

2026-12-03，已复核的侧车轮廓、草稿附带的米制房间轮廓和线性 Revit 幢总量轮廓可在专项报告生成逐段边长。记录米制端点、原长、0.01 m 取位值、取位差、外环或洞口及模型来源。明确曲线离散、仅有核定面积和重复顶点分别标识。已确认的闭合轮廓用于面积计算。

合成测试覆盖大坐标平移、毫米和英尺、半厘米斜边、洞口、重复点和实际短段取位为零。CLI 压缩包开启明细后计量 2 个轮廓及 1 个洞口，6 项纯面积标记待核，分摊结果与基线一致。用合成分摊台账回放 Snowdon Towers 建筑样例的实际 Revit 轮廓，14 个轮廓共得到 322 条边长记录和 1 个洞口。CLI 与网页构建、68 项 CLI 面积及工程测试、48 项网页面积测试通过。浏览器交互未实跑，按取位值重建面积的专项方法仍待开发。 [操作说明](../web/area/README.md#水平边长取位)

## ZT-06 室内外设计标高差

2026-12-04，按 P2/P3 接入已复核的室内完成地面减室外设计地面高程。配方仅接受同一作用域房间、控制断面和高程基准下的成对证据，保留零与负高差。网页沿用逐房间取证、证据快照校验、审核和复跑。原工作簿第 7 行生成待审核 Codex 候选，校对工作簿摘要后，通过内存工具库的原文参数和固定用例校验。常规范围及联动事项留在原文与适用性复核中。 [操作说明](../web/area/README.md#zt-06-室内外设计标高差)

合成回放验证了 m/mm 混用、0.150 m 边界、0.149 m、零及负高差、缺证据、断面冲突，以及同编号跨层取证和问答复用。CLI 与网页生产构建通过，CLI 面积及工程 69 项、网页 189 项定向测试通过，4 项需要实际模型的回放未启用。浏览器交互及实际项目量测未验证。项目侧仍须确认适用范围、地方依据和控制断面。

## JG-01 住宅结构设计工作年限

2026-12-04，P2/P3 增加年数标量比较和整项目结构年限证据契约。复核入口保存项目、年限、设计来源及全部适用住宅结构的覆盖依据。原表第 38 行的 Codex 候选通过工作簿摘要核对与内存导入校验。浏览器核查和原有 CLI 标量入口复用 `year` 维度，复算包保存判定依赖。 [操作说明](../web/area/README.md#jg-01-结构设计工作年限)

已用 CLI 命令回放 50 年通过、49 年不通过和错误年限概念无法判断。网页合成测试覆盖结构清单范围不足、工程版本过期、错项目、保存竞争、排除和离线复算。网页生产构建及 193 项定向测试通过，CLI 构建和 70 项面积、工程测试通过。4 项需要真实模型的网页回放未启用。浏览器交互和实际项目结构设计说明未验证。

## 共用对象目录、执行诊断、更新台账与基准

2026-12-04，按扩充稿收拢首批共用接口。面积 CLI 和对象目录共用目录/ZIP 读取器，网页核查及量测问答共用作用域索引和工程证据包级版本检查。对象目录报告所选表、缺失文件、重复 ID 和证据引用。`engineering-rule-set --project` 按目录或 ZIP 的工程版本核对目标唯一性，并记录输入摘要。仓库结构校验接受 schema 已声明的 `engineering_revision` 和可选工程证据文件。

标量核查、投影叠合和面积分摊使用固定工具契约，通过相同的批次入口提供执行前诊断。标量规则包按对象区分适用性未确认、缺证与不适用。研究基准冻结四个合成用例的输入、标注及执行报告，支持离线复算和按用例比较历史回归。数据、工具和程序更新共用版本化事件台账，记录请求、变更、观测、回退及拒绝。台账记录回退依据和版本，实际恢复由相应的操作流程执行。 [运行说明](../cli/src/engineering/README.md#共用对象目录和执行前诊断)

CLI ESM 和类型声明构建通过，48 个测试文件、241 项测试通过。BimEditor 生产构建通过，核查及面积定向测试 172 项通过，4 项真实模型回放跳过。构建后的 CLI 验证了目录/ZIP 目录一致、模型绑定后的规则执行、完整基准回放、成对比较及更新台账的回退记录。三个可执行用例的判定和数值均匹配合成参考，错口径用例保持无法判断。全目录 `tsc --noEmit` 在基线及本次代码上均报告相同的既有测试类型错误。此次未实跑浏览器交互、Revit 或真实模型。

通用条件与例外表达、派生依赖图、完整证据图、既有网页更新入口接入台账和正式留出集仍需推进。合成基准用于验证流水线行为，跨项目工程表现仍待独立标注和评价。

## C2 共用诊断与 JT-11 逐窗准入

2026-12-04，开发 P0 接入 Web 核查与 CLI 标量规则包共用的 `FeasibilityReport`。逐对象记录规则版本、作用域、C2 状态、原因及下一步。Web 补导建议从诊断报告汇总，JT-11 的逐窗结果显示当前缺口对应的文件和字段。其他 Web 规则的既有 blocker 通过结果适配保留，待编译条款单列为规则绑定阶段。

JT-11 先绑定适用性、起算面及复核净高，再按严格低于的条件检查同部位防护。缺少防护确认、量测口径冲突和证据过期分别记录。对缺防护确认的窗保留无法判断，确认未设防护的窗在进入执行后判为不通过。合成七窗固定样例验证基础导出、追加原始窗台观测及复核证据三组配对，以及跨层同编号、等于限值、错口径、过期和同部位防护缺失。新复算包校验含诊断的报告摘要，早期 v1 包按原报告字段比较。

CLI ESM/类型声明和 BimEditor 生产构建通过。CLI 全量 241 项、网页核查及面积 174 项测试通过，4 项需真实模型的回放跳过。构建后的 CLI 验证标量诊断输出与退出码。浏览器交互、真实模型量测、通用派生依赖图及 JT-11 的 CLI 取证与同源验证待完成。 [网页操作](../web/area/README.md#jt-11-外窗窗台与防护)

## 开发 P0 JT-11 跨入口取证与执行

2026-12-04，新增 `engineering-window-sill`。CLI 从导出目录或 `.bimdown` 包枚举楼层和逐窗清单，与网页使用同一套规则、已复核证据索引和逐窗准入逻辑。`--diagnose` 输出带补证动作的 `FeasibilityReport`。执行报告另保存逐窗结论。归档与目录的模型摘要按同一输入内容计算。 [CLI 操作](../cli/src/engineering/README.md#jt-11-外窗防护)

固定七窗样例比较基础导出、Revit 原始观测、已复核证据和过期证据。四组均验证 CLI 与网页的模型摘要、逐窗诊断及结论一致，目录与归档结果一致。对已有 Snowdon 导出作只读验证，网页回放覆盖其外窗清单，CLI 预检列出 106 樘窗，全部待确认适用性。项目窗台和防护的实际量测、浏览器交互及通用派生依赖图仍待验证或实施。

CLI ESM/类型声明及 BimEditor 生产构建通过。CLI 面积及工程定向测试 76 项通过。网页核查及面积 176 项通过，3 项其他模型或环境回放跳过。CLI 全量测试 239 项通过，Windows 上 `init` 的 mm 和 ft 两项模板 CSV 换算断言因 CRLF 失败。

## 开发 P0 JT-11 证据依赖图与离线复算

2026-12-04，CLI 预检、CLI 执行和网页核查报告均带共用 `EvidenceGraph`。依赖从审核规则、作用域窗对象和已采用的证据追溯到净高比较、准入及执行结论。未复核或口径冲突时，准入节点保留原因及补证字段。执行前校验证据图的引用、重复项及循环。网页通过新报告摘要校验逐窗依赖图，早期复算包继续使用各自的报告字段。

七窗四态的 CLI/Web 依赖图一致，目录与 ZIP 一致。合成回放验证了临界窗、跨层同 ID、未设防护、缺防护、错口径和已确认排除，并脱离项目重建证据图。Snowdon 已有导出的 106 樘窗全部待确认适用性，预检图共 214 个节点。CLI 和网页生产构建通过，CLI 面积及工程定向测试 78 项通过，网页核查及面积测试 178 项通过、3 项跳过。通用计划验证、研究基准冻结、浏览器交互和真实工程量测仍待推进。

CLI 全量测试 241 项通过，Windows 下 `init` 的 mm、ft 两项 CRLF 断言仍失败。

## 开发 P0 JT-11 共用执行计划与定向预检

2026-12-04，JT-11 在 CLI 和网页使用同一 `Plan`、`PlanNode` 和 `ToolContract`。审核规则摘要、模型版本、工具版本、端口类型、逐窗作用域和已准入证据绑定经 C3-01 至 C3-06 校验后，固定工具按计划引用读取限值比较与防护记录。执行报告保存 `executionPlans`，节点 ID 可关联证据图的执行结果。离线复算能重建该计划，保留历史报告摘要的兼容路径。CLI `--diagnose --window` 可复查指定窗，报告仍关联完整模型快照。

CLI 与网页七窗样例在四组证据输入下的计划一致。拒绝测试覆盖未审核或改动规则、过期模型、旧工具版本、非法端口、未准入作用域、替换证据以及重复或遗漏任务。Snowdon 定向预检区分了已有窗的适用性待确认和指定 ID 不存在。CLI ESM/类型声明及 BimEditor 生产构建通过，CLI 面积与工程定向 80 项通过，网页核查与面积 178 项通过、3 项跳过。CLI 全量 243 项通过，Windows 上 `init` 的两项模板 CSV 换行断言仍失败。浏览器交互、实际项目量测、统一的执行后校验及多工具计划仍待验证或实施。

## 开发 P0 JT-11 七窗配对基准

2026-12-04，将七窗合成算例纳入 `engineering-study run/replay/compare`。输入冻结了两层模型文本、审核规则、工具版本、四个证据阶段和 28 项参考标注。CLI 输出的快照保存诊断、结论、证据图及执行计划。跨快照比较要求研究编号和参考标注摘要一致，并报告具体阶段及 `scope/table/id`。 [基准清单](benchmarks/jt11-window-study.json)

四阶段均符合参考标注，CLI 与网页用同一输入得到一致的诊断、证据图、计划与结论。原始观察阶段未改变任何逐窗诊断或结论。复核阶段为 2 通过、1 不通过、3 无法判断、1 不适用。复算摘要一致。撤去一条合成防护复核记录后，比较仅报告复核阶段 `lv-1/window/w-3` 的变化，CLI 写出报告后返回 1。原四项基准的运行和复算也已实跑。

CLI 构建及 82 项面积与工程定向测试通过，网页构建及 179 项核查与面积测试通过、3 项跳过。CLI 全量 245 项通过，Windows 上 `init` 的两项模板 CSV 换行断言仍失败。正式留出集、独立工程标注、浏览器交互和实际窗台量测仍待验证。

## 成套住宅门栋分摊

2026-12-04，面积专项新增单宗地单物理幢的成套住宅门栋分摊。网页从整幢台账带入共有分项及受益户，由审核人确认门栋户清单、服务门栋和范围依据。CLI 与网页复用同一计算器。报告保存门栋与全幢分母、下级共有、逐户路径、系数、取位尾差及可选的服务对象原始引用。不同门栋的同室号使用不同权属单元 ID。

四户合成样例的两门栋系数为 0.32、0.21，全幢分母 230 m²，合计分摊 53 m²。CLI 面积与工程定向测试 85 项、网页面积定向测试 49 项通过。网页生产构建完成。CLI 生成 ESM 和类型声明，Windows 下独立复制了构建脚本所需的 schema。

缦云嘉苑 2 幢 5 号、6 号共 84 套的表列值通过本机录入预检验证。取表三住宅及架空面积之和作为对账总量，扣除架空与分套独用面积得到 4,199.37 m²，表二共有台账为 4,199.30 m²，预检报 0.07 m² 待核并保留原值。正式系数复算仍需原始测绘分项、未取位数据及逐级计算依据。浏览器人工操作、其他幢及地下车库专项尚未验收。 [操作说明](../web/area/README.md#成套住宅门栋分摊)

## 房产面积公布成果对账

2026-12-04，网页与 CLI 面积专项接入按物理幢及权属单元 ID 对账的公布成果。系统保留来源、原始公布系数和逐户独用、分摊及建筑面积。预检可先核对公布表内加总、显示系数推算，以及全幢分户分摊合计与公布共有台账的差额。复算后增加逐户面积差与公布精度下的系数比较。

用 CLI 回放四户合成示例，匹配时退出 0，变更公布值后报告保留计算结果并退出 2。按缦云嘉苑调查报告的显示值整理本机对照，1 幢 112 套的分户分摊合计比公布台账多 0.34 m²，2 幢 84 套多 0.07 m²。1 幢 2 号门栋有 28 套按显示系数推算较公布分摊少 0.01 m²。两幢的原始逐级计算仍待补证。CLI 生成 ESM 和类型声明，面积与工程定向测试 88 项通过，网页生产构建通过。 [操作说明](../web/area/README.md#公布成果对账)

## 地下及特殊用途面积台账

2026-12-04，网页和 CLI 新增按宗地、物理幢核对的分类台账，记录车库等独立使用、计入但不分摊、套属独用地下、可分摊共有及成果单列待核部位。独立读取可列示面积及覆盖范围。带入专项后核对采用分项、权属、分类和面积，拦截错幢、重复引用及面积冲突。套属独用地下在报告中单列，分摊沿用经复核的采用分项。

合成例登记 67.00 m² 地下，其中 7.00 m² 独立车库和 60.00 m² 套属地下。关联专项后仍分摊 53.00 m²。用缦云嘉苑成果表的显示值建立 5 幢选取部位台账，地下汽车库 15,017.43 m²，连同设备用房等八项合计 16,222.76 m²。幢地下总量及权属分类待原始依据确认，记录与项目地下总建面分开。

CLI 面积与工程定向测试 91 项、网页面积定向测试 49 项通过，网页生产构建通过。CLI ESM 及类型声明生成，Windows 路径下单独复制 schema。已实跑 CLI 独立台账和专项关联。 [台账操作](../web/area/README.md#地下及特殊用途面积台账)

## 开发 P0 JT-11 执行后核验

2026-12-07，CLI 与网页共用 C3-07 输出及数值核对和 C3-08 报告图与复算摘要校验。报告保存逐窗工具输出、规则版本和稳定诊断码。C3-07 从原始值和单位重新核算净高，复核严格低于限值的触发条件及同部位防护结论。执行失败与核验失败分开记录，受影响的工程结论为无法判断。C3-08 校验报告图引用及节点绑定，复算时区分模型版本变化与报告摘要变化。网页展示核验结果并兼容既有复算包，CLI 七窗历史快照可按原报告字段重放。通用输出校验器已有依赖顺序、循环及上游失败传播的合成测试，实际多工具执行计划仍待接入。

CLI 与网页生产构建通过。CLI 全量 259 项通过，其中工程与面积定向测试 94 项，网页核查与面积测试 177 项通过、6 项跳过。构建后的 CLI 实跑七窗四阶段基准与复算，28 项参考标注全匹配，复算通过 C3-08。浏览器人工操作、独立工程标注和实际项目量测未执行。

## 开发 P0 JT-11 两步工具计划

2026-12-07，CLI 与 Web 共用两步外窗核查。计划先生成带米制单位的窗台净高及触发条件，通过 C3-07 后才把同窗中间输出交给防护判定。计划校验覆盖已审核规则、模型快照、工具注册、端口、作用域及依赖引用。跨对象输出、循环或未验证中间量均被拦截。报告新增两步计划与中间输出，历史单步计划字段和既有复算摘要继续兼容。

CLI 实跑七窗四阶段基准，28 项标注匹配，复算摘要一致。复核阶段 3 个准入对象形成 6 个工具节点。合成故障测试将一条中间量单位改为毫米，验证同窗防护判定没有执行记录，工程结论保留无法判断。CLI 与网页生产构建通过，网页核查 128 项通过、6 项跳过。浏览器交互与实际项目量测仍待验收。

## 开发 P0 JG-03 结构层厚度两步计划

2026-12-07，网页和 CLI 共用结构层厚度计划。规则版本、楼板作用域、适用性及同测点和同基准的顶底量测经确认后，计划先生成米制厚度，再用经 C3-07 核验的中间值执行限值比较。高程颠倒时记录执行失败，限值比较不执行，结果保留无法判断。网页报告保存逐板计划和证据图，离线复算重建报告并核对摘要。

CLI ESM 与类型声明构建、网页生产构建均通过。CLI 全量 264 项通过，网页核查及面积测试 177 项通过、6 项跳过。构建后实跑合成用例，100 mm 通过，99 mm 不通过，顶底高程颠倒为无法判断。网页测试覆盖报告复算。浏览器人工操作、真实项目量测及 Revit 集成未执行。 [合成算例](benchmarks/jg03-slab-thickness.json)

## 开发 P0 JT-11 规则 v1 原文绑定

2026-12-07，首个 C1 规则 v1 样例可从完整外窗防护条款生成候选或审核规则包，保留原文、文件版次、位置、适用说明、严格低于的触发条件及审核人。候选停止在审核，遗漏条件、含等号或存在未表达例外的输入要求澄清。审核规则版本绑定内容。诊断发现仅有旧版逐窗适用性记录时标为过期，当前计划采用的规则与来源写入证据图，旧规则和旧快照仍可重放。 [合成条文](benchmarks/jt11-window-rule-source.json)

CLI 和网页生产构建通过，CLI 266 项测试通过，网页核查与面积 180 项通过、4 项跳过。构建后实跑候选、规则换版和七窗执行。合成 900 mm 与 0.900 m 得到相同限值，原文变化产生新版本。新版七窗四阶段的 28 项参考标注全匹配并可复算。网页另通过目录、ZIP 与 CLI 的跨入口测试。独立工程标注、真实项目量测、浏览器人工操作及 Revit 集成未执行。

## JT-11 防护补证与更新台账

2026-12-07，`engineering-update window-guard` 以 JT-11 的逐窗缺证诊断登记数据请求，冻结模型、规则、工具和验收参考，只在候选快照更新指定窗的防护复核。输出内含两个快照、证据版本、配对差异、更新台账和回退目标。对照参考判定、配对范围和复算结果决定接受或拒绝，实际发布与回退仍由工程流程执行。

CLI 构建与全量 269 项测试通过。实跑七窗四阶段，`lv-1/window/w-2` 由无法判断变为不通过，其余 27 个阶段与对象配对项保持一致。前后快照复算摘要一致，独立比较结果与合并报告相同。部位不匹配的输入写出拒绝报告并返回 1。回退演练验证冻结基线可重建，并可将其登记为现有台账的回退版本。真实工程补证、发布及网页操作未执行。 [命令与输入](../cli/src/engineering/README.md#jt-11-防护补证复验)

## JT-02 三入口复核与边界校验

2026-12-07，面积侧栏在逐房间测算轮廓下显示有效的 JT-02 已保存净高复核。面积与问答共用逐房间查询，并与核查共用复核记录、工程版本和房间指纹校验。展示保留使用面积边界编号、量测值、限值和来源。墙中心线面积沿用原测算口径。

合成房间的墙中心线为 80 m²，复核使用面积为 12 m²，低净高面积为 4 m²，最低完成面净高为 2.20 m。面积、问答和核查均读取 `NET-101`，核查达到合成规则的等值边界，离线复算匹配。二层同编号房间保持缺证，改动一层房间轮廓后旧复核在三入口均不可采用。网页生产构建通过，网页面积与核查 180 项通过、4 项跳过，CLI 工程与面积回归 104 项通过，覆盖面积守恒与叠合。浏览器人工操作与实际工程量测未执行。 [操作说明](../web/area/README.md#生成测算轮廓)

## JT-02 规则 v1 局部净高例外

2026-12-07，JT-02 复用规则 v1 原文和版本冻结模块。编译器从完整合成条文提取常规净高、局部下限、严格低于常规限值的使用面积比例和坡屋顶另查分支。核查审核包时校验冻结内容，逐房间采用当前规则版本下保存的使用面积边界及净高。旧版复核对应 `stale-version`，待审核包停止在规则审核。

CLI 和网页生产构建通过。CLI 全量 271 项通过，网页面积与核查 181 项通过、4 项跳过。实跑生成候选与审核包，并拦截建筑面积分母。合成测试覆盖单位和等价比例换算、恰好达到局部下限及面积比例、坡屋顶另查、规则变更后证据失效、重新保存及离线复算。本轮验证使用合成条文和模型，真实工程量测、正式条文审核和浏览器人工操作未执行。 [生成规则包](../cli/src/engineering/README.md#jt-02-规则-v1)

## JG-03 规则 v1 与结构层厚度执行

2026-12-07，JG-03 划入规则 v1 的标量下限代表。CLI 可从完整的非悬挑现浇实心楼板条文生成冻结规则包，保留原文、版次、米制阈值和已注册的顶底高程差工具。网页导入检查审核状态与工具版本，按当前规则版本采用逐板适用性。旧版适用性报告为过期，C3 计划及证据图保留审核规则与高程输入的绑定。

CLI 和网页生产构建通过。CLI 273 项测试通过，网页核查与面积 182 项通过、4 项跳过。CLI 实跑验证候选与旧版适用性无法放行，100 mm 通过、99 mm 不通过，通用标量命令拒绝绕过两步计划。网页通过规则导入、重新复核、计划摘要及离线复算测试。正式条文审核、真实项目量测、浏览器人工操作和 Revit 集成未执行。 [合成条文](benchmarks/jg03-slab-thickness-rule-source.json)

## JT-12 规则 v1 与逐门用途分档

2026-12-07，CLI 和网页共用四档净宽解析及来源版本核验。候选或审核包保留原文、版次、阈值及对应门用途。已审核的规则使用已启用的净宽工具执行，按当前规则版本绑定逐门适用性、用途、开启角及同一测线的实际通行净宽。核查结果和离线报告保留采用的分档原文限值。旧版适用性标为过期。

CLI 和网页生产构建通过。CLI 全量 275 项通过，网页核查与面积 183 项通过、4 项跳过。CLI 实跑候选、审核包及缺档拦截，网页测试覆盖四档等于限值及少 1 mm、跨层同编号、错测线和离线复算。正式条文审核、真实项目量测、浏览器人工操作及 Revit 集成未执行。 [合成条文](benchmarks/jt12-door-width-rule-source.json)

## GG-07 规则 v1 与楼梯分部位净空

2026-12-07，GG-07 规则包可从明确列出梯段与平台净高下限的完整合成条文编译。保留原文、来源版次、分档限值及执行器版本。核查校验冻结内容，按部位和当前版本采用适用性、最低垂直净高和同测点的结构与管线障碍覆盖。旧版逐部件适用性标为过期，报告可查询本档原文。

CLI 和网页生产构建通过。CLI 277 项通过，网页核查与面积 184 项通过、4 项跳过。CLI 实跑候选、审核包及漏掉平台分档的拒绝。合成模型验证同编号的梯段和平台分别取证、各自等于限值时通过、少 1 mm 时不通过、障碍覆盖不足时无法判断、离线复算一致。正式条文审核、真实项目量测、浏览器人工操作及 Revit 集成未执行。 [合成条文](benchmarks/gg07-stair-headroom-rule-source.json)

## GG-02 规则 v1 与担架电梯分组计数

2026-12-07，GG-02 作为完整清单分组聚合的代表接入规则 v1。CLI 从明示每个设电梯住宅单元的条文生成候选或冻结审核包。网页要求当前规则版本的项目适用性和清单绑定同时有效，核对独立分组总数和各组成员总数后，按幢及住宅单元计数。旧版清单即使配有新版适用性，也须重新复核。至此 C1 六类均有合成样例。

CLI 与网页生产构建通过，CLI 全量 279 项通过，网页核查与面积 185 项通过、4 项跳过，工程证据 YAML 解析通过。CLI 实跑候选、审核包及整项目误用拦截。网页测试验证同编号单元分开计算、显式零电梯不适用、清单与独立总数不符时无法判断、换版拦截和离线复算。正式条文审核、实际项目电梯清单复核、浏览器人工操作及 Revit 集成未执行。 [合成条文](benchmarks/gg02-stretcher-elevator-rule-source.json)

## 六类规则 v1 批量冻结

2026-12-07，CLI 新增混合规则包的批量编译和验证。清单指定规则类型、条文来源和逐条审核人，包保存原文、各条版本和整包摘要。网页导入共用同一核验，候选留在待审核列表，已审核规则继续采用现有工具和证据约束。旧的 JSON 规则包仍可以导入。

CLI 和网页生产构建通过。CLI 282 项通过，网页面积及核查 186 项通过、4 项跳过。实跑六类混合包得到五条合成审核记录及一条候选，确认重复编号时无输出、删改包时摘要校验失败。测试覆盖重新计算包摘要后的逐条版本检查，以及混合包导入、候选隔离和离线复算。20–30 条代表规则集、正式审核和真实项目验收仍待开展。 [合成来源清单](benchmarks/engineering-rule-package-source.json)

## C2 诊断任务与优先动作

2026-12-07，CLI 标量预检和网页核查共用诊断任务清单，统计九种状态，为受阻条款或对象列出当前优先动作、规则版本、作用域、原因码和已定位文件字段。CLI 区分适用性过期、缺失或待确认量测及量纲冲突。网页可定位和下载诊断任务，导入缺工具的已审核规则与待审核规则时分别提示工具和规则动作。离线复算保留这些条款的待处理版本。

CLI 和网页生产构建通过。CLI 285 项通过，网页面积与核查 186 项通过、4 项跳过。CLI 实跑旧版适用性及重新绑定，已修复对象从任务清单移除，另一对象的缺证任务保留。测试覆盖九种状态路由、混合包缺工具和规则候选、逐窗证据字段定位及复算。通用依赖图、真实项目验收和浏览器人工操作待开展。 [网页操作](../web/area/README.md#离线复算包)


## C2 楼板厚度依赖诊断

2026-12-07，JG-03 的 CLI 预检及共用厚度执行入口已使用逐板依赖图。预检列出从规则到阻塞节点的最短路径、字段及动作。补证后可按单板输入重诊。合成 CLI 实跑中，缺底面高程时定位到 `lower`，补齐后可派生，执行结果为 0.100 m，跨层同编号楼板的报告复算一致。

CLI 与 Web 生产构建通过，CLI 287 项测试通过，Web 核查及面积 186 项通过、4 项跳过。本轮验证使用合成输入。跨对象变更自动传播、JT-11 条件依赖接入和真实项目验证待开展。

## 项目面积汇总对账

2026-12-07，网页与 CLI 接入同一宗地的项目面积汇总。报告分别核对总建面、地上和地下建面，逐项列出缺少面积的幢及已列小计。通过宗地和物理幢关联专项台账，保留台账列示面积及来源。合成两幢算例通过三个口径对账，测试覆盖缺项、显式零值、重复幢、跨宗地台账及取位差额。

缦云嘉苑表三的五幢列示建筑面积合计 67,843.19 m²，与认签表一致。认签表地上 51,331.23 m²、地下 16,511.96 m²，幢级地上和地下的完整分项待补。5 幢的专项台账保留地下列示面积 16,222.76 m²及选列范围。CLI 面积与工程定向测试 125 项通过，网页生产构建通过。CLI 生成 ESM 与类型声明后，通过 PowerShell 完成 schema 复制。 [网页操作](../web/area/README.md#项目面积汇总对账)

## 房产成果层次及重复层核对

2026-12-07，网页项目成果对账及 CLI `area-floor-coverage` 支持核对不连续层段、层别名及公布倍数。依据已确认的自然层清单输出逐项引用，发现缺层、重叠、歧义别名或倍数不符时列出原因。核对报告保留原始层次表达、来源及可核算面积。

缦云嘉苑 3 幢表二按表列层号建立本机对照。2–3、5–12、15–18 层共 14 层，30.09 m² 和 51.46 m² 的每层面积分别核得 421.26 m²、720.44 m²。实际自然层与 BIMDown ID 的对应仍需工程证据。CLI 面积与工程定向测试 127 项通过。 [操作说明](../web/area/README.md#项目面积汇总对账)

2026-12-07，层次核对可带入专项草稿并关联共有分项。复算预检检查物理幢、模型版本、唯一楼层 ID、重复标高、共有分项重复引用及面积差。实跑合成门栋例的分摊合计 53.00 m²。单层输入面积上调 0.01 m² 后，两层差额 0.02 m² 定位至对应共有分项，CLI 预检退出 1。CLI 定向 128 项通过，网页生产构建通过。缦云嘉苑的实际模型层及共有分项绑定仍待确认。

## 服务对象与受益户名册核对

2026-12-07，网页和 CLI 可将测绘服务对象编码与经复核的权属单元名单关联。预检核对物理幢、模型版本、编码及受益户集合，逐范围记录漏户和多列户。编码的表示和名册来源保留在报告中。

用缦云嘉苑表二服务对象和表五显示值整理 2 幢 84 套本机对照。5 号、6 号门栋及全幢名单匹配，已有共有台账差额 0.07 m² 仍待核。将 5 号名册中的一户替换为 6 号同室号后，诊断定位至 5 号门栋，列出两条作用域不同的户 ID。CLI 定向测试 129 项及网页生产构建通过。实测原始名册和权属仍待项目复核。 [网页操作](../web/area/README.md#成套住宅门栋分摊)

## 幢总量与共有台账差额追踪

2026-12-07，预检和复算报告增加幢总量、套内、扣除项及独立共有台账的原值、取位值和分项来源。原值差、各合计取位后的差、按采用值计算的差分别保存。几何或测量资料完成绑定后，台账冲突报告仍保留这些明细。

缦云嘉苑 2 幢按表列数值回放，89 条来源分项。独立幢总量 16,737.20 m²，套内合计 12,090.12 m²，扣除 447.71 m²，余 4,199.37 m²。独立共有台账为 4,199.30 m²，输入原值及取位后的差均为 0.07 m²。本机复核沿用表列输入，原始测绘精度及差额成因仍待项目核验。定向测试 130 项通过。

2026-12-07，网页和 CLI 增加同宗地、同物理幢的差额报告比较。保留前后模型版本、三种差额和逐项带符号的影响，校验来源分项与原值差是否一致。按缦云嘉苑 2 幢的表列输入生成基准和本机模拟变更，增加一项共有分项 0.07 m² 后，比较只定位到该项，差额由 0.07 m² 变为零。模拟变更单独保存。CLI 面积与工程定向测试 132 项通过。

## 单幢房屋土地权属调查报告草稿

2026-12-07，网页与 CLI 共用 A4 HTML 草稿渲染。复用专项复算结果生成房屋状况汇总、共有分摊说明、分套面积表及待补资料。证据不足时保留诊断。合成门栋例核对 A/201 的建筑面积为 79.20 m²。本机真实导出项目缺复核证据，CLI 返回 1 并生成待补清单。面积与工程定向测试 133 项、CLI ESM 与类型构建、网页生产构建通过。 [网页操作](../web/area/README.md#下载单幢调查报告草稿)

2026-12-07，增加宗地与界址、修测范围、分层勘丈图及调查认签附件登记。网页保存原件、物理幢、模型版本和来源。网页与 CLI 导出时按范围、大小和 SHA-256 核对，将目录和可核对原件汇入 ZIP。合成门栋算例 ZIP 包含勘丈图、来源和 A/201 建筑面积 79.20 m²。替换同字节数的原件、缺文件、跨幢及跨版本均有测试。本机 dgsh ZIP 列出四类待补附件和面积证据缺口。面积与工程定向测试 135 项、网页生产构建通过。CLI ESM 与类型生成通过，Windows 下用 PowerShell 完成构建后的规范文件复制。实际图件内容及认签仍需调查复核。 [网页操作](../web/area/README.md#下载单幢调查报告草稿)

## 房产权属与量测分项批量导入

2026-12-07，网页与 CLI 支持预览带来源的 UTF-8 TSV，按宗地、物理幢和当前导出版本绑定逐户权属、幢总量、套内、共有及扣除分项。已有匹配记录跳过，重复、缺来源、范围冲突和未知权属单元可按行号追踪。带入的草稿重新进入审核，共有分组和受益范围仍沿用独立复核。合成门栋例通过 CLI 带入 13 条记录，合成复核后共有分摊总量为 53.00 m²，A/201 建筑面积为 79.20 m²。使用同一合成草稿及 TSV 在 dgsh 上测试时，版本不符，CLI 返回 1 且没有生成候选草稿。定向测试 138 项、CLI ESM 和类型生成及网页生产构建通过。 [网页操作](../web/area/README.md#批量导入权属与量测分项)

## 多幢调查成果汇编

2026-12-07，单幢 ZIP 增加报告清单，记录宗地、物理幢、模型版本、复算状态、幢总面积及待核项。网页和 CLI 按独立幢清单生成宗地总目录、JSON 汇总和单幢原包。缺幢、待复算或重复幢时保留已复算小计，待齐全后核对公布总量。异宗地和异常路径包退回。合成两幢各 260.00 m²，采用不同模型版本，完整复算汇编小计 520.00 m²，对比合成公布值差 −1.00 m²；撤销一幢审核后汇编小计 260.00 m²，无公布差额。CLI 实跑两个流程和 141 项定向测试通过，网页生产构建通过。 [网页操作](../web/area/README.md#多幢调查成果汇编)

## 调查成果版本与复核

2026-12-07，网页可归档单幢报告、可核验附件及冻结测算 JSON。项目台账绑定物理幢、模型版本、编制依据、时间和快照 SHA-256。内部面积复核通过或退回结论留存于原版本。网页与 CLI 检查归档缺失、摘要不符及范围变化，并按同宗地同幢比较两版复算数据。合成 CLI 验档和对比通过，幢总面积增加 1.00 m²，分摊合计差 0.00 m²，A/201 建筑面积增加 1.16 m²。144 项面积与工程定向测试、1 项网页项目 ZIP 重开测试和网页生产构建通过。正式调查认签继续由调查流程处理。 [网页操作](../web/area/README.md#调查成果版本与复核)

网页新归档和 CLI 可保存专项预检或复算实际读取的证据快照，并仅从包内重跑。验证列出发生变化的结果字段、缺失或未使用的输入。CLI 运行含产权轮廓的合成样例，结果与归档一致。定向测试 146 项、网页 ZIP 重开与诊断复现测试及生产构建通过。旧版归档继续支持验档与面积对比。 [离线复算](../cli/src/area/README.md#验档与版本对比)
<<<<<<< HEAD

## 住宅强条 97 条可执行性对照

2026-12-08，按当前代码复核项目提供的 97 条住宅强条工作簿（93 条强条、4 条重要，SHA-256 `99A9…CC9`，2026-11-18 版）。逐条取首个阻断项分为五类：可直接执行 14 条、缺工具 27 条、缺对象或属性 42 条、缺外部证据 13 条、待澄清 1 条。属性类 34 条中 30 条落在几何量测与阈值比较之外，是覆盖率偏低的主因；几何类 39 条中 19 条只缺算法，且集中在净距、栏杆、楼梯与管线关系。

缺口按复用度登记为 T-16 至 T-23（净距、管线关系、疏散路径、栏杆与楼梯、可开启面积与前室、层间开口、分档与关系扩展、属性要求执行器）、D-16 至 D-18（属性导出通道、新增对象、场地总图）和 S-14（报告单列计算书类）。按阶段估算，现有 14 条可增至 23、31、41、71 条。原表正文与判定条件未纳入仓库。 [对照文档](条款可执行性对照.md)

本轮只读工作簿，未修改原表，未调用语言模型，未执行核查，未确认任何条款的工程适用性。分类按 `pal-plan.ts` 的计划校验器与各执行器静态核对，未经实跑复核；覆盖条款数、错误放行与错误阻断仍需按 T-07 验收重复运行。分类脚本与含原文的工作副本仅在本地 `.data/clause-audit/`。

2026-12-08，JT-01 新增连续楼层批量预览和一并保存。仅纳入 F 编号连续、标高配对明确且没有已有本规则复核记录的楼层，填写共同的适用性及建筑标高依据后统一保存。测试涵盖保留已保存复核、夹层跳过及过期预览拒绝写入。层高相关 14 项测试及网页生产构建通过。 [网页操作](../web/area/README.md#jt-01-建筑层高项目复核)

2026-12-08，JG-03 的顶底高程差复核优先读取 BIMDown 已有结构分层及实体面。单结构层、相同水平投影和厚度一致时展示可带入的高程候选，否则区分缺失、提取诊断及几何口径待核。只读检查 dgsh 的 21 个结构板观测，20 个可得候选，机房顶 1 个结构板的顶底边界均报断开或分叉。真实项目的构件适用性与高程采用值仍待复核。 [网页操作](../web/area/README.md#jt-03--jg-03-注册量测工具复核)

## JG-07 楼板保护层设计值补导

2026-12-08，Revit 楼板观测新增顶面、底面及其他面的保护层类型、配置距离与参数来源。CLI 按已审核的楼板面范围和设计下限判定，区分旧包缺字段、Revit 未设置及类型引用异常。现有 dgsh 的 21 个结构板观测均缺此字段。合成前后包实跑验收，采用合成 20 mm 下限时，顶面 20 mm 通过，底面 19.99 mm 不通过，更新台账记录配对及回退目标。71 项工程测试、CLI ESM 及类型声明、Revit 2026 编译通过。真实 RVT 重导出、参数在工程中的适用性及完整 JG-07 条款仍待验证。 [命令行说明](../cli/src/engineering/README.md#jg-07-楼板保护层设计设置)

2026-12-08，补齐 JG-07 楼板混凝土强度等级的导出和 CLI 支持。导出绑定结构层材料及其显式等级、分级依据和来源。复跑复用保护层的配对验收与更新记录。dgsh 旧包的 21 个结构板均缺此等级字段。合成双板按 C30 下限验证 C30 通过、C25 不通过，更新验收与独立参考一致。73 项工程测试、CLI ESM 与声明、Revit 2026 编译通过。真实 RVT 上的材料参数和新版导出仍待验收。 [命令行说明](../cli/src/engineering/README.md#jg-07-楼板混凝土强度等级)

2026-12-08，强度等级核查扩展到梁、柱、结构墙。梁柱采用实例结构材料标识，墙与楼板采用结构材料层。合成四类构件使用相同短 ID 实跑，板、柱和墙的 C30 达到合成下限，梁的 C25 低于下限，四条配对与独立参考一致。旧 dgsh 包可见 21 个结构板观测，尚无梁、柱或结构墙观测。74 项工程测试、CLI ESM 与类型声明、Revit 2026 插件编译通过。实模重导出未执行。 [命令行说明](../cli/src/engineering/README.md#jg-07-梁板柱墙混凝土强度等级)

2026-12-08，保护层设计设置从楼板扩展到梁、结构柱和结构墙。墙按外侧、内侧和其他面绑定，板梁柱按顶面、底面和其他面绑定。实模测试发现梁 CSV 的源标识此前未进入工程证据采集名单，已补齐梁的保护层和混凝土等级观测入口。楼板原字段兼容。Revit 2026 插件和测试程序集编译通过，Snowdon 结构样例另在内存加入测试梁后，逐类逐面比对 Revit 参数、保护层类型标识及毫米值，宿主集成测试 1 项通过。样例未保存。 [导出说明](../revit-addin/README.md#工程证据导出)

## D-16 门防火属性与阶段房间关联

2026-12-08，门观测新增耐火等级原文、自闭配置、实例与类型冲突标志，按 Revit 阶段输出门两侧的房间引用。绑定采用同包的房间目录、表和 ID。无房间或无法绑定的侧保留诊断。Revit 2026 编译通过，Snowdon 建筑样例验证了耐火等级原值、自闭的是与否、分阶段房间绑定和关闭房间导出后的状态。用 dgsh 模型副本单独导出，379 扇门均带新增观测，105 扇有耐火等级原文，均无自闭配置，758 个门侧均未取得 Revit 房间。两个宿主集成测试、74 项 CLI 工程测试和证据 YAML 解析通过。GG-12、FH-18 判定和防火窗证据仍待接入。 [导出说明](../revit-addin/README.md#工程证据导出)

2026-12-09，修复 Revit 导出缺少连接件短 ID 前缀导致的异常。连接件采用 `cn-*` 短 ID，使用同包对应宿主的目录。Revit 2026 使用本地项目模型副本执行全类别、网格及短 ID 写回选项的集成测试，导出包含 30 条连接件记录，编号及同目录宿主引用校验通过。模型副本关闭时未保存。

## IFC 与 Revit 工程证据契约对齐

2026-12-09，IFC 转换新增与项目元数据同版本的工程证据包。楼层、房间、门窗及结构对象按目录、表和 ID 绑定观测，保留 IFC 文件内实体编号与可用 GlobalId。IfcSpace 可用轮廓同时写入楼层与独立源轮廓，常规墙体重算可独立开展。门保留明示的防火属性和空间边界原始引用，窗保留防火等级和宿主定位，结构对象保留材料引用及可读分层。数值、空间用途与量测口径仍需复核。合成 IFC 覆盖轮廓、防火属性的显式否值、实例与类型冲突及显式空间关联。

使用 IFC4X3 项目文件运行前后两版，新增 15,426 条工程观测，既有 224 份构件和几何文件逐字节一致。两版均为 0 项结构校验问题、3,555 项已有几何及机电警告。此文件没有 IfcSpace，门窗 Common 属性集中没有防火等级和自闭原值。Revit 阶段门侧、结构保护层、楼板实体结构面及实际净高仍需单独来源或规则适配。 [转换说明](../cli/README.md#bimdown-import-ifc-fileifc-outdir)
=======
>>>>>>> 16f875b927643fca24c6328ef195a99cbeee3650

## PAL 编译的项目量测覆盖摘要

2026-12-09，网页核查和 `engineering-capabilities` CLI 共用 BIMDown 能力摘要。按已支持的读取和差值配方统计对象数、复核输入、缺项、冲突及楼板原始实体面。扫描同时绑定工程版本与输入摘要。PAL 网关只转发配方标识、证据状态及计数，实际规则适用性和对象指纹由本地 C2 校验。现阶段摘要为全项目汇总。

JG-03 合成测试覆盖直接量测、同基准高程对、原始实体面、基准冲突及证据版本过期。模拟模型网关验证了摘要转发、已启用厚度工具复用与非法摘要拒绝。CLI 构建产物验证目录与 ZIP 摘要一致。CLI 及网页生产构建通过，CLI 320 项测试通过，相关网页与网关 209 项测试通过、6 项跳过。本机 Ollama 接口未连通，真实模型选型对照待验证。 [命令说明](../cli/src/engineering/README.md#共用对象目录和执行前诊断)

## 宗地级共有分摊

2026-12-10，CLI 和网页共用跨幢共有试算及回填对账。输入绑定同宗地已复算的单幢包和模型版本，按每处共有部位的审核权数分配到物理幢，按百分位核对守恒，并输出逐幢应转入和实际回填差额。三个合成单幢包实跑，10.01 m² 仅分至两个受益幢，分别为 5.01 和 5.00 m²，回填差额为零。81 项 CLI 面积测试、CLI 构建及网页生产构建通过。逐户自动回填及真实宗地复核待开发和验证。 [网页操作](../web/area/README.md#宗地级共有分摊)

2026-12-10，已对账的宗地报告携带可复算输入。单幢证据可按部位确认受益户，复算并核对转入后按采用套内面积分至户。网页及调查报告分列本幢共有和跨幢转入，保持本幢物理总量的独立对账。含转入结果的单幢包不能回作宗地分摊基线。合成实跑 5.01 m² 分为 3.01、2.00 m²，另外两户为零，单幢 ZIP 离线复算匹配。81 项 CLI 面积测试、CLI 与网页构建通过。真实项目受益户及分摊依据仍待复核。 [网页操作](../web/area/README.md#宗地级共有分摊)

## JG-03 小区模型取证预检

2026-12-10，从原工作簿「强条规则表」F40:K40 选取普通非悬挑现浇实心楼板分支，编译未审核的结构层厚度规则候选，保留 100 mm 引值及注册差值工具。只读核对三份小区导出，4,321 条结构板 CSV 与观测逐条绑定。1,828 项可预填高程候选，2,493 项顶底投影未通过匹配，逐板适用性和复核高程均缺，未对真实构件出合规结论。网页与离线复查共用同一候选诊断，可区分分层、平面匹配、厚度等缺口。结构层厚度合成用例复现 0.100 m。 [操作说明](../web/area/README.md#jt-03--jg-03-注册量测工具复核)

2026-12-10，Revit 2026 补导 JG-03 同测点候选。仅从恒厚单结构层的水平顶底面中选取同 XY，检验线段连续位于单一实体内，保存米制高程、采样点和模型基准。三份新场模型副本补导 1,747、1,742、832 项，宿主逐点比对原生面通过。12 与原包源版本及逐板面一致，补入完整项目副本，新覆盖旧版的 980 项投影问题。34 和 56 的源文件保存次数各新增一次，单独输出当前源版本的结构板核查包。Revit 插件编译部署及 10 项网页复核测试、网页生产构建通过。所有样本均为待复核观测。 [导出说明](../revit-addin/README.md#工程证据导出)

## JT-12 小区取证预检与 Revit 净宽补导

2026-12-10，依据原工作簿 F22:K22 编译四类门有效通行净宽规则候选，保留原文引值、分档和注册工具，待项目审核。逐门绑定 12、34、56 共 3,468 条门观测，其中 631 条有名义宽度，已复核有效净宽、用途及可引用的 Revit 房间侧均为零。补导通道读取 Revit 门实例的长度、开启角、测线和来源共享参数，网页按同一实例带入待复核值。建筑样例内存测试验证 0.865 m、90° 及测线和来源，未填写的门保留缺项。Revit 宿主测试、8 项网页定向测试及网页生产构建通过。 [操作说明](../web/area/README.md#jt-08-跨层投影与-jt-12-门净宽)

## JT-11 小区外窗取证预检与 Revit 窗台净高补导

2026-12-10，从原工作簿 F21:K21 编译待审核外窗防护规则候选。12、34、56 的 3,327 条窗记录均带原始窗台参数，其中 919 条低于工作簿候选限值，缺逐窗适用性、复核净高和同部位防护证据。本轮新增 Revit 窗实例共享参数补导，并按窗型约束完成地面或可踏面起算口径，网页预填仍需复核。Revit 2026 在 12 副本内验证显式零值、可踏面、部位和源记录，样例量测关闭时未保存。网页 12 项定向测试通过、3 项需外部输入的回放跳过，生产构建通过。 [操作说明](../web/area/README.md#jt-11-外窗窗台与防护)

## JT-01 小区建筑标高配对

2026-12-10，从原工作簿 F11:K11 编译 3.000 m 的建筑层高候选。模型中的 A-F 与 S-F 标高混排，原按紧邻标高提示曾指向结构标高。增加连续 A-F 编号配对，同区间显式 S 标高可跳过，夹层、重号及未分类中间标高仍待逐层复核。12、34、56 各取得 16 组 2.80 m 的候选差，48 组均替换原紧邻标高候选。真实项目未保存适用性及量测复核。 [网页操作](../web/area/README.md#jt-01-建筑层高项目复核)

## JT-02 小区房间净高取证

2026-12-10，依据工作簿 F12:K12 和 GB 55038-2025 第 4.1.2 条离线编译普通卧室与起居室规则候选，保留 2.60 m、2.20 m 和 1/3 的组合限值，坡屋顶转入专门条款。候选待审核。12、34 的房间表分别有 20、30 条记录，集中在 lv-2，均无有效轮廓或正面积，名称未识别出卧室或起居室。56 导出统计显示无宿主房间。三份导出均缺逐房间净高分析及适用性。

Revit 2026 从房间实例共享参数导出已完成的净高分析候选，保留最低净高、使用面积、低净高面积与阈值、共同边界和来源。网页只允许按当前规则阈值和同一房间预填，复核保存后参与计算。Revit 宿主合成集成测试通过，验证有效零面积、米制换算、来源和审核隔离。已核对部署 DLL 与受测 DLL 一致。CLI 和网页各 5 项定向测试通过，网页生产构建通过。真实项目需补齐房间及分析证据后重导复核。 [Revit 参数与操作](../revit-addin/README.md#工程证据导出)

## GG-12 防火门证据预检

2026-12-14，将 D-16 的 Revit 门属性与 IFC 门属性、空间边界接入 `engineering-door-fire-preflight`。逐门返回耐火等级、自闭和相邻空间缺项、冲突及版本诊断。同版唯一观测保留原值与定位，显式自闭否值不会计作缺项。已定位的原始观测仍待复核项目阶段、空间用途及条款适用性。合成 CLI 实跑目录与 ZIP 报告一致，CLI ESM 与类型声明及全量 326 项测试通过。真实工程应用、GG-12 执行判定与网页入口仍待接入和验证。 [命令与输出](../cli/src/engineering/README.md#gg-12-防火门证据预检)

2026-12-14，网页模型核查增加独立的 GG-12 预检入口。浏览器和 CLI 共用 C2 诊断器，支持楼层筛选、分页、平面定位和下载完整报告。打开其他项目或所读文件发生变化后，旧快照退出当前视图。新增异步读取与并发修改拦截回归，全量 CLI 327 项测试及 CLI、网页生产构建通过。Chrome 验收使用两层 23 扇门的合成 ZIP，验证显式自闭否值、分页、楼层筛选、完整 JSON 下载及跨层定位。条款适用性和实际防火性能仍须复核。 [网页操作](../web/area/README.md#模型核查)

2026-12-14，GG-12 CLI 接入项目审核的设计配置判定。冻结规则保留原文位置、版次、等级依据、明确认可和不满足的范围及自闭要求。逐门复核绑定模型快照、规则版本与作用域，并记录阶段、空间用途和来源。原始观测冲突或采用值与其不一致时要求给出复核采用依据。合成目录与 ZIP 的混合结果一致，覆盖通过、不通过和无法判断，全通过样例返回 0。CLI ESM 与类型声明构建、全量 330 项测试通过。当前验证的是设计配置，真实项目采用依据、实物性能和网页执行入口待复核或接入。 [命令与复核字段](../cli/src/engineering/README.md#gg-12-已复核的防火门设计配置核查)

2026-12-14，网页模型核查增加独立的 GG-12 设计配置核查入口。读入冻结规则和逐门复核 JSON 后，重新获取当前 BIMDown 快照，使用 CLI 共用的判定器。支持按状态筛选、平面定位和下载同格式报告。Chrome 使用两层 23 扇门的合成 ZIP，下载报告与 CLI 逐项一致，得到 1 通过、1 不通过、21 无法判断。另验证跨层定位、替换输入后隐藏旧报告、过期复核保留待核及拒绝非法 JSON。CLI 与网页生产构建、330 项 CLI 测试通过。工程项目的真实依据与实物性能仍待复核。 [网页操作](../web/area/README.md#模型核查)

2026-12-14，GG-12 网页新增逐门复核表单。载入已审核规则，按当前工程快照及楼层、表、门编号记录适用性、耐火等级、自闭、来源和冲突处理依据。页面可直接执行，亦可下载 CLI 复用的 JSON。源模型快照或规则变化后须重做绑定，旧包保留原版本。Chrome 在两层 23 扇合成门中录入 3 条，验证跨层同号独立、自闭显式否、人工排除及旧版导出。下载复核包经 CLI 实跑与网页完整报告一致，结果为 1 通过、1 不通过、1 不适用和 20 无法判断。既有 JSON 导入回归、CLI 与网页生产构建、330 项 CLI 测试通过。页面录入需下载留存，真实项目适用性与实物防火性能尚未验收。 [网页操作](../web/area/README.md#模型核查)

2026-12-14，GG-12 网页支持把既有逐门复核包重新载入表单续审，并将同版包合并到本页。按模型指纹、冻结规则版本和逐门作用域核对。相同记录跳过，冲突保留本页记录，缺失或重复对象可定位。合并前保留表单未保存修改。Chrome 使用两层 23 扇合成门验证回填显式自闭否及人工排除、混合包合并、旧版拦截和重新核查。合并后的 4 条复核分别得到 2 通过、1 不通过和 1 不适用，其余 19 扇无法判断，浏览器与 CLI 完整报告一致。CLI 与网页生产构建及全量 331 项 CLI 测试通过。 [网页操作](../web/area/README.md#模型核查)

2026-12-14，GG-12 逐门复核可写入项目级 `door_fire_reviews.json`。重开后选同版冻结规则可回填当前快照的复核记录。保存期间复查模型指纹和复核文件，保留其他版本。CLI 可省略外部复核包并读取项目内同版记录。Chrome 用合成项目保存 4 条复核、导出并重开 ZIP，复跑得到 2 通过、1 不通过、1 不适用、19 无法判断。导出 ZIP、其解压目录和浏览器的完整报告一致。CLI、网页生产构建及全量 333 项 CLI 测试通过。真实项目的条款适用性与实物性能仍待工程复核。 [网页操作](../web/area/README.md#模型核查)

2026-12-14，GG-12 接入离线复算。项目核查可导出实际读取的文本和显式缺失项、冻结规则、采用的逐门复核与原报告摘要。复算复用当前判定器，只使用包内快照并校验所用文件清单、模型指纹和报告指纹。Chrome 在另一个合成项目中成功复算 23 扇门的原报告，改动复核内容后摘要校验拒绝。网页和 CLI 生成的复算包及重算报告逐项一致。CLI 与网页构建、336 项 CLI 测试通过。当前验证覆盖合成设计配置和报告可复现性。 [复算命令](../cli/src/engineering/README.md#gg-12-离线复算)

2026-12-14，GG-12 新增两版复算对比。两包均通过离线复算后才逐门配对。模型换版时，作用域键相同的门还须匹配两版唯一的 Revit UniqueId 或 IFC GlobalId，身份待核项不计入判定变化。报告分别记录判定、诊断、分项检查、复核记录、原始观测、新增和移除。合成回归覆盖仅复核来源变化、同短号异对象、缺稳定标识和快照异常。Chrome 与 CLI 对比 23 扇合成门，均定位到 1 扇由不通过转为通过，完整报告一致，并拒绝无效更新包。CLI 与网页构建及全量 339 项 CLI 测试通过。 [命令说明](../cli/src/engineering/README.md#gg-12-两版复算对比)

2026-12-14，GG-12 两版复算接入 `engineering-update door-fire-review`。验收固定模型及规则，只接受目标门复核的变更，逐门对照独立参考，并核对其他评估结果和复核记录保持一致。接受或拒绝写入共用更新台账，可接续已有台账。回退目标由基线复算包指纹、模型及报告版本定位。合成 23 门实跑确认目标门从无法判断变为不通过时仍可按同一独立参考验收，故意改为相反参考时记录拒绝，随后按基线指纹登记回退。网页与 CLI 对比报告继续一致。CLI 与网页构建及全量 342 项 CLI 测试通过。真实工程补证及发布仍由项目审核。 [验收与台账命令](../cli/src/engineering/README.md#gg-12-补证验收与台账)


## 工程量清单提取与扣减核算（QTO / BOQ）

2026-12-14，新增 `cli/src/qto/` 与 `web/qto/`，按 C1 / C2 / C3 架构落地工程量提取、洞口扣减、守恒校验、版本/口径 Diff、离线复算包与本地 BimEditor 侧栏交互。

- **已实现（CLI 与纯计算核）**：
  - S1 适配（`cli/src/qto/model-adapter.ts`）读取 BIMDown 目录/ZIP 的建筑、结构、空间与机电表，保留 `scope/table/id` 作用域及 `observed / derived / confirmed` 来源，缺字段不静默补默认值。
  - C1 规则与条款转译（`rule-schema.ts`、`clause-compiler.ts`）支持 `qto-rule-set/v1` 校验、审核门禁、互斥组、材质/标号/管径分档及中文条款候选生成与歧义标注。
  - C2 执行前诊断（`diagnose.ts`）复用 `engineering/feasibility.ts` 九态与 Worklist，拦截未审核规则、缺尺寸/标号/密度、孤立/超界/重叠洞口、未归类构件、互斥双命中、`top_attach_id` 及冗余房间。
  - S2 纯计算核覆盖墙体 2D 洞口扣减与矩形精确并集、楼板与跨层竖井 JSTS 2D 裁剪并集、柱/梁（`cut_length`）/钢重/门窗、房间装饰（地面/天棚/踢脚线/内墙面）以及机电（管线延长米/风管展开面积/保温体积/设备计数）。
  - C3 守恒门禁、证据图、对比与离线复算（`conservation.ts`、`execute.ts`、`diff.ts`、`replay.ts`），已在 `cli/src/index.ts` 注册 `qto-diagnose`、`qto-run`、`qto-diff`、`qto-replay`。
- **已实现（Web 侧栏）**：
  - `web/qto/QtoPanel.tsx` 与 `web/qto/qto-browser-adapter.ts` 接入 `AreaWorkspace.tsx` 顶部「工程量清单」入口、底部问答「打开工程量清单」命令及首页「打开工程量清单样例」入口，支持 C1 条款转译审核、C2 诊断与画布定位、BOQ 下钻定位、JSON/CSV/Markdown/离线复算包导出及基线 Diff 对比。
- **验证与限制**：
  - CLI 构建（ESM/DTS）、`cli/src/qto/qto.test.ts`（11 项）、`qto-run --replay-bundle` → `qto-replay` 离线闭环、`web/qto/qto-browser.test.ts`（2 项）及本地 BimEditor `tsc -b && vite build` 均通过。
  - 内置 `sample_data/qto-example/qto-rules.json` 与 `DEFAULT_WEB_QTO_RULES` 为合成验证口径，不代表对法定清单或地方定额条文效力的确认；复杂三维斜交实体布尔扣减、斜顶附着墙裁剪及真实项目浏览器端到端核验仍待后续扩展。

## 算量取证与跨层构件对账

2026-12-14，D-19 至 D-23 已接入 Revit 2026、IFC 转换及 CLI 和网页共用的算量快照。支持原生量与推导量对账、按公式匹配装修做法、按内外墙和施工段分项、实体管件计数、双侧房间门窗扣减。跨层构件保留全局对象引用，楼层汇总归入底层。IFC 的 JT-02、JT-11、JT-12 实例量测候选需按源对象复核。 [字段及操作](../cli/src/qto/README.md#revit-与-ifc-取量)

新场 1、2 号楼的 Revit 局部表导出提取 11,087 条原生体积和 10,197 条面积，IFC 转换取得 13,165 条原生体积和 9,669 条面积。原生体积全部绑定并通过部分执行的汇总守恒验证。两次表范围不同，Revit 本次测试范围未含梁和机电附件。IFC 源中 68 面墙、2 块板和 32 个管件因几何不足跳过，构建报告 3,555 项警告。Revit 的 20 个房间缺装修值，IFC 本次无可用房间。两侧装修扣减和施工段分项以合成数据验证。真实项目的装修、施工段、机电连接做法及项目计量口径仍需独立核对。

CLI 打包及声明生成、网页生产构建、Revit 构建、Revit 宿主按板比对与新场副本导出通过。33 项算量和 IFC 测试通过。另行运行全库 TypeScript 检查时，面积和工程核查原有测试文件仍有类型错误。


## BIM 领域双视图数据与基座零样本试跑

2026-12-16，新增 `bim-dataset` CLI。统一任务清单收录 JT-11 28 道、GG-12 8 道和 JG-03 5 道合成任务。生成 Text-QA、Text-QRA 和 PAL-QRA 各 41 条，共用对象作用域、项目组和版本。生成时以冻结标注或手算参考逐项对照现有确定性引擎。评测只向模型发送当前任务输入，保留模型原始回复及逐项判分。

本机 Ollama 0.40.22 的 `gemma4:12b` 在固定 15 道子集上完成 30 次零样本调用。Text-QRA 格式合格 15/15，结论正确 5/15，9 道缺证项中有 3 次误判为通过。PAL-QRA 格式合格 8/15，结论正确 3/15，6 道可执行题中首工具正确 4/6，完整计划正确 1/15。7 条格式不合格的 PAL 回复均在工具输入中将端口映射写成列表或将绑定值写成数值，其中 5 条在缺证题给出了不通过。按原始回复检查，缺证题的无依据判定为 Text-QRA 7/9、PAL-QRA 8/9。报告的结构化结论指标按通过格式校验的候选计分，分母包含格式错误。两种视图均未接入模型候选的真实工程执行。

CLI ESM 与类型声明构建通过，81 个 Vitest 文件的 358 项测试通过。工作区额外执行的 `tsc --noEmit` 仍有现有测试文件的类型错误。更多基座、完整合成集上的运行及独立授权项目留出评估待开展。 [复现与指标说明](../cli/src/bim-dataset/README.md)


## BIM 领域模型 RSI 第一轮

2026-12-16，从冻结的 Gemma 试跑报告生成 12 组工具计划对比、5 组同对象单字段证据对比，并关联 11 条失败记录。计划对比采用已有引擎核对的参考计划，分别构造一个输入映射形状错误或一个证据绑定错误的拒绝项。证据对比覆盖 JT-11 与 GG-12 的过期证据，以及 JG-03 的底面标高缺失、测点基准冲突和旧版适用性。开发配对保留原始任务来源，与后续独立留出隔离。

在冻结 15 道 PAL-QRA 任务上，固定 `gemma4:12b` 权重摘要、Ollama 版本、提示及推理参数，仅改变响应 schema。格式合格由 8/15 升至 15/15，结论正确由 3/15 升至 4/15，可执行题正确覆盖由 3/6 升至 4/6。原始回复在缺证题上的无依据判定仍为 8/9、误放行为 2/9，完整工具计划仍为 1/15。JG-03 的等限和低于限值两题在基线中正确输出 `derivable`，在结构化条件下均退化为 `ready`。本轮触发回归门槛，保留实验输出及旧格式回退目标，默认输出格式未切换。此次为输出约束消融，未进行权重训练，独立留出集仍待完成。 [协议和复现命令](../cli/src/bim-dataset/README.md#rsi-第一轮)


## 阶段 2：IFC 接入共用关系图与空间几何投影

2026-12-16，`bim-dataset project` 接入 IFC 导出适配（`cli/src/bim-dataset/ifc-project.ts`），与 Revit 增强导出共用 `graph.jsonl`、`spatial.jsonl`、`geometry.jsonl`、`candidates.jsonl` 及 `manifest.json`（清单增加 `source: "revit-host" | "ifc-import"` 区分来源）。`ifc-import/engineering-evidence.ts` 同步补充基于物理 `IfcRelSpaceBoundary` 的房间-墙边界引用（`boundaryIfcExpressIds`）。

- IFC 路径自动校验 `engineering_revision`、`planarFrame: "ifc-import-xy"` 及 CSV 存在性与唯一性，跳过合成机电节点，将对象、类型、宿主与楼层映射为局部 `E#` 编号并隔离 `expressId` / `globalId` / 名称 / 作用域；冲突 `expressId` 不猜测关系目标。
- 复用共享图生成器输出 `relation`、`two-hop`、`count`、`filtered-count`、`attribute` 及米到毫米 `conversion` 候选（保留显式零值，缺值记为 `absent` 不补零）；空间拓扑基于 `IfcRelSpaceBoundary` 生成无阶段（`unphased`）门邻接边、`boundary-count`、`neighbor-count`、`room-chain` 与显式缺失状态码（`no-space-boundary`、`not-exported`、`outside-context`）。
- 几何计算扩展为双口径配置（`revit-room-finish-xy@1` 与 `ifc-space-footprint-xy@1`），读取 `underlays/ifc/<scope>/space.geojson`，支持孔洞扣减、跨层投影求交与高低标高比较，`scripts/check-dataset-geometry.mjs` 同步支持两类口径独立复算。
- 验证：新增 `cli/src/bim-dataset/ifc-project.test.ts` 覆盖目录与 ZIP 同构、m/mm 单位、孔洞与跨层投影、同号跨层作用域、单字段证据扰动（过期版本、错误坐标系、缺标高、等标高、缺轮廓路径、边界口径错配、未绑定门侧、冲突 `expressId`）以及 `web-ifc` `importIfc` → `buildProjectCandidates` → `check-dataset-geometry.mjs` 端到端闭环。CLI ESM 与类型声明构建通过，6 个测试文件 36 项测试通过。真实授权 IFC/RVT 项目验收及跨楼栋/阶段适用性仍待开展。 [使用说明](../cli/src/bim-dataset/README.md#ifc-导出接入共用关系图source-ifc-import)


## 阶段 2 补齐：跨楼栋/阶段适用性与项目级切分打包

2026-12-16，补齐阶段 2 的跨楼栋/阶段适用性阻断及面向阶段 3 的项目级切分、计算轨迹与脱敏审计打包流水线。

- **跨楼栋与阶段适用性**：`ifc-import/engineering-evidence.ts` 沿 `IfcRelAggregates` 为楼层补充 `buildingIfcObject` 及多楼栋合并冲突标记 `buildingAmbiguous`。`geometry.ts` 在跨层投影扫掠中新增 `different-buildings`、`ambiguous-building` 与 `different-phases` 诊断，阻断不同楼栋、归属不明或不同施工阶段房间之间的投影与高低标高推断。
- **计算轨迹与冻结打包**：新增 `cli/src/bim-dataset/package.ts` 与 CLI `bim-dataset package`（并导出 `packageProjectDataset`、`buildCandidateTrace`）。支持混合读取 Revit 与 IFC 审核目录，强制校验项目组训练授权（未授权默认阻断，`--allow-pending` 仅限输出 `dev-unapproved`），按 `projectGroup` 哈希确定性隔离切分与组内去重，为全部 14 类候选生成逐步计算轨迹（含轮廓外环/孔洞面积复算校验），并在输出前执行路径、源文件后缀、UUID 及自定义禁用词脱敏审计。
- **验证**：新增 `cli/src/bim-dataset/package.test.ts` 并扩充 `geometry.test.ts`、`ifc-project.test.ts`。CLI ESM/DTS 构建通过，7 个测试文件 40 项测试全部通过。真实授权项目的正式验收与权重微调/偏好优化仍待后续开展。 [使用说明](../cli/src/bim-dataset/README.md#计算轨迹项目级切分与冻结打包)


## 阶段 3：C3 注册工具执行、可验证奖励、偏好对与冻结留出评测

2026-12-16，完成阶段 3 核心 CLI 基础设施：将项目候选打包升级为三视图 SFT + 偏好对 + RLVR 冻结包（manifest v2），并接入基于 C3 门禁与可验证奖励的独立留出评测命令 `bim-dataset evaluate-project`。

- **C3 注册工具与受控执行**（`cli/src/bim-dataset/pal-tools.ts`）：注册 `bim-project-tools@1`（当前 17 个纯函数工具；阶段 3 交付时为 13 个，后新增 `read_quantity@1`、`read_text@1`、`read_link_status@1` 与 `vector_length_m@1`），以 RFC 6901 JSON Pointer（拒绝原型链键）绑定局部证据，按 `C3-03`（未注册工具/版本）、`C3-04`（端口与类型/参数校验）、`C3-06`（计划结构）与 `C3-07`（执行后异常）门禁校验并生成 `executionDigest`。不执行任何模型生成的自由代码。
- **可验证奖励与受控偏好对**（`cli/src/bim-dataset/project-reward.ts`、`cli/src/bim-dataset/preference.ts`）：实现 `bim-project-reward@1`（正确 `1`、缺证误绑定 `-1`、格式失败 `-0.5`、其余 `0`；`pal-qra` 仅采纳通过门禁的工具执行结果）。基于单点受控扰动（单位混淆、漏扣孔洞、低层面积冒充交集、单条件过滤、一跳截断、缺证推断室外、错误证据指针、未注册工具版本等）生成经奖励复核的 `text-qra` 与 `pal-qra` 偏好对。
- **打包升级与独立留出评测**（`cli/src/bim-dataset/package.ts`、`cli/src/bim-dataset/project-evaluate.ts`、`cli/src/bim-dataset/command.ts`）：`bim-dataset package` 同步输出 `text-qa` / `text-qra` / `pal-qra`、`preference` 与 `rlvr` JSONL 及每文件 SHA-256 摘要；`bim-dataset evaluate-project` 拒绝加载 `train` 集、加载前复核文件摘要与参考计划执行，输出按视图/题型/来源分层的定位、数值、缺证误绑定、可计算弃答、格式失败、平均奖励及 C3 门禁拒批统计。
- **验证**：新增 `cli/src/bim-dataset/phase3.test.ts`，覆盖全部 14 类参考计划复算、四类 C3 门禁拒批、奖励与偏好对校验、冻结包防篡改与 `train` 集拒绝、模拟模型端到端评测。CLI ESM/DTS 构建通过，8 个测试文件 44 项测试全部通过。真实授权项目的独立人工标注/裁决、本机 Ollama 大规模实跑及权重微调/RLVR 训练仍待开展。 [使用说明](../cli/src/bim-dataset/README.md#计算轨迹项目级切分与冻结打包manifest-v2)


## 阶段 4：图模对齐、跨版本变更对与受控操作沙盒

2026-12-16，完成阶段 4 核心 CLI 基础设施：SVG 平面视图对象对齐、跨版本变更对（含复制重建识别与影响分析）以及隔离沙盒操作回放与回滚验证。

- **图模对齐**（`cli/src/bim-dataset/view-alignment.ts`，`bim-dataset view-align`）：复用 `renderLevel` 渲染 SVG，解析 `viewBox` 与 `scale(1,-1)` 坐标变换，将可见图元对齐至 GeoJSON 对象并输出去标识局部米制包围盒、像素包围盒与归一化包围盒；按绘制顺序检测像素重叠并标记 `needsOcclusionReview`，生成 `view-locate` / `view-count` / `view-overlap` 候选，清单标记 `pending-human-spot-check`。
- **跨版本变更对**（`cli/src/bim-dataset/change-pairs.ts`，`bim-dataset diff-revisions`）：支持 Revit 增强导出与 IFC 工程证据双源（目录/ZIP），按稳定源标识匹配对象，区分 `added`、`deleted`、`modified` 与同作用域同短号但不同稳定标识的 `recreated`（复制重建）；记录字段变更与受影响宿主子构件（`impactedChildren`），变更原因仅引用显式传入的变更日志或人工标注（缺省为 `unrecorded`）。
- **智能体受控操作沙盒**（`cli/src/bim-dataset/agent-sandbox.ts`，`bim-dataset sandbox-replay`）：在不修改原始目录的前提下于临时副本中回放白名单操作（`update-param` / `add-row` / `delete-row`），强制校验表白名单、路径安全、前置值（`expectedBefore`）、宿主依赖保护（未授权级联时拒绝删除仍有门窗引用的墙）与后置不变量，自动回滚并核验逐文件 SHA-256 还原（`rollbackVerified`）。
- **验证**：新增 `cli/src/bim-dataset/phase4.test.ts` 覆盖 SVG 对齐与遮挡标记、跨版本四类变更与影响分析、沙盒执行/拒批/回滚验证。CLI ESM/DTS 构建通过，9 个测试文件 47 项测试全部通过。真实项目图模人工抽检、完整变更记录接入与多模态视觉模型实跑仍待开展。 [使用说明](../cli/src/bim-dataset/README.md#阶段-4图模对齐跨版本变更对与受控操作沙盒)


## 41 道全量合成冻结集零样本基线（gemma4:12b）

2026-12-16，使用本机 Ollama `0.40.22` 的 `gemma4:12b`（摘要 `c7597fc90b86`，JSON 模式）在完整 41 道合成任务（JT-11 28 道、GG-12 8 道、JG-03 5 道，SHA-256 `cdf5e3b0...`）上完成 82 次独立零样本调用（0 次请求错误，耗时 10 分 37 秒）。

- **Text-QRA（41 题）**：格式合格 41/41，对象定位 41/41，结论正确 17/41（41.5%），可执行题正确 6/8（75.0%），数值容差内正确 5/6（83.3%），可执行弃答 0/8；但 31 道缺证题中误放行 12/31（38.7%）、无依据断言 19/31（61.3%），应判不通过题误放行 1/4。
- **PAL-QRA（41 题，JSON 模式）**：格式合格 14/41（34.1%，27 条格式失败，其中 JT-11 占 24/28），结论正确 5/41（12.2%），可执行题正确 3/8（37.5%），首工具正确 4/8（50.0%），完整计划精确匹配 4/41（9.8%），C2 状态正确 7/41（17.1%）；按原始回复统计，31 道缺证题的原始误放行为 4/31（12.9%）、原始无依据断言为 14/31（45.2%），显著低于 Text-QRA。报告保存在本地 `.data/bim-dataset/synthetic-v1/gemma4-12b-full-zero-shot.json`（未入库）。


## 41 道全量 PAL 结构化 Schema 消融（gemma4:12b）

2026-12-16，在相同 41 道冻结集、模型摘要（`c7597fc90b86`）与推理配置下，运行 `--views pal-qra --structured-pal`（耗时 6 分 3 秒，0 次请求错误，报告保存于本地 `.data/bim-dataset/synthetic-v1/gemma4-12b-full-pal-schema.json`）。注：`rsi compare` 命令限定 15 题 `--pilot` 集合，全量 41 题按相同口径逐题核对。

- **改善项**：格式合格 `14/41 → 41/41`（100%），结论正确 `5/41 → 13/41`（31.7%），可执行题正确 `3/8 → 5/8`（62.5%），数值正确 `0/6 → 4/6`（66.7%），首工具正确 `4/8 → 7/8`（87.5%），C2 状态正确 `7/41 → 10/41`，原因正确 `6/41 → 11/41`。
- **局限与回归**：完整计划精确匹配仍为 `4/41`（9.8%）；31 道缺证题原始误放行保持 `4/31`（12.9%），但原始无依据断言由 `14/31` 升至 `21/31`（67.7%，多为缺证直接判 `fail`）；且 JG-03 等限与低于限值两题的 C2 状态再次出现 `derivable → ready` 退化，确认仅靠输出 schema 约束不能替代后训练。
