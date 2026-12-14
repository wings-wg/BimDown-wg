# BIMDown QTO / BOQ 模块（工程量清单提取与扣减核算）

本模块基于 BIMDown 工程数据与仓库共用工程分析框架（C1 规则语义 / C2 可计算性诊断 / C3 受控执行、守恒验证与离线复算），提供纯函数算量核、CLI 命令与可追溯的 BOQ 报告。

## 已实现能力

- **S1 模型适配**（`model-adapter.ts`）：读取 BIMDown 目录或 ZIP，归一化建筑/结构/空间/机电表（`wall`、`structure_wall`、`slab`、`structure_slab`、`structure_column`、`beam`、`space`、`pipe`、`duct`、`cable_tray`、`conduit`、`equipment`、`terminal`、`door`、`window`、`opening`），按 `scope/table/id` 唯一索引并保留 `observed / derived / confirmed` 出处。缺失维度不静默补默认值。
- **C1 规则包校验**（`rule-schema.ts`）：校验 `qto-rule-set/v1` Schema、审核状态（`reviewed` 才允许执行）、互斥分组（`exclusiveGroup`）、材质/标号/房间名/系统/管径分档匹配与洞口扣减阈值策略。
- **C2 执行前诊断**（`diagnose.ts`）：复用 `cli/src/engineering/feasibility.ts` 九态模型与 Worklist，拦截未审核规则、缺尺寸、缺混凝土标号、缺密度、孤立洞口、超界洞口、重叠洞口（`reject` 策略）、未归类构件、同组双规则冲突、`top_attach_id` 及冗余房间（`redundant`）。
- **S2 纯计算核**（`deduction-core.ts`、`slab-deduction.ts`、`quantity-core.ts`）：
  - 墙体净体积/净面积（支持 `rect / round / arch` 墙洞、单孔阈值审计、2D 矩形精确并集去重扣减）；
  - 楼板净体积/净面积（基于 JSTS 的板内环、板洞及跨层竖井 `shaft` 2D 裁剪与并集扣减）；
  - 柱体积、梁净长（`cut_length`）体积、钢构件理论重量、门窗统计；
  - 房间装饰装修（地面面积、天棚面积、踢脚线净长、内墙面净面积）；
  - 机电管网与设备（3D/2D 延长米、矩形/圆形风管展开面积、圆形/矩形保温层体积、设备/末端台套数）。
- **C3 守恒门禁、证据图与离线复算**（`conservation.ts`、`execute.ts`、`diff.ts`、`replay.ts`）：
  - 单构件守恒与非负校验、互斥组唯一性校验、模型全量覆盖校验、跨维度汇总守恒校验；
  - 复用 `cli/src/engineering/evidence-graph.ts` 生成并校验无环证据图；
  - 支持跨模型版本与跨算量口径的 `qto-diff` 对比；
  - 支持脱离原模型目录的 SHA-256 离线复算包（`qto-replay/v1`）。

## CLI 示例

从仓库根目录构建后（`npm run build --workspace=cli`）：

```bash
# 1. 执行前 C2 诊断
node cli/dist/cli.js qto-diagnose sample_data/qto-example/model \
  -r sample_data/qto-example/qto-rules.json

# 2. 执行核算、守恒校验并生成离线复算包
node cli/dist/cli.js qto-run sample_data/qto-example/model \
  -r sample_data/qto-example/qto-rules.json \
  -f markdown \
  --replay-bundle /tmp/qto-replay.json

# 3. 脱离原模型目录验证并离线复算
node cli/dist/cli.js qto-replay /tmp/qto-replay.json

# 4. 对比两份 QTO 报告（模型版本或口径差异）
node cli/dist/cli.js qto-diff /tmp/qto-base.json /tmp/qto-cand.json -f markdown
```

## Revit 与 IFC 取量

CLI 和网页读取同一版本的 `engineering_evidence.json`，按目录、表和 ID 关联 `observations[].qto`。支持楼层目录和 `global` 跨层构件，跨层构件按底层归集一次。兼容 `types` 与 `global` 中的类型表。

- 实体量对账。墙、板、梁、柱几何公式保留推导量。展开清单可查看原生量、差额及超过容差的复核提示。默认绝对容差为 0.000001，按清单输出单位比较。柱毛体积和净体积可能存在口径差异。经审核选用 `model.net-volume` 时直接读取原生体积，适用于基础等主体，禁止重复设置洞口扣减。
- 装修。规则的 `match.finishIn` 按公式匹配地面、踢脚、墙面或天棚做法。新版房间观测缺对应做法时阻断，墙面还要求有来源的装修高度。已填写的房间扣减量优先。自动扣减须有房间门窗总数，且与同层绑定的不同门窗数量一致。各门窗须有有效尺寸和来源，踢脚只扣门宽。跨阶段关系冲突时需人工复核。
- 分类。使用 `functionIn`、`zoneIn`、`pourIn` 筛选，JSON 的 `byConstructionSection` 按区和浇筑段汇总。对 `mep_node` 用 `mep.unit-count`，可组合 `subTypeIn`、`specificationIn`、`connectionIn`、`pressureClassIn`、`materialIn`、`systemTypeIn`。IFC 转换生成的拓扑连接点排除在实物计数外。
- IFC 读取实例 BaseQuantities 或 Qto_*BaseQuantities 的 NetVolume、NetSideArea、NetArea、NetSurfaceArea，优先使用量的显式单位，缺省按项目对应维度的 SI 单位。缺单位、重复量或未支持的单位保留缺项。墙属性读取 Pset_WallCommon.IsExternal，装修读取 Pset_SpaceCoveringRequirements 或 BIMDown_ 前缀实例属性。与 Revit 同名的扩展属性需使用 IfcLengthMeasure、IfcAreaMeasure、IfcPlaneAngleMeasure 或文本类型。JT-02、JT-11、JT-12 的 IFC 候选按单个源 Express ID 绑定，仍需复核。

## 边界与限制

- 仓库内置的 `sample_data/qto-example/qto-rules.json` 为验证计算与扣减链路的合成规则，不代表对任何现行国家清单或地方定额规范效力的确认。
- 当前不支持 `top_attach_id` 屋面/斜板裁剪墙体及复杂三维斜交实体布尔扣减（遇到 `top_attach_id` 时在 C2 显式标记 `unsupported-tool`）。
- 房间装饰扣减依赖显式确认的完成面净高、踢脚线扣门宽及墙面洞口扣减量，不自动将层高视为完成面净高。
