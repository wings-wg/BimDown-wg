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
