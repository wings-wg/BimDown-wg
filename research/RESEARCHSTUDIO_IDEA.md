# ResearchStudio-Idea 在 BIMDown 中的使用

项目级 Codex 技能包括 **Paper-Search**（文献检索）、**Scoop-Check**（逐项核对与既有研究的重叠）、**IdeaSpark**（带文献依据和证伪方案的研究提案）。此入口服务论文研究，适用于相关工作、贡献核查和实验设计。[上游技能与论文](https://github.com/microsoft/ResearchStudio/tree/d3a476b1263c34fe7e68a741d20d32ff9e0e63da/ResearchStudio-Idea)

## 安装与检查

在 BIMDown 仓库根目录使用 Node.js、Python 3.10 或更新版本，以及 Codex 自带的 `skill-installer`。

```powershell
npm run research:idea -- setup
npm run research:idea -- check
```

如果 `python` 和 `python3` 都不在 PATH，给 `setup` 传入 `--python <python.exe 的完整路径>`。如果通过自定义路径安装了 `skill-installer`，传入 `--installer <install-skill-from-github.py 的完整路径>`。安装时从上游固定提交获取缺少的技能并保留已有技能目录，Python 依赖放在 `.data/researchstudio-idea/venv`。需要联网做公开文献检索。默认可尝试匿名连接；遇到限流或仅能取得摘要时，记录实际来源和获取状态。PDF 提案卡可选用 XeLaTeX 或 Tectonic，Markdown 提案可直接阅读。

## 从 Codex 开始

在本仓库的 Codex 会话中用 `$` 选择技能，然后引用本页的研究简报。首次安装后可以在下一轮使用；若技能列表尚未刷新，重新打开 Codex 项目。[Codex 项目技能目录](https://developers.openai.com/codex/skills)

| 任务 | 可以直接发送给 Codex 的指令 |
|---|---|
| 查相关工作 | `$paper-search 按 research/RESEARCHSTUDIO_IDEA.md 的研究简报，检索 BIM 自动合规核查、规则生成和缺证处理。优先复核最接近的原始论文，保留 DOI、来源和检索日期。` |
| 检查贡献重叠 | `$scoop-check 使用 research/RESEARCHSTUDIO_IDEA.md，审查“按工程证据契约做执行前可计算性诊断”这项主张。按问题、机制、证据验证方式和应用范围比较最接近的先行工作。` |
| 设计实验 | `$idea-spark 使用 research/RESEARCHSTUDIO_IDEA.md，为 JT-11 生成一个可证伪的研究提案。使用已实现的 BIMDown 导出、核查和离线复算能力，预算限定为本机运行、现有模型与合成用例。` |

Windows 中通过 `npm run research:idea -- paper-search` 或 `npm run research:idea -- idea-spark` 调用对应 Python 入口，参数交给上游脚本。Scoop-Check 从 `.agents/skills/paper_search` 调用检索。核对论文全文时可直接使用出版方全文；运行上游 `fetch_paper.sh` 时使用 Bash，并将它的输出目录设到 `.data/researchstudio-idea/` 内。

直接做一次公开文献检索并保留原始 JSON。

```powershell
npm run research:idea -- paper-search --query "BIM automated rule checking architectural knowledge" --start-year 2020 --end-year 2026 --max-papers 5 --sources crossref --json .data/researchstudio-idea/bim-literature.json
```

IdeaSpark 的 `next` 输出当前步骤，由 Codex 按上游 `host-runbook.md` 完成模型任务并继续。每次使用新的绝对运行目录，可放在 `.data/researchstudio-idea/runs/` 下。检索和模型输入使用公开研究问题、公开论文或合成案例。真实项目数据和内部工作簿的评估保留在本地。

## BIMDown 研究简报

**研究问题**　住宅模型核查中，能否在执行前判断当前模型是否具备符合工程口径的证据，并在补证后得到可独立复算的结果？

- **工程数据表达**　比较相同模型的基础导出与带工程证据导出。核对作用域 ID、单位、量测基准、来源和工程版本，记录每项信息对绑定和追溯的影响。
- **PAL 可计算性与受控执行**　C1 保留条款条件、阈值与例外，C2 检查工程证据与工具条件，C3 执行经审核的计划并输出可离线复算的报告。可将 LLM 直接回答、程序生成、固定工具加人工计划纳入对照，并分别消融口径或执行前检查。
- **反馈更新**　用历史任务和预先留出的规则与模型情形，对照冻结版与经审核更新版。记录覆盖率增量、旧任务回归和人工投入。此项作为待验证假设。

**首个案例**　JT-11 固定规则、模型和计算工具，比较基础导出、加入原始窗台参数、加入独立复核后的适用性和工程量测三组。已有真实项目验证表明原始窗台参数可以逐窗追溯，适用性待复核时保留无法判断。后续用独立标注统计错误放行、错误阻断、正确执行覆盖率和复算一致性。[实验设计](ROADMAP.md#三项贡献的实验设计) · [JT-11 现有验证](STATUS.md#jt-11-外窗防护条件核查)

**种子文献**　以原始 PAL、ARCEAK 的规范信息提取和核查代码生成、LLM 与 Revit 核查脚本集成为起点，再检索不同术语下的工程证据质量、缺证诊断和独立复算研究。[PAL](https://proceedings.mlr.press/v202/gao23f.html) · [ARCEAK](https://arxiv.org/abs/2501.14735) · [LLM-Driven Code Compliance Checking](https://arxiv.org/abs/2506.20551)

写作时逐项保留主张、最接近的原文位置、重叠机制、可验证差异和实验结果。创新性评价按建筑信息化文献和领域人工复核确认。可将经核对且可公开的文献表和实验设计纳入 `research/`；原始检索和未审核的提案放在 `.data/researchstudio-idea/`。
