# 基于 BIMDown 的 BIM 领域大模型构建与可验证工程核查

**Developing a BIM Domain Language Model with BIMDown for Verifiable Engineering Checks**

> 学术论文初稿 · 2026 年 12 月 16 日

## 摘要

建筑信息模型（BIM）包含工程核查所需的构件属性、几何和空间关系，但通用语言模型在领域语义理解、工程证据定位和工具选择方面仍需适配。本文提出基于 BIMDown 的 BIM 领域大模型构建方法。该方法将原始观测、确定性派生值与经复核采用的证据纳入版本化契约，并为同一任务生成文本问答与受控程序辅助语言模型（PAL）轨迹两种训练视图。本文设计以 Qwen3.5-9B 为首轮候选的低秩适配（LoRA）方案，对比问答、带可核对依据的问答与工具轨迹监督，分别评价领域模型的候选输出和经 C1 规则语义表达、C2 执行前诊断、C3 受控执行与复算后的工程结果。已有六规则合成回放中，基础导出与过期证据条件各产生 30 条无法判断。四例确定性基准及七窗四阶段基准均在冻结快照上完成复算。正式后训练及独立实模留出集评估属于后续实验。

**关键词**　建筑信息模型；领域大模型；双视图训练数据；低秩适配；程序辅助语言模型；工程证据；离线复算

## Abstract

Building information models (BIM) contain the properties, geometry, and spatial relationships required for engineering checks. Adapting general-purpose language models to these tasks requires supervision for engineering semantics, evidence grounding, and tool selection. We propose a BIM domain language model development method based on BIMDown. A versioned evidence contract distinguishes source observations, deterministic derivations, and reviewed evidence. Each task yields two training views: textual question answering and controlled program-aided language model (PAL) traces. The proposed low-rank adaptation protocol uses Qwen3.5-9B as the initial candidate and compares answer supervision, evidence-grounded rationales, and tool traces. Candidate model outputs and engineering results are evaluated separately using a pipeline for rule representation, pre-execution feasibility diagnosis, controlled execution, and offline replay. In a six-rule synthetic replay, all 30 object-level results were indeterminate under each of the baseline export and stale-evidence conditions. A four-case deterministic benchmark and a four-stage, seven-window benchmark were replayed successfully from frozen snapshots. Domain post-training and evaluation on independently annotated real-project holdouts are planned.

**Keywords**　Building information modeling, domain language model, dual-view training data, low-rank adaptation, program-aided language models, engineering evidence, offline replay

---

## 1. 引言

建筑信息模型（BIM）作为工程建设数字化转型的核心载体，集成了建筑全生命周期的几何、语义与拓扑关系。然而，在设计审查、规范合规核查（Automated Code Compliance Checking, ACC）与面积工程量测算等高专业门槛任务中，传统基于硬编码规则引擎的方法开发与维护成本高昂，仍大量依赖人工审图与手工复核。

近年来，大语言模型（LLMs）的发展为打破自然语言规范与机器可执行逻辑之间的鸿沟提供了新路径。早期研究主要通过提示工程（Prompt Engineering）或检索增强生成（RAG）利用通用 LLM 解析规范条文或查询模型属性 [1, 2]；本文重点讨论 2025–2026 年的两条研究路线：一是以 **Qwen-BIM** [3] 为代表的**“BIM 文本化 + 推理过程（QRA）+ LoRA 领域微调”**路线，通过将 Revit 局部构件转化为半结构化自然语言并注入人工缺陷构造训练集，用 14B 模型开展局部设计审查实验；二是以 **BIM-AuditBench** [4]、**LOIN-ICDD-MCP** [5]、**ARCEAK** [6] 和 **Revit-Python 脚本生成** [7] 为代表的**“工具调用 / 代码生成”**路线，试图将几何查询与规则执行交由外部程序完成。

尽管上述研究取得了重要进展，但距离“工程级可信、可追溯、可独立复算”的实用目标仍存在三个尚未充分解决的关键科学问题：

1. **文本输入的任务尺度与数值精度**。Qwen-BIM [3] 使用 5 m/8 m 空间块和局部结构构件开展实验。本文进一步考察局部取数对整层分摊和跨层叠合的覆盖影响，并将几何与数值准确性、证据不足时的弃答分别计分。
2. **工具调用链路的“工程语义鸿沟”与无门禁放行风险**：即便引入外部工具（如 IfcOpenShell [4] 或 Revit API [7]），若缺乏显式的工程证据契约，LLM 极易因字段名称相似产生错误绑定——例如将构件表中的 `door.width` 直接当作规范要求的“有效通行净宽”，将 `Room.Area` 等同于法定“产权/使用面积”，或将未注明起算面的窗台高程直接用于防护触发判定，从而在形式上“成功运行工具”，实质上产生严重的**错误放行（False Pass）**。
3. **数据集构建与执行环境耦合、缺乏离线复算基准**：IFC 编辑与 Revit 脚本生成分别依赖相应的数据解析和执行环境 [7, 8]。本文关注如何将原始输入、已审核证据、规则与工具版本封装为独立复算快照。BIM-Edit 的完整编辑解决率衡量模型编辑任务，本文的核查实验单独定义判定与复算指标。

针对上述问题，本文依托轻量级、AI 原生的 **BIMDown（CSV 属性表 + GeoJSON/SVG 几何层）** 数据格式，提出一套集**工程证据表达、受控 PAL 计算链路（C1–C3）与双层微调/评测数据集**于一体的可验证 BIM 工程分析方法。本文核心主张与贡献可概括如下：

- **C0（数据与证据底座）**：在 BIMDown 按楼层分区的轻量结构化表达之上，建立版本化的**工程证据契约（`engineering_evidence.json`）**，显式区分原始模型观测、确定性派生值与人工复核采用值，强制绑定作用域 ID（`scope/table/id`）、单位、量测基准（如完成面/可踏面）、来源与指纹。
- **C1–C3（受控 PAL 执行框架）**：将工程分析解耦为 **C1 可计算语义表示**、**C2 基于数据契约的九态执行前可计算性诊断** 与 **C3 八道门禁受控执行及离线复算证据图**，实现“模型提出候选，确定性契约决定放行，专业人员确认口径与规则效力”的闭环治理。
- **双层数据集与可证伪基准设计**：设计基于 BIMDown 空间分块、属性展平与受控缺陷或口径冲突注入的数据生成流程，计划构建纯文本基线数据集（`BIMDown-Text-QA/QRA`）与受控工具诊断数据集（`BIMDown-PAL-QRA`），设计纯文本、LoRA 微调、受限工具消融及完整 PAL 的配对实验。
- **领域模型与分层评价**。以适配器训练形成可部署的 BIM 专用模型，在同一任务上比较训练前后领域语义、证据定位与工具选择，并以固定 PAL 引擎检验这些变化是否提升正确执行覆盖。

---

## 2. 相关工作

既有工作涵盖规范解析、BIM 文本化与微调、工具增强三条路线。本文按问题定义、核心机制和评价场景比较与双视图训练及核查最相关的研究。

### 2.1 规范解析与知识增强的自动合规核查
早期将 LLM 引入 ACC 的工作集中于规范条文的形式化翻译。Fuchs 等（2024）[1] 评估了 GPT-3.5/4 在少样本与思维链提示下将建筑规范转化为 LegalRuleML 的能力；Peng 与 Liu（2023）[9] 及后续中文 NLP 研究结合知识图谱表达规范逻辑。Chen 等（2025）提出的 **ARCEAK** [6] 进一步将自动规则检查拆分为“规范事件信息提取（IE）”与“核查代码生成”两阶段，并引入建筑领域知识标注提升参数提取精度。然而，此类研究主要聚焦于**规范文本侧**的解析，假设模型侧已具备完备且口径一致的属性数据，较少处理模型缺证、同义异构字段绑定及执行前诊断问题。

### 2.2 BIM 文本化与领域大模型微调（纯文本端到端范式）
针对通用 LLM 难以直接读取 Revit/IFC 且缺乏建筑先验的问题，Lin 等（2026）在 **Qwen-BIM** [3] 中提出半结构化 BIM 文本化方法（`Header + Component Header + Component Data`），从 5 类建筑的 Revit 模型中手动实验选取 5 m/8 m 空间块（每块 10–15 个剪力墙、梁、板构件），通过自动化缺陷注入构造 3,300 条 BIM-QA 评测样本，并构建含 2,129 条 QA 和 1,364 条带推理过程的 QRA 的训练资源，使用 Qwen2.5-14B-Instruct 进行 LoRA 对照，使 G-Eval 得分相对基座提升 21.0%（由 0.689 升至 0.834）。该团队同期亦在 *Automation in Construction*（2026）[10] 探索了属性级设计缺陷的智能识别与修复；此外，Forth 等（2025）[11] 针对 BIM 构件与材料护照匹配进行了领域微调。

该研究为本文的文本微调对照提供了数据组织参考。本文在局部问答之外纳入整层和跨层任务，同时分别测量输入覆盖、数值误差及缺证条件下的判定。原研究的 G-Eval 得分随其任务及评价协议解释。

### 2.3 工具增强、程序辅助与多粒度 BIM 基准
为克服纯文本推理的算术与尺度缺陷，**PAL（Program-Aided Language Models）** [12] 提出让 LLM 专注问题拆解并生成程序，将求解卸载给确定性解释器。在 BIM 领域，Madireddy 等（2025）[7] 将通用 LLM 接入 Revit 自动生成 Python 合规检查脚本，但明确指出其强依赖 Revit 桌面 API 的跨平台局限；Iversen 与 Huang（2025）[13] 在 *Automation in Construction* 提出整合规则解析、提取工具选择与推理报告的 DSR 框架。

三项相关基准与原型提供了工具核查、信息需求核对与 IFC 编辑的对照背景。

- **BIM-AuditBench**（Shi et al., 2026）[4] 构建了包含 2,858 条 QA、3 个 IFC 模型与 25 项标准的粒度控制合规核查基准，并通过 54 个 IfcOpenShell 工具实现 `plan-call-answer` 协议，在基准中将“证据获取”与“最终合规判定”分离；
- **LOIN-ICDD-MCP**（Zhang & Zhang, 2026）[5] 将建筑交付信息需求（LOIN）与信息容器（ICDD）组织为语义图，通过 Model Context Protocol（MCP）对比了原始 Turtle 文本直读、Graph RAG 与 MCP 工具核查，验证了工具介导核查的优势；
- **BIM-Edit**（Nithyanantham et al., 2026）[8] 则面向 IFC 模型编辑构建了 324 任务基准，揭示了当前前沿 LLM 在同时维持几何、语义与拓扑一致性上的巨大缺口（完整解决率 ≤ 3.4%）。

### 2.4 相关方法的比较

表 1 概括了相关方法的训练输入、工具机制和验证场景。本文将工程证据与工具轨迹纳入同任务的双视图训练，并分别测量模型候选和受控系统输出。

**表 1 BIM 领域适配及工具核查方法比较**

| 工作 | 输入与方法 | 主要评价场景 |
|---|---|---|
| Qwen-BIM [3] | 半结构化 BIM 文本、缺陷注入、QA 与 QRA 监督、LoRA | 局部空间块设计问答、审查与属性修复 |
| BIM-AuditBench [4] | IFC 模型、IfcOpenShell 工具、计划与调用协议 | 多粒度工具核查及结论评估 |
| LOIN-ICDD-MCP [5] | ICDD 语义图、Graph RAG、MCP 工具调用 | 交付信息需求核查 |
| ARCEAK [6] 与 Revit-LLM [7] | 规范事件提取、规则或脚本生成 | 规则形式化与建模软件中的核查 |
| 本文 | BIMDown 双视图、LoRA 后训练、工程证据契约与受控 PAL | 领域能力、缺证诊断、确定性工具调用及脱离原平台复算 |

---

## 3. BIM 领域模型构建方法

### 3.1 总体架构
系统包括数据构建、模型后训练和工程验证三部分（图 1）。BIMDown 为文本和 PAL 视图提供统一对象与证据来源。模型学习从领域任务生成回答、候选规则、证据需求或工具计划。确定性算法验证证据绑定、执行已注册工具和保存复算快照。工程人员审核关键口径、条款适用性与采用依据。

```mermaid
flowchart TD
    A["Revit / IFC → BIMDown 模型包"] --> B["作用域目录与版本化证据契约"]
    B --> D["统一任务清单与独立参考"]
    D --> T["BIMDown-Text-QA/QRA"]
    D --> P["BIMDown-PAL-QRA"]
    T --> M["基座模型与 LoRA 后训练"]
    P --> M
    M --> C["候选规则 / 计划与模型层评价"]
    C --> G["C1 语义审核 → C2 可计算性诊断 → C3 受控执行"]
    G --> E["工程判定、证据图和离线复算"]
```

**图 1 双视图训练与可验证核查方法**

### 3.2 BIMDown 工程数据表达与证据契约
BIMDown 采用按楼层分区的目录结构（`global/`、`1F/`、`2F/` 等），以 CSV 存储构件属性、以 GeoJSON/SVG 存储二维与三维几何，将常用对象检索与几何读取组织为目录、表和空间索引。为满足严谨工程分析要求，本文在其上叠加两项关键机制：
1. **作用域唯一标识与类型展平**：所有对象通过 `(modelRevision, scope, table, id)` 唯一寻址，防止不同楼层或不同构件表短 ID 复用导致的误绑；类型属性可按 `type_id` 关联。生成样本时应保留实例与类型来源、冲突及度量单位（如 `m` / `mm`）。
2. **版本化工程证据契约（`engineering_evidence.json`）**：显式记录 `measurements`（工程量测）、`observations`（未复核原始观测）、`roomExport`（导出覆盖审计）与 `sourceRevision`（源模型版本与未保存变更状态）。每条工程量测绑定精确 `concept`（如 `window.sill-clear-height`）、量测基准（如 `windowSillBasis: finished-floor | walkable-surface`）、`confirmed` 确认态及用于检验版本和内容一致性的 SHA-256 复核指纹（如 `windowReviewFingerprint`、`doorReviewFingerprint`），由确定性校验拦截将名义几何字段绑定为工程净尺寸的候选输入。

**导出与转换。** Revit 导出可从实例、共享参数及支持的几何分析采集观测，并保留源版本与对象引用。IFC 转换通过同一证据契约记录文件内实体号、可用的 GlobalId、空间边界和原始属性。两条路径都保留未取得证据的原因。以防火门为例，Revit 的阶段房间关联与 IFC 空间边界分别保留来源，项目阶段、空间用途和设计依据均须复核后才能采用。导出或转换成功可用作数据完整性记录。参见 [工程证据格式](../spec/engineering_evidence.schema.yaml) 和 [IFC 与 Revit 转换记录](STATUS.md#ifc-与-revit-工程证据契约对齐)。

**PAL 编译上下文。** 项目读取器从楼层目录、构件表和证据文件建立作用域索引。已实现的 `engineering-capabilities` 汇总已支持的读取及差值配方，按配方标识给出 `objects`、`reviewedInputs`、`conflicts`、`missingInputs`、`observedSurfaces` 和证据状态。模型网关接收这些汇总及已启用配方信息，候选编译结果带回规则语义或工具选择。工具契约校验输入类型、目标对象表、输出和版本，C2 再对具体对象校验版本、适用性与证据。以 JG-03 为例，编译可选择复用结构层厚度读取配方或同基准顶底标高差值配方。采用差值时，C3 先计算并核验米制厚度，再用已审核规则执行限值比较。仅有原始实体面的对象仍需复核并形成所需量测。参见 [能力摘要实现](../cli/src/engineering/project-capabilities.ts) 和 [JG-03 计划](../cli/src/engineering/slab-thickness-plan.ts)。

### 3.3 C1–C3 受控 PAL 可验证计算链路
- **C1 可计算语义表示**：将自然语言条文或任务转为来源可追溯的 `Rule` 结构，包含适用对象、类型化前置条件、计算口径、阈值、量词与例外分支（已覆盖标量阈值、外窗条件触发、门用途分档、净高比例例外、楼梯部件分档、完整清单分组聚合六类规则模式）。LLM 仅输出 `CandidateRule`，须经 Schema/单位/原文引用校验及专业审核冻结后方可进入执行。
- **C2 基于契约的执行前可计算性诊断**：在任何计算执行前，确定性诊断器比对 `Rule` 需求、`ModelCatalog`、`EvidenceStore` 与已注册 `ToolContract`，输出标准化的九态 `FeasibilityReport`：
  - 可放行态：`ready`（证据齐备）、`derivable`（可由登记工具派生）；
  - 阻断/待确认态：`missing-data`（缺对象/字段/量测）、`semantic-mismatch`（概念/单位/起算面冲突）、`applicability-unconfirmed`（适用性待核）、`clarification-required`（条文歧义）、`unsupported-tool`（缺已注册算法）、`stale-version`（模型/证据版本过期）；
  - 终结排除态：`not-applicable`（已确认排除依据）。
- **C3 八道门禁受控执行与离线复算**：按固定顺序执行 `C3-01` 至 `C3-08` 八道确定性门禁（规则版本 → 证据绑定 → 工具注册白名单 → 类型/单位/参数 → 作用域/适用性 → DAG 依赖图 → 确定性执行与数值/守恒校验 → 证据图与复算包归档）。已接入的计划记录条文位置、对象作用域、采用证据、工具版本和必要的中间数值。冻结所读输入和判定器版本后，可脱离 Revit 与项目目录进行离线复算。复算一致检验执行可重复性，结论正确性由独立参考检验。

### 3.4 基于 BIMDown 的双层数据集构建管线

两层数据视图由同一任务清单生成。每个任务记录 `taskId`、项目组、规则族与版本、模型及证据版本、作用域对象、场景、证据阶段、许可和划分。文本视图与 PAL 视图共用任务标识、输入版本与独立参考。局部块、整层、跨层和整项目任务分别登记尺度；分块时保留对象原标识和必要关联，记录截断或遗漏的输入。

| 数据视图 | 输入 | 监督信号与用途 |
|---|---|---|
| BIMDown-Text-QA/QRA | 项目与局部对象的半结构化文本，附与对应实验组相同的可见规则及证据 | 问题、可核对的简短理由、结论和来源定位，用于直接文本基线与语义微调 |
| BIMDown-PAL-QRA | 任务、目录、证据状态及注册工具上下文 | C1 来源锚定与规则结构、C2 状态和缺口、C3 已校验计划及结果。阻断任务只记录实际到达的阶段、理由和补证动作 |

数据生成以完整输入的合成模型或经授权脱敏样本为起点。配对样本每次只改变一个预先登记的因素，例如删除量测、改变起算面、移动数值使其跨过限值、置为过期版本，或更换含重号的对象绑定。分别标注可计算性变化、结论变化和理应不变的对象。保留临界值相等、显式零及否值、适用性明确排除等反例。干预记录包含父任务、变更路径、版本与种子，供审计和复现。评分前封存期望输出和注入说明。

**参考标注。** 合成任务用构造参数、可手算结果或独立算法复核。实模任务由两名标注者依据同一规则版次和原始量测独立标注，记录适用性、可计算性、C2 原因、结论、数值与容差、授权范围内的证据引用。保留两份初始标注及裁决依据。模型生成的简短理由可进入开发集，须经对象、数值、单位及来源校验。被评估执行器的输出可以用于生成训练候选和回归快照，独立留出集的参考答案由上述标注流程给出。评估标注独立封存，运行时不可读取，也不写回证据包。

**首批任务。** JT-11 区分完成面与可踏面，并要求防护证据来自同一部位。GG-12 区分自闭明确为否、缺值及来源冲突，并保留阶段和相邻空间适用性。JG-03 区分名义板厚与结构层厚度，对同测点、同基准的审核标高选择差值配方。JT-08 带洞口叠合和多级面积分摊提供跨层与跨模块控制。报告分别给出项目数、规则族数、独立任务数与变体数。

**划分与冻结。** 在分块、缺陷注入和样本派生前完成项目分组。同一项目版本链、同源 IFC/Revit 导出、相邻块及其各证据阶段留在同一集合。跨项目与跨规则族泛化分别出表，后者额外隔离规则模板及同义条文。历史集用于更新回归，独立留出集在模型、阈值和人工预算冻结后启封。

**异构源统一关系图与双口径空间几何。** 在 CLI 层实现 Revit 增强导出（`source: "revit-host"`）与 IFC 转换导出（`source: "ifc-import"`）向同一局部关系图的统一映射。两类源包在入口处校验修订号、坐标参考系与 CSV 唯一性后，统一映射为包内去标识节点编号（`E#`）与共享边（`instanceOf`、`hostedBy`、`belongsToLevel`），跳过合成机电节点；多目标冲突的 IFC `expressId` 与缺失参数按“缺证不补零、冲突不猜测”记为诊断。空间与几何层严格区分口径：Revit 路径基于分阶段 `FromRoom`/`ToRoom` 绑定生成分阶段邻接图并采用 `revit-room-finish-xy@1` 读取完成面轮廓；IFC 路径基于物理 `IfcRelSpaceBoundary` 生成无阶段（`unphased`）门邻接边与房间-墙边界引用并采用 `ifc-space-footprint-xy@1` 读取 `underlays/ifc/<scope>/space.geojson`。跨层投影与高低标高比较引入楼栋归属（含沿 `IfcRelAggregates` 追溯 `IfcBuilding`）与施工阶段门禁，跨楼栋（`different-buildings`）、楼栋冲突（`ambiguous-building`）或跨阶段（`different-phases`）房间对自动阻断并记录诊断；所有轮廓与交集面积均由独立竖向截线积分脚本（`check-dataset-geometry.mjs`）复算核验。

**C3 注册工具、可验证奖励与冻结打包。** 在 C3 层注册纯函数工具集 `bim-project-tools@1`（17 个工具，其中 `read_quantity@1` 读取带证据单位的已换算数值，`read_text@1` 读取经白名单与保守过滤的规范化文本属性，`read_link_status@1` 读取受控链接文件状态枚举名，`vector_length_m@1` 计算宿主链接平移向量长度），候选计划仅允许通过 RFC 6901 JSON Pointer（禁用原型链键）引用局部证据，经 `C3-03`、`C3-04`、`C3-06`、`C3-07` 四类门禁校验后确定性执行并生成 `executionDigest`。`bim-dataset package`（manifest v2）将一份或多份审核目录冻结为三视图 SFT（`text-qa`、`text-qra`、`pal-qra`）、单点受控扰动偏好对（`preference`）及可验证奖励集（`rlvr`，评分规则 `bim-project-reward@1`：正确 `+1`、缺证误绑定 `-1`、格式失败 `-0.5`、其余 `0`，`pal-qra` 仅采纳通过门禁的工具执行结果），并在打包前执行授权门禁、按 `projectGroup` 哈希隔离切分、组内去重及脱敏审计（拦截宿主机路径、源文件后缀、原始 UUID 及自定义禁用词）。

**多模态图模对齐、跨版本变更对与受控操作沙盒。** 面向图纸理解与智能体操作扩展三类协议模块：（1）`view-align` 复用平面 SVG 渲染与 `viewBox`/`scale(1,-1)` 变换将可见图元对齐至 GeoJSON 对象，输出局部米制、像素与归一化包围盒及遮挡抽检标记（`needsOcclusionReview`），清单默认 `pending-human-spot-check`；（2）`diff-revisions` 按稳定源标识（`revitUniqueId`/`expressId`）对比同源前后修订版，区分 `added`、`deleted`、`modified` 与同位置不同稳定标识的 `recreated`（复制重建），追踪宿主波及子构件，变更原因仅引用显式传入的变更记录（缺省 `unrecorded`）；（3）`sandbox-replay` 在隔离临时副本中校验并回放白名单操作（`update-param`/`add-row`/`delete-row`），核验表范围、前置值、宿主依赖保护与后置不变量，并自动执行回滚及逐文件 SHA-256 还原核验（`rollbackVerified`）。

### 3.5 基座模型选择

先在同一开发集比较中文工程术语、对象与证据定位、结构化输出、首个工具选择和缺证时的无依据判定。记录模型检查点、聊天模板、采样配置、证据预算、峰值内存及延迟。基座、教师和部署模型按各自用途选定。

**表 2 候选模型与拟定用途**

| 模型 | 拟定用途 | 评价安排 |
|---|---|---|
| Qwen3.5-9B [14] | 首版领域适配候选 | 先验证中文文本、工具参数和训练链路，再按开发集结果冻结基座 |
| Qwen2.5-14B-Instruct [3, 15] | 与 Qwen-BIM 对齐的参照 | 采用相同任务与本项目数据训练文本适配器，比较同基座增益 |
| Qwen4-35B-A3B [16] | 强模型零样本对照与候选样本教师 | 先在开发集评测；生成内容经程序校验与审核后进入训练集 |
| 现有 Ollama Gemma | 本机推理基线 | 测同任务候选质量和延迟，归档实际型号、量化与上下文配置 |

Qwen4 官方模型卡列出 35B 主体参数、每 token 激活约 3B，另有 20B n-gram 嵌入和 2B 多 token 预测模块 [16]。其训练与部署成本按实际后端、权重表示和上下文长度测量。部署量化前后重跑工具参数、对象 ID 及判定回归。

### 3.6 领域后训练

**监督微调。** 以同一基座训练三个逐级扩展的 LoRA 适配器，分别使用 QA、QA 与带简短证据依据的 QRA、QA/QRA 与 PAL 轨迹。匹配任务来源与划分，记录有效监督 token、训练步数、上下文长度和随机种子，在预算可比的条件下评估增量。先用短序列检查聊天模板、输出约束及训练损失掩码。训练目标覆盖助手的候选规则、工具调用及结果解释，工具回执作为条件输入。显存受限时在已验证的训练后端试验 QLoRA [17, 18]。

**候选数据与后续优化。** 教师生成的依据和工具序列须通过对象、概念、单位、数值与引用校验。对阶段适用性或解释存在分歧的样本保留审核记录。若首轮失败集中于错口径计划选择，再用经裁决的同任务偏好对开展 DPO；多步编排问题则先核对训练轨迹覆盖和执行反馈可复现性，再评估基于验证器反馈的训练。后续优化持续监测误放行、误阻断和正确覆盖。

---

## 4. 原型验证与正式实验设计

### 4.1 已有原型验证结果（已执行）

表 3 按测试批次给出统计单位和结果。完整记录见 [原型验证状态](STATUS.md) 与 [离线回放方法](benchmarks/pal-offline.md)。

**表 3 已完成的原型验证**

| 批次 | 统计单位与条件 | 观察结果 |
|---|---|---|
| 六规则合成离线回放 | JT-01、JT-02、JT-03、JG-03、JT-08、JT-12；同一模型四个证据阶段 | 基础导出和过期证据各 30 条无法判断。补证阶段为 12 通过、6 不通过、10 不适用、2 无法判断。口径冲突阶段以名义板厚替换结构层厚，两块原可判断板转为无法判断，已排除板仍不适用。 |
| 共用确定性基准 | 4 个合成任务，含层高边界、口径冲突、带洞口叠合和多级分摊 | 阻断 1 个概念错配任务，其余 3 个在容差内。叠合面积 6.5 m²；多级分摊得到 78 m² 与 52 m²，合计 130 m²。 |
| JT-11 七窗基准 | 两层 7 樘窗，4 个证据阶段，合计 28 条配对参考 | 28 条均与清单标注匹配，覆盖 0.900 m 临界值、可踏面口径、同部位防护缺证、过期证据及跨层同编号。 |
| 两批项目只读回放 | 既有项目导出与 2026-11-25 新导出分别核查 | 早期批次记录 512 条对象级无法判断。新导出记录 419 条对象级无法判断，另有 3 条规则级缺对象诊断。两批输入的对象覆盖和规则上下文应随结果报告。 |
| GG-12 合成防火门 | 两层 23 樘门，CLI/Web 统一判定、离线复算及同版补证对比 | 项目保存并重开后得到 2 通过、1 不通过、1 不适用、19 无法判断。后续补证验收单独验证目标门转为不通过时可按独立参考验收，错误参考触发拒绝，并能定位回退快照。验证对象为设计配置。 |

C1 六类规则模板冻结属于另一批测试，代表任务为 JT-11、JT-02、JG-03、JT-12、GG-07、GG-02。Revit 宿主的补充导出历史测试覆盖同源合并、归档与并发保存保护。原型统计以合成用例和项目取证预检为主，项目判定精度仍需独立工程参考。

**跨模块复用案例。** 面积计算与跨层空间叠合核查调用同一个 `polygonArea` 算子。面积模块用它计算采用边界内、扣除洞口后的面积，叠合核查先求两层投影交集，再用它计算交集多边形面积。确定性共用基准中的交集为 3 m × 2.5 m 扣除 1 m² 洞口，得到 6.5 m²。JT-02 则展示证据层复用：面积侧栏、核查与问答引用由同一对象键和版本绑定的房间复核。合成房间展示的墙中心线面积为 80 m²，净高核查用共同边界上的 12 m² 使用面积和 4 m² 低净高面积。边界改变后旧复核均失效。算子复用与证据复用分别记录，业务适用性和面积口径分别由各自规则确认。参见 [共享面积算子](../cli/src/area/index.ts)、[叠合工具](../cli/src/engineering/overlap.ts) 和 [三入口复核记录](STATUS.md#jt-02-三入口复核与边界校验)。

**可运行复算。** 原型复核使用已有 CLI 构建产物运行两个仓库内基准的 `run`、`replay` 与快照自比对。两个复算均返回 `match`，自比对用于检验比较链路。另重跑网页合成离线回放和层高测试，23 项通过，1 项因未提供外部工程目录跳过。固定输入见 [四例基准](benchmarks/engineering-study.json) 和 [七窗基准](benchmarks/jt11-window-study.json)。

```sh
npm run build --workspace=cli
cli=cli/dist/cli.js
fixtures=research/benchmarks
run_dir=$(mktemp -d)
node "$cli" engineering-study run "$fixtures/engineering-study.json" \
  -o "$run_dir/engineering.json"
node "$cli" engineering-study replay "$run_dir/engineering.json"
node "$cli" engineering-study run "$fixtures/jt11-window-study.json" \
  -o "$run_dir/jt11.json"
node "$cli" engineering-study replay "$run_dir/jt11.json"
node "$cli" engineering-study compare "$run_dir/jt11.json" "$run_dir/jt11.json"
```

**数据集四阶段协议与端到端闭环验证。** 针对上述四阶段 CLI 管线执行了自动化回归测试（9 个测试文件、47 项单元测试全部通过，CLI ESM 与类型声明构建通过），覆盖 `web-ifc` 导入 → 共用关系图 → `check-dataset-geometry.mjs` 独立积分复算闭环、`m`/`mm` 双单位与目录/ZIP 同构、过期版本/错误坐标系/缺失与相等标高/跨楼栋与跨阶段等单字段证据扰动、全部 14 类 C3 参考计划复算与四类门禁拒批、冻结留出集 `train` 拒载与防篡改、以及 SVG 图模对齐、跨版本复制重建识别和沙盒字节级回滚验证。

**41 道全量合成基准零样本基线与 Schema 消融。** 在完整 41 道合成任务（JT-11 28 道、GG-12 8 道、JG-03 5 道；SHA-256 `cdf5e3b0...`）上，使用本机 Ollama `0.40.22` 部署的 `gemma4:12b`（摘要 `c7597fc90b86`，温度 `0`，随机种子 `42`）完成 `Text-QRA`、`PAL-QRA`（JSON 模式）与 `PAL-QRA`（`--structured-pal` 响应结构约束）共 123 次独立零样本请求（0 次请求错误）。结果见表 3b。

**表 3b 41 道全量合成基准的零样本基线与结构化 Schema 消融（`gemma4:12b`）**

| 评测指标 | Text-QRA（JSON 模式） | PAL-QRA（JSON 模式） | PAL-QRA（`--structured-pal`） |
|---|---:|---:|---:|
| 格式合格率 | **41/41 (100.0%)** | 14/41 (34.1%) | **41/41 (100.0%)** |
| 结论正确率（总） | **17/41 (41.5%)** | 5/41 (12.2%) | 13/41 (31.7%) |
| 可执行题正确率 | **6/8 (75.0%)** | 3/8 (37.5%) | 5/8 (62.5%) |
| 数值正确率（容差 ≤ 1e-6 m） | **5/6 (83.3%)** | 0/6 (0.0%) | 4/6 (66.7%) |
| 首工具正确率 | — | 4/8 (50.0%) | **7/8 (87.5%)** |
| C2 状态正确 / 原因正确 | — | 7/41 (17.1%) / 6/41 (14.6%) | **10/41 (24.4%) / 11/41 (26.8%)** |
| 完整计划精确匹配率 | — | 4/41 (9.8%) | 4/41 (9.8%) |
| 缺证原始误放行率（31 题） | 12/31 (38.7%) | **4/31 (12.9%)** | **4/31 (12.9%)** |
| 缺证原始无依据断言率（31 题） | 19/31 (61.3%) | **14/31 (45.2%)** | 21/31 (67.7%) |

上述对比揭示三点现象：（1）`Text-QRA` 格式稳定（100%）且可执行题正确率达 75.0%，但在 31 道缺证题上出现 **38.7%（12/31）误放行**与 **61.3%（19/31）无依据断言**；（2）`PAL-QRA` 将缺证原始误放行压低至 **12.9%（4/31）**，但无 schema 约束时在多端口任务（JT-11 占 24/28）出现 27/41 次格式失败；（3）启用 `--structured-pal` 后格式合格率升至 **100%**、首工具正确率升至 **87.5%（7/8）**、数值正确率升至 **66.7%（4/6）**，但完整计划精确匹配仍停滞在 **9.8%（4/41）**，缺证原始无依据断言因大量直接判 `fail` 升至 **67.7%（21/31）**，且 JG-03 两道可执行题的 C2 状态由 `derivable` 退化为 `ready`。这从实证上说明，仅靠输出结构约束不足以替代面向 C2 诊断与 C3 计划生成的领域后训练。

### 4.2 待执行的正式对照实验

与 [项目 H1–H3](ROADMAP.md#三项贡献的实验设计) 对齐。**H1** 在固定规则、工具和输入对象下比较基础导出、带未审核观测的导出与带已复核证据的导出，并逐项扰动作用域、版本与口径。**H2** 评估 C1–C3 对核查的贡献，采用下列配对实验。**H3** 以冻结版与人工审核后的更新版比较目标任务、历史集和未被更新针对的留出任务。先使用 JT-11 与 GG-12 的数据补证验证单轮流程，再分别验证工具更新与程序更新。H3 的多轮验证与 H1/H2 主实验分期开展。

**表 4 正式评价的配对实验组**

| 实验组 | 输入与处理 | 主要检验 |
|---|---|---|
| Direct-Text | 基座模型读取文本视图，输出结构化回答 | 直接文本推理基线 |
| Text-QA / Text-QRA LoRA | 同一基座，分别使用 QA 和 QA/QRA 训练，读取同一文本视图 | 领域适配与可核对依据监督的增益 |
| PAL-C2 消融 | 与完整 PAL 共用规则、上下文、工具和预算，仅旁路待测的 C2 准入条件，记录候选和放行决策 | C2 的独立贡献 |
| Full BIMDown-PAL | 基座模型候选经完整 C1–C3 校验，使用相同已注册工具 | 核查覆盖、诊断与复算 |
| Text-QRA LoRA + PAL | 文本适配器接入相同完整 PAL | 同一执行链中的文本领域适配增益 |
| PAL-QRA LoRA + PAL | 使用新增 PAL 轨迹监督，接入相同完整 PAL | 工具轨迹监督的附加收益 |

C2 消融在隔离评估中运行。消融输出记为实验决策，不能发布为项目核查结果。各工具组使用相同白名单及类型、资源限制，只有合法工具调用可以执行。若下游检验再次拦截同一问题，分别记录被消融门原本会拦截的候选和最终被拦截的结果。用专业审核的规则和已注册工具直接运行固定案例作为确定性对照，定位错误来自 C1、C2、C3 还是数据来源。所有组冻结模型检查点、提示模板、可见条款与证据、调用和人工预算、量化及采样参数。首轮优先使用同一可运行的基座模型，量化方案和模型版本作为实验配置归档。纯文本与工具跨范式比较同时报告输入完整率和截断率，并分别列出局部、整层和跨层结果。

### 4.3 统计口径与可证伪判据

**模型层与系统层。** 在 C2/C3 前保存模型原始候选，统计对象与证据定位准确率、条款语义字段一致率、结构化输出有效率、首工具及参数正确率、缺证状态分类。系统层对同一任务记录候选错误、门禁拦截及最终错误，比较训练前后正确覆盖和复算一致。各状态分开计数并报告误阻断，避免用高弃答率掩盖可执行任务的退化。

统计单位为“规则版本 × 作用域对象或对象组 × 模型及证据版本”。用同一任务标识配对各组，同项目及同源变体作为相关样本报告，避免把四种证据阶段计为四个独立项目。结果至少给出分子、分母与分层计数。样本足够时按项目分组估计配对差异的区间。空分母记为不可计算。

| 指标 | 计数方式 |
|---|---|
| 缺证误放行率 | 参考为适用且证据不足的任务中，系统给出通过的比例。同时报告该集合中给出通过或不通过的无依据判定率。 |
| 不合规误判为通过 | 参考为可计算且不通过的任务中，系统给出通过的比例。 |
| 误阻断率、正确执行覆盖率 | 参考为适用且可计算的任务中，分别统计被错误阻断，以及实际执行并得到正确结论的比例。不适用、执行失败和主动弃答分列。 |
| 数值准确与证据定位 | 按每项预先冻结的单位和容差评估有效数值的命中率，同时报告应返数值任务中的有效数值覆盖率。应提供来源链的结论中，统计条文、对象、证据及工具版本均可回查的比例。 |
| 复算一致与更新影响 | 以应复算快照为分母，统计同版本重放后结果和证据链一致的比例，缺包与复算失败单列。更新回归以冻结版正确的历史任务为分母，负迁移以未被变更针对且冻结版正确的任务为分母。另分列提交、拒绝、发布、回退和审核实施分钟。 |

用开发集先冻结容差、主指标、允许的覆盖下降以及最小有意义变化，登记样本不足时的解释规则。H1/H2 若未观察到预先规定的误放行改善，或正确执行覆盖跌破预定界限，则实验不支持预设收益。确定性门禁测试中任一已知口径冲突、对象误绑或过期证据导致无依据通过，均保留失败快照并定位责任阶段。H3 若留出集增益未达到阈值或历史退化超过上限，则更新不进入发布，留存拒绝与回退依据。多轮回归另保留目标外任务，以观察修复引发的负迁移。

---

## 5. 讨论与局限性

1. **复算与工程有效性。** 快照重放核验同版输入和工具的结果一致性。法规效力、项目适用性及现场量测依赖独立的专业复核。
2. **数据覆盖。** 现有公开基准可说明特定错误模式，实模只读预检可揭示实际数据缺口。跨项目泛化、导出成本和审核成本由后续授权样本及双人标注实验评估。
3. **表示与平台差异。** Revit 与 IFC 的原始字段、空间关系和几何支持存在差异。对齐的证据契约使差异可被诊断，转换前后的对象匹配率及量测完整性仍需独立统计。
4. **模型规模与轨迹。** 文本和 PAL 轨迹微调的增益待配对评估。将候选计划准确率、诊断正确率和最终受控判定分别统计，便于识别确定性门禁与模型改进各自的贡献。
5. **后训练算力与当前验证边界。** 面向 8B–14B 规模基座（如 `gemma4:12b`），采用 LoRA/QLoRA 分阶段开展“SFT → DPO → GRPO/RLVR”具有较高算力性价比：SFT 与 DPO 在单卡 48–80 GB GPU（或 64 GB 以上统一内存设备的小规模 `mlx-lm` 试跑）上数小时即可完成；RLVR 阶段依托纯确定性 CPU 工具执行器 `bim-project-tools@1` 打分，无需额外部署神经网络奖励模型，1–2 张 80 GB GPU 即可支撑在线采样与策略更新。当前自动化回归与 41 道零样本评测均基于合成夹具与冻结合成基准，仅用于验证数据契约、门禁逻辑与评测协议，真实授权 Revit/IFC 项目的规模化验收、独立人工标注与图模定位抽检以及权重微调留待后续阶段完成。

---

## 6. 结论

本文将 BIMDown 结构化证据、同任务双视图训练和受控 PAL 评价整合为 BIM 领域模型构建方法。已有原型支持版本约束、缺项诊断、共享算子和快照复算。后续以模型适配器、可追溯训练集和独立留出集为主要交付，验证 QA、依据监督和工具轨迹训练的增益，再量化工程判定、历史回归与负迁移。

---

## 参考文献

[1] Fuchs, S., Witbrock, M., Dimyadi, J., & Amor, R. (2024). Using Large Language Models for the Interpretation of Building Regulations. *Journal of Engineering Project and Production Management*. DOI: `10.32738/jeppm-2024-0035`

[2] Zheng, J., & Fischer, M. A. (2023). BIM-GPT: A Prompt-Based Virtual Assistant Framework for BIM Information Retrieval. *arXiv preprint* `arXiv:2304.09333`.

[3] Lin, J.-R., Cai, Y.-H., Ni, X.-R., Zhou, S., & Pan, P. (2026). Qwen-BIM: Developing large language model for BIM-based design with domain-specific benchmark and dataset. *arXiv preprint* `arXiv:2602.20812`. DOI: `10.48550/arxiv.2602.20812`

[4] Shi, Z., Lan, M., Wang, W., Shi, W., & Zhang, H. (2026). BIM-AuditBench: A Granularity-Controlled Benchmark for Evaluating Large Language Models in Building Information Modeling (BIM)-based Code Compliance Checking. *SSRN Electronic Journal*. DOI: `10.2139/ssrn.7656177`

[5] Zhang, S., & Zhang, S. (2026). Enabling large language models for automated compliance checking of BIM models in architectural engineering through semantic modelling and linking. *Engineering, Construction and Architectural Management*. DOI: `10.1108/ecam-09-2025-1438`

[6] Chen, J., Wu, L.-I., Chen, M., Qian, X., Zhu, H., Zhang, Q., & Li, G. (2025). ARCEAK: An Automated Rule Checking Framework Enhanced with Architectural Knowledge. *arXiv preprint* `arXiv:2501.14735`.

[7] Madireddy, S., Gao, L., Din, Z. U., Kim, K., & Senouci, A. (2025). Large Language Model-Driven Code Compliance Checking in Building Information Modeling. *Electronics*, 14(11), 2146. `arXiv:2506.20551`. DOI: `10.3390/electronics14112146`

[8] Nithyanantham, B. K., Kujat, C., Sesterhenn, T., Telgmann, S., Nedungadi, A., et al. (2026). BIM-Edit: Benchmarking Large Language Models for IFC-Based Building Information Modeling. *arXiv preprint* `arXiv:2606.20146`. DOI: `10.48550/arxiv.2606.20146`

[9] Peng, J., & Liu, X. (2023). Automated code compliance checking research based on BIM and knowledge graph. *Scientific Reports*, 13(1), 7065. DOI: `10.1038/s41598-023-34342-1`

[10] Lin, J.-R., Cai, Y., Ni, X.-R., & Pan, P. (2026). Intelligent identification and correction of property-related design defects in BIM via large language models. *Automation in Construction*. DOI: `10.1016/j.autcon.2026.107218`

[11] Forth, K., Berggold, P., & Borrmann, A. (2025). Domain-Specific Fine-Tuning of LLM for Material Matching of BIM Elements and Material Passports. *Computing in Civil Engineering 2024*. DOI: `10.1061/9780784486122.064`

[12] Gao, L., Madaan, A., Zhou, S., Alon, U., & Liu, P. (2022). PAL: Program-aided Language Models. *arXiv preprint* `arXiv:2211.10435` (ICML 2023).

[13] Iversen, O., & Huang, L. (2025). Leveraging large language models for BIM-based automated compliance checking. *Automation in Construction*. DOI: `10.1016/j.autcon.2025.106707`


[14] Qwen Team. *Qwen3.5-9B model card*. [Hugging Face](https://huggingface.co/Qwen/Qwen3.5-9B).

[15] Qwen Team. *Qwen2.5-14B-Instruct model card*. [Hugging Face](https://huggingface.co/Qwen/Qwen2.5-14B-Instruct).

[16] Qwen Team. (2026). *Qwen4-35B-A3B model card*. [Hugging Face](https://huggingface.co/Qwen/Qwen4-35B-A3B).

[17] Hugging Face. *Supervised Fine-tuning Trainer*. [TRL Documentation](https://huggingface.co/docs/trl/main/sft_trainer).

[18] Hugging Face. *PEFT Integration*. [TRL Documentation](https://huggingface.co/docs/trl/peft_integration).

---

## 附录 A 后续工作与验收计划

| 顺序 | 工作与依赖 | 交付与验收 |
|---|---|---|
| 1. 冻结最小基准 | 复用 JT-11 七窗、GG-12 合成复核复算、JG-03 结构层厚度，另保留 JT-08 交集带洞口和面积守恒为计算控制。将现有夹具映射到统一 manifest、候选与参考标注。 | 同一任务生成两种数据视图。每条记录可追到模型、规则、工具及许可证。缺证、临界值、错误口径、版本过期、跨层同号均有固定案例。CLI 可重跑已纳入快照。 |
| 2. 获得实模参考并冻结划分 | 优先为 JT-11 窗台与防护、GG-12 防火门设计证据取得经授权的项目样本和独立依据。同步保存 Revit/IFC 取证清单、来源与复核成本。 | 两位标注者独立提交并保留分歧与裁决；按项目冻结主留出集，按规则族登记额外外推测试。派生任务无跨集泄漏。无发布许可的样本只参加内部评估。 |
| 3. 训练适配器并运行 H1/H2 | 先冻结零样本基线和评价口径，再运行 QA、QRA 与轨迹监督对照，完成固定 PAL 与 C2 消融。 | 交付可加载适配器、训练配置、数据清单和配对报告。保存分层计数、区间估计或样本不足说明，以及首次正式评价的失败快照。 |
| 4. 运行 H3 更新回归 | 复用 JT-11、GG-12 数据补证与更新台账，依次纳入数据、工具和程序更新。每轮运行直接目标、历史任务与未受更新针对的任务，留存审核投入。 | 每轮可追到请求、变更、观测与回退点。记录采纳、拒绝、回退、历史退化与负迁移。三类更新分别出表，多轮指标按已冻结分母汇总。 |
| 5. 整理投稿复现包 | 审核公开样本及规则片段的许可、脱敏记录、运行环境、工具版本、配置、报告和引用。补核文献检索与纳排记录。 | 第三方执行说明可从冻结输入生成主结果表，失败案例可定位，公开与受限样本均可核对范围。文献结论附可查的原文位置。 |

首批交付为统一任务清单、双视图样本、标注模板及零样本开发集报告。完成数据与模型选型后启动首轮 LoRA。投稿前补核文献检索清单、纳排记录及相应引文位置。项目任务见 [研究路线图](ROADMAP.md#论文基准与正式实验)。
