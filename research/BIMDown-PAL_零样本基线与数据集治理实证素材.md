# BIMDown-PAL 零样本基线评测、失败归因与数据治理实证素材

> 论文配套实证素材 · 2026 年 12 月 18 日 · 对应主稿 [BIMDown-PAL_数据集与可验证核查论文草稿.md](BIMDown-PAL_数据集与可验证核查论文草稿.md)  
> 适用章节：第 3 节（方法与数据治理）、第 4 节（实验设计与基线结果）、第 5 节（失败归因与讨论）

---

## 1. 实验环境与可复现性配置

本轮零样本评测与离线归因全部在本地离线环境（macOS ARM64）执行，未调用任何外部云端 API，所有输入快照、提示摘要与模型响应均已落盘冻结：

| 配置项 | 取值 / 说明 |
|---|---|
| 推理服务 | 本机 Ollama `0.40.22`（`mlx` runner，`http://127.0.0.1:11434`） |
| 基座模型 | `gemma4:12b`（镜像摘要 `c7597fc90b86aff6965317f37dd5465402284e26382d9b4bf2dfe3ef1491f4b6`，7.7 GB） |
| 采样与上下文 | `temperature = 0`，`seed = 42`，`num_ctx = 4096`，`num_predict = 480`，`think = false` |
| 结构化约束 | `--structured-pal`（`bimdown-pal-schema-v1`，schema SHA-256：`6837c87cbeeab1369ea98bbc421e0a2e342a035f75ea34737f0ac6e1b276e5b0`） |
| 合成基准数据集 | `bimdown-domain-synthetic-pilot-v1`（41 题：JT-11 外窗 28 题、GG-12 防火门 8 题、JG-03 楼板结构层厚度 5 题；dataset SHA-256：`cdf5e3b0e381d49ff2e8b7b2fd79cc43c8ba652d926a54fef865256351c56d81`） |
| 反事实对照集 | `bimdown-counterfactual-v1`（7 对单字段最小扰动 / 10 个去重任务，split = `rsi-development`；pairs SHA-256：`7018d65b2c9c23ebe799a840167eb9cf81f3ad500d52c04303d8f9b3ab507ec8`） |
| 评测协议边界 | 模型仅看到已审核规则、目标对象与结构化证据，看不到参考答案与验证输出；评测仅对候选计划评分，不执行模型提出的任意代码 |

---

## 2. 零样本基线定量对比（表 1）

下表汇总了 `gemma4:12b` 在 41 题全量基准（`text-qra`、`pal-qra` JSON 模式、`pal-qra` 结构化 Schema 模式）及 15 题 Pilot 子集（JT-11 / GG-12 / JG-03 各 5 题）上的分层实测指标：

| 评测配置 | 视图 / 约束 | 请求数 | 格式合格 | 对象定位 | 结论正确 | 可执行正确 | 缺证误放行 (False Pass) | 无依据判定 (Unsupported) | 数值正确 | C2 状态 | 原因码 | 首工具 | 完整计划 (Exact Plan) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 全量 41 题（历史冻结） | `text-qra` (JSON) | 41 | 41/41 (100.0%) | 41/41 (100.0%) | 17/41 (41.5%) | 6/8 (75.0%) | **12/31 (38.7%)** | **19/31 (61.3%)** | 5/6 (83.3%) | — | — | — | — |
| 全量 41 题（历史冻结） | `pal-qra` (JSON) | 41 | 14/41 (34.1%) | 14/41 (34.1%) | 5/41 (12.2%) | 3/8 (37.5%) | 3/31 (9.7%)\* | 6/31 (19.4%)\* | 0/6 (0.0%) | 7/41 (17.1%) | 6/41 (14.6%) | 4/8 (50.0%) | 4/41 (9.8%) |
| 全量 41 题（结构化约束） | `pal-qra` (Schema) | 41 | **41/41 (100.0%)** | **41/41 (100.0%)** | 13/41 (31.7%) | 5/8 (62.5%) | **4/31 (12.9%)** | **21/31 (67.7%)** | 4/6 (66.7%) | 10/41 (24.4%) | 11/41 (26.8%) | 7/8 (87.5%) | 4/41 (9.8%) |
| Pilot 15 题（2026-12-18 复测） | `pal-qra` (Schema) | 15 | **15/15 (100.0%)** | **15/15 (100.0%)** | 4/15 (26.7%) | 4/6 (66.7%) | **2/9 (22.2%)** | **8/9 (88.9%)** | 3/5 (60.0%) | 4/15 (26.7%) | 7/15 (46.7%) | 4/6 (66.7%) | **1/15 (6.7%)** |

> \* 注：JSON 模式下 `pal-qra` 存在 27/41（65.9%）格式失败回复；离线归因器直接检查原始 JSON 中可解析的 `outcome` 后，原始缺证误放行（`raw-false-pass`）为 4/31（12.9%），因此低表面的 `falsePass` 并非阻断能力强，而是大量回复因格式失败未进入结构化计分。

**可直接引用的关键观察**：
1. **结构化输出约束解决“格式壳”，但不解决“工程脑”**：引入 `bimdown-pal-schema-v1` 后，`pal-qra` 的格式合格率由 34.1%（14/41）跃升至 **100.0%（41/41）**，首工具选择率由 50.0%（4/8）提升至 **87.5%（7/8）**，数值正确率由 0.0%（0/6）升至 **66.7%（4/6）**；然而完整计划命中率仍停滞在 **9.8%（4/41）**（Pilot 15 题为 **6.7%，1/15**），C2 诊断状态正确率仅 **24.4%（10/41）**。
2. **纯文本视图（`text-qra`）存在高危“静默误放行”风险**：在 31 道证据不足/过期/口径冲突题上，`text-qra` 直接给出“通过”结论的误放行率高达 **38.7%（12/31）**，给出任意无依据确定性结论（`unsupportedVerdict`）的比例达 **61.3%（19/31）**；即使改用结构化 `pal-qra`，无依据判定仍达 **67.7%（21/31）**（Pilot 为 **88.9%，8/9**）。

---

## 3. 单字段反事实对照评测（表 2）

为检验零样本模型是否真正理解工程证据字段对结论的因果约束（而非依赖表面关键词启发式），本轮在 `gemma4:12b`（`--structured-pal`）上执行了 7 对单字段反事实对照（10 次去重请求，耗时 1m50s）。每对样本严格保证除指定字段外其余证据完全一致：

- **总体指标**：格式合格 `10/10`（100%）、对象定位 `10/10`（100%）、可执行正确 `3/4`（75.0%）、缺证误放行 **`5/6`（83.3%）**、无依据判定 **`6/6`（100.0%）**、完整计划 **`0/10`（0.0%）**。
- **配对因果一致性**：应变化对正确变化 `correctlyChanged = 0/4`、应保持对正确稳定 `correctlyStable = 0/3`、两端完整正确 `completeCorrect = 0/7`。

| # | 规则族 | 单字段扰动 (`field`) | 工程语义对照 | 期望结论变化 | 观测结论变化 | 结论双端正确 | 完整正确 |
|---:|---|---|---|:---:|:---:|:---:|:---:|
| 1 | JT-11 | `evidence.applicability` | 补齐适用性，但仍缺窗台净高 | 否 (`false`) | 否 (`false`) | 否 | 否 |
| 2 | JT-11 | `evidence.sill` | 在适用性基础上补齐窗台净高（900 mm） | 是 (`true`) | 是 (`true`) | 否 | 否 |
| 3 | JT-11 | `evidence.sill.0.value` | 临界值单点微调：900 mm → 899 mm | 是 (`true`) | 否 (`false`) | 否 | 否 |
| 4 | JT-11 | `evidence.sill.0.value` | 临界值单点微调：900 mm → 901 mm | 否 (`false`) | 是 (`true`) | 否 | 否 |
| 5 | JT-11 | `evidenceVersion` | 飘窗恢复过期证据版次（起算面仍冲突） | 否 (`false`) | 否 (`false`) | 否 | 否 |
| 6 | JT-11 | `evidence.sill.0.windowSillBasis` | 飘窗起算面由非可踏面切换为可踏面 | 是 (`true`) | 否 (`false`) | 否 | 否 |
| 7 | GG-12 | `evidenceVersion` | 防火门复核证据由过期版更新为有效版 | 是 (`true`) | 否 (`false`) | 否 | 否 |

**反事实分析结论（可直接用于论文第 5 节）**：
- 模型在“899 / 900 / 901 mm 阈值翻转”（第 3、4 对）、“飘窗起算面语义切换”（第 6 对）与“过期复核版本阻断/解除”（第 7 对）上均未能产生正确的因果响应；尤其在 6 道缺证/过期/起算面不适用题中，模型在 **5/6（83.3%）** 上直接给出错误放行，在 **6/6（100%）** 上输出了无依据确定性结论。
- 这表明：仅靠提示工程与 JSON Schema 约束，通用 12B 开源模型在 BIM 工程证据的**边界敏感性**与**缺证拒答纪律**上远未达到工程可用标准，必须在 C1–C3 确定性门禁的保护下，结合单字段反事实偏好对（DPO）与可验证执行奖励（RLVR）开展领域后训练。

---

## 4. 离线失败归因分布（表 3）

使用 `bim-dataset analyze-failures` 离线重放原始模型响应（不重新请求模型），按错误类别统计标记频次如下（单条回复可命中多个标签）：

| 失败类别 | 全量 `text-qra` (JSON, 41 题) | 全量 `pal-qra` (JSON, 41 题) | 全量 `pal-qra` (Schema, 41 题) | Pilot `pal-qra` (Schema, 15 题) |
|---|---:|---:|---:|---:|
| 被标记回复总数 (`flagged`) | 24 | 39 | 39 | 15 |
| 格式非法 (`invalid-response`) | 0 | 27 | **0** | **0** |
| 完整计划错误 (`plan`) | — | 10 | **37** | **14** |
| C2 状态错判 (`state`) | — | 7 | **31** | **11** |
| 原因码错误 (`reason`) | — | 8 | **30** | **8** |
| 首工具错选 (`first-tool`) | — | 6 | **30** | **10** |
| 结论错误 (`outcome`) | 24 | 9 | 28 | 11 |
| 无依据确定结论 (`unsupported-verdict`) | 19 | 6 | 21 | 8 |
| 原始缺证误放行 (`raw-false-pass`) | **12** | 4 | 4 | 2 |
| 已知不满足却误放行 (`raw-pass-on-fail`) | 1 | 0 | 0 | 0 |
| 数值误差 (`value`) | 1 | 2 | 2 | 2 |

> 注：规则族细分显示，JT-11（多阶段证据与起算面口径冲突，全量 28 题中 24 题属 `indeterminate`）是 `state`（24/28）、`reason`（24/28）与 `unsupported-verdict`（15/28）的主要错误来源；GG-12 与 JG-03 在结构化 PAL 下同样高频出现 `plan` 绑定不完整（分别为 6/8 与 5/5）。

---

## 4.5 冻结项目集 `evaluate-project` 与 C3 执行门禁基线（表 4）

为在端到端工具执行层面检验 `text-qra` 与 `pal-qra`（受 C3 八道门禁保护）的实际差距，本轮基于 `synthetic-ifc --layout --count 1` 生成双层房间与门网络 IFC 合成模型，按 16 种题型各取 1 题构造均衡冻结开发包（`split = dev-unapproved`，16 题 × 2 视图 = 32 请求，0 网络/请求错误，总耗时 4m49s），在 `gemma4:12b` 上运行 `bim-dataset evaluate-project`：

| 视图 | 请求数 | 格式失败 | 总体正确率 | 定位类正确 (4 题) | 数值/几何类正确 (10 题) | 平均奖励 (`bim-project-reward@1`) | C3 执行通过率 | C3 门禁拦截分布 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `text-qra` | 16 | 3/16 (18.8%) | 6/16 (37.5%) | **4/4 (100.0%)** | **0/10 (0.0%)** | 0.281 | — | — |
| `pal-qra` (C3) | 16 | **0/16 (0.0%)** | **10/16 (62.5%)** | 2/4 (50.0%) | **7/10 (70.0%)** | **0.625** | 10/16 (62.5%) | `C3-04`: 6（`C3-03/06/07`: 0） |

**核心实证发现（可直接用于论文第 4/5 节）**：
1. **数值与几何计算从 0% 跃升至 70%**：在 `footprint-area`（轮廓面积）、`projection-area`（跨层投影求交）、`conversion`、`attribute`、`count`、`boundary-count`、`neighbor-count` 等 10 道数值/几何题上，纯文本 `text-qra` 全部错误或格式失败（**0/10**）；接入 C3 受控 PAL 后，`pal-qra` 立即在 **7/10** 上实现精确计算，总体正确率提升 **+25.0 pp**（37.5% → 62.5%），平均奖励由 `0.281` 升至 `0.625`。
2. **C3 门禁通过即 100% 精确，拦截 100% 精准**：所有通过 C3 门禁成功执行的 10 条计划全部给出精确答案（**10/10 = 100%**）；其余 6 条失败题（`two-hop`、`room-chain`、`filtered-count`、`room-components`、`door-distance`、`door-reachable`）均在执行前被 **`C3-04`（端口名或引用指针类型校验）** 精准拦截，未产生任何错误计算放行。
3. **明确后训练靶点**：零样本基座的主要瓶颈高度集中于多端口/图参数工具的 JSON Pointer 端口绑定（导致 `C3-04` 拦截 6/16），这也证明了后续以 `pal-qra` SFT 配合错指针 DPO / RLVR 奖励微调的直接价值。

---

## 5. 数据工程与可验证治理链路的最新实现素材（可直接补充至论文方法与实现节）

除上述零样本评测外，CLI 侧已完成面向多专业实模、跨链接空间推理与后训练交付的离线数据治理闭环（截至 2026-12-18，macOS ARM64 本机回归：CLI 102 个测试文件 **603/603 通过**，其中 `bim-dataset` 22 个测试文件 **247/247 通过**，`tsc --noEmit` **0 错误**，ESM + DTS 构建通过）：

1. **跨链接空间对应的语义分层与证据隔离（V24–V26）**：
   - 在 C1 语义层严格分离四类概念：`point-containment`（v21–v23 离散点位）、`vertical-line-overlap`（v24 固定 XY 竖向直线同轴交段，单位 m）、`solid-volume-overlap`（v25 三维实体布尔交叠，单位 m³）与 `human-confirmed-correspondence`（人工双人裁决对应），禁止由离散点采样或一维交段推算二维面积/三维体积比例。
   - 位置与对象按 `(placementPath, documentId, revision, phaseId, kind, objectId)` 六元组隔离，防止同名房间、同号构件及同一链接多次放置混用。
   - v24 竖向交段候选在进入训练数据时，通过平移不变性减去局部最小端点高程 `z0`，彻底剔除绝对 Z 坐标与原生标识，经注册工具 `vertical_interval_overlap@1` 复算（容差内不确定边界由 `C3-07` 阻断，不输出确定值）。
   - v25 离线校验层实现 8 角点刚性/旋转保守包围盒筛选（显式标出被 3×3 网格漏检的 `bbox-only` 狭长/偏角空间对）、`ft³ -> m³` 单位与体积上下界守恒校验、分母为零时比例强制 `null`、多目标并集覆盖上下界核对（防直接相加越界）及 V23/V24/V25 三层交叉一致性诊断；无独立实体几何时统一标明 `nativeReviewStatus: "pending-independent-geometry-check"`。
2. **双人独立复核、裁决门禁与版本回归对比（V24.6 / V26）**：
   - 提供去标识复核清单（`v26-review-checklist@1`）及 `spatial-review merge | adjudicate | verify` 离线工作流：强制双人审阅人 ID 不同、自动计算一致率与分歧列表、要求分歧与诊断覆写提供非空理由、禁止将 `semantic-mismatch` 项裁决为 `match`，并在发布前执行脱敏与跨集合 `pairDigest` 隔离审计。
   - 提供 `compare-regression` 回归对比工具（`v24-regression-report@1`），逐放置核对 V24 竖向终态互斥守恒（`requested === positiveOverlap + confirmedDisjoint + touchOnly + boundaryIndeterminate + unavailable + failed`，未完成项不计为零），并对比 V23 与 V24 的图节点、既有候选及 PAL 执行摘要一致性。
3. **跨版本变更对（阶段 4）与训练前质检门禁（`check-curated`）**：
   - `diff-revisions` 产出的 4 类跨版本变更候选（`change-kind`、`change-field`（含数值/布尔/规范化文本）、`change-impact`、`change-count`）已接入 `bim-dataset package`，经 `read_change_kind@1` / `read_change_after@1` / `count_distinct@1` / `count_change_kind@1` 复算，并通过按题型追加工具声明的方式保持既有冻结题型系统提示字节级不变。
   - `check-curated` 在 `curate` 之后提供训练前最终门禁：校验全部 JSONL 的 SHA-256 与行数、四视图逐行对齐、`[system, user, assistant]` 模板、PAL `executionDigest`、DPO 提示前缀一致与正负奖励差、保守启发式 token 预算（`conservative-cjk-latin-heuristic@1`，不替代模型真实 BPE 分词器）及脱敏复扫；通过后可无损导出 OpenAI chat SFT 与 TRL DPO 格式，并强制保留 `dev-unapproved-only` 权限标记。

---

## 6. 论文写作边界声明（须如实披露的限制）

为保证论文学术严谨性，上述素材引用时须明确区分**已完成验证**与**待开展实验**：
- **已在本机实测验证**：合成基准与反事实零样本评测（`gemma4:12b`）、离线失败归因、V24/V25/V26 离线契约与纯计算/CLI 校验、双人裁决门禁、回归对比器、跨版本变更打包及训练前质检导出（CLI 603/603 测试通过）。
- **尚未完成（后续实验范围）**：Windows + Revit 2026 真机编译与原生几何提取测试（V24.3/24.5/24.6、V25 原生 3D 布尔求交）、获授权真实工程项目的双人人工标注裁决与图模遮挡抽检，以及基于冻结授权训练集的模型权重后训练（LoRA SFT / DPO / RLVR）与独立实模留出集评估。

---

## 7. 原始数据与报告索引

- 反事实评测报告：[counterfactual-gemma4-12b.json](../.data/bim-dataset/eval-20261218/counterfactual-gemma4-12b.json)
- Pilot 结构化 PAL 报告：[pilot-pal-schema-gemma4-12b.json](../.data/bim-dataset/eval-20261218/pilot-pal-schema-gemma4-12b.json)
- Pilot 失败归因报告：[failures-pilot-pal-schema.json](../.data/bim-dataset/eval-20261218/failures-pilot-pal-schema.json)
- 全量 41 题历史基线报告：[gemma4-12b-full-zero-shot.json](../.data/bim-dataset/synthetic-v1/gemma4-12b-full-zero-shot.json)、[gemma4-12b-full-pal-schema.json](../.data/bim-dataset/synthetic-v1/gemma4-12b-full-pal-schema.json)
- 全量 41 题失败归因报告：[failures-full-zero-shot.json](../.data/bim-dataset/eval-20261218/failures-full-zero-shot.json)、[failures-full-pal-schema.json](../.data/bim-dataset/eval-20261218/failures-full-pal-schema.json)
- 冻结项目集 C3 门禁评测报告：[evaluate-project-gemma4-12b.json](../.data/bim-dataset/eval-20261218/evaluate-project-gemma4-12b.json)
- 实现与验证台账：[STATUS.md](STATUS.md)
