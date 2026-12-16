# BimDown Revit Add-in

A Revit add-in for bidirectional BIM data exchange via CSV files. Export building elements to structured CSV tables, modify them externally, and import changes back into Revit with automatic diff-based synchronization.

## Features

### Export

#### 补充导出到已有项目文件夹

1. 先在 Web 保存房间、轮廓和归户配置，关闭该项目。选择的是 Web 实际使用的解压目录。只有 ZIP 时先解压，勿把新 ZIP 直接解压覆盖已有工作目录。
2. 打开原 Revit 项目，在 BimDown 导出对话框勾选 **补充导出到已有项目文件夹**，浏览并选择包含 `_IdMap.csv`、`project_metadata.json` 和 `global/level.csv` 的根目录。选择需要补充的类别，点 **补充导出**。已有类别和原有网格也会刷新。补导不向 RVT 回写编号。
3. 完成后重新打开同一工作目录，复核墙线、门与房间的对应关系，按需重新提取轮廓并重算。原目录保留在同级 `<目录名>.backup-<时间>-<随机码>`，请预留磁盘空间。恢复时关闭项目，先把新目录改名留存，再将备份改回原目录名。

按原始 UUID 和楼层保留 Revit 编号，预留 Web 新增对象的编号。Web 专有文件（含 `project-config.json`）按原内容复制。新 ZIP 与每次补导均保存 `_RevitBase.zip` 作为下次比较用的原始 CSV 与 GeoJSON 快照，请保留它和可能存在的派生楼梯映射 `_PlacementMap.csv`。已有基线时，保留 Web 改过的单元格和几何要素，未改部分由 Revit 更新。旧项目首次补导没有基线，按映射保护 Web 新增行、扩展列、入户门标记和 Web 房间轮廓，无法识别对原生字段的所有历史修改。人工核查证据按旧修订另存至 `review-history/`，新模型需要重新核查。

只支持同名、同源、米制 Revit 项目。映射冲突、已映射楼层/房间/门消失或移层、导出报错、目录含链接或合并期间文件内容发生变化时停止更新。请先检查项目和归户关联。不同楼栋可能共享部分 UUID，请始终核对所选目录。补导成功后原 ZIP 不变。

Exports Revit model elements to CSV files organized by category:

| Category | Tables |
|----------|--------|
| Global | `level`, `grid` |
| Architecture | `wall`, `column`, `slab`, `space`, `door`, `window`, `stair`, `curtain_wall` |
| Structure | `structure_wall`, `structure_column`, `structure_slab`, `beam`, `brace`, `isolated_foundation`, `strip_foundation`, `raft_foundation` |
| MEP | `duct`, `pipe`, `cable_tray`, `conduit`, `mep_node`, `equipment`, `terminal` |

Each CSV uses `element.UniqueId` as the `id` field. Units are metric (meters, square meters, degrees).

### Import

Reads CSV files from a folder and performs a three-way diff against the current model:

- **Update** — CSV row `id` matches an existing element's UniqueId: parameters and geometry are updated
- **Create** — CSV row `id` not found in the model: a new element is created
- **Delete** — model element not present in any CSV row: element is deleted

**Supported element types (v1):** Level, Grid, Wall, Curtain Wall, Column, Slab, Space, Door, Window.

Each table is imported in a separate transaction, so a failure in one table does not affect others. Import order respects dependencies (levels before walls, walls before doors).

#### Type Auto-Creation

When importing elements that require specific family types (wall thickness, column profile, door/window dimensions), the importer automatically resolves or creates types:

- Searches for an existing type with matching parameters
- If not found, duplicates an existing type and modifies its parameters
- Naming convention: `BimDown_{dimension}` (e.g., `BimDown_200mm`, `BimDown_rect_400x400`, `BimDown_900x2100`)

#### Read-Only Fields

The following fields are computed by Revit and ignored during import:
`bbox_min_x/y/z`, `bbox_max_x/y/z`, `volume`, `area`, `length`, `height` (computed), `created_at`, `updated_at`, `material`.

### Batch Export

The `BatchExportApp` (registered as an `IExternalApplication`) supports headless batch export. Place a JSON config at `%TEMP%/bimdown-batch.json`:

```json
{"ModelPath": "C:\\path\\to\\model.rvt", "OutputDir": "C:\\output"}
```

Revit will export all tables on document open and terminate automatically.

## Project Structure

```
revit-addin/
├── ExportCommand.cs          # IExternalCommand for interactive CSV export
├── ImportCommand.cs          # IExternalCommand for interactive CSV import
├── BatchExportApp.cs         # IExternalApplication for headless batch export
├── CsvWriter.cs              # CSV serialization (with quote escaping)
├── CsvReader.cs              # CSV deserialization (symmetric with CsvWriter)
├── UnitConverter.cs           # Bidirectional unit conversion (metric ↔ Revit feet/radians)
├── GeometryUtils.cs           # Bounding box, polygon serialization/deserialization
├── Extractors/                # Field extractors for export (composable pipeline)
│   ├── IFieldExtractor.cs
│   ├── CompositeExtractor.cs
│   ├── ElementExtractor.cs    # Base fields: id, name, level_id, bbox, etc.
│   ├── LineElementExtractor.cs
│   ├── PointElementExtractor.cs
│   ├── PolygonElementExtractor.cs
│   ├── HostedElementExtractor.cs
│   ├── VerticalSpanExtractor.cs
│   ├── SectionProfileExtractor.cs
│   └── ...
├── Tables/                    # Table exporter definitions
│   ├── ITableExporter.cs
│   ├── TableExporter.cs       # Generic exporter using category + extractors
│   ├── GlobalTableExporters.cs
│   ├── ArchitectureTableExporters.cs
│   ├── StructureTableExporters.cs
│   └── MepTableExporters.cs
├── Import/                    # Import framework
│   ├── ITableImporter.cs      # Interface + ImportResult record
│   ├── TableImporterBase.cs   # Abstract base: collect → diff → dispatch
│   ├── DiffEngine.cs          # UniqueId-based three-way diff
│   ├── DiffResult.cs          # ToUpdate / ToCreate / ToDelete
│   ├── TypeResolver.cs        # Auto-create family types by dimension
│   ├── IdMap.cs               # Cross-table ID resolution for references
│   ├── GlobalImporters.cs     # Level, Grid importers
│   ├── ArchitectureImporters.cs # Wall, CurtainWall, Column, Slab, Space, Door, Window importers
│   ├── StructureImporters.cs  # Structure wall, column, slab, beam, brace, foundation importers
│   └── MepImporters.cs        # Duct, pipe, cable tray, conduit, equipment, terminal importers
├── BimDown.addin              # Revit add-in manifest
└── BimDown.RevitAddin.csproj
```

## Building

```bash
dotnet build BimDown.RevitAddin.csproj
# or specify Revit version:
dotnet build BimDown.RevitAddin.csproj -p:RevitVersion=2025
```

Requires the [Nice3point Revit API NuGet packages](https://github.com/Nice3point/RevitApi). Default target is Revit 2026 on .NET 8.

## 工程证据导出

勾选 **结构板** 后，恒厚单结构层楼板可补导 JG-03 的同测点候选。Revit 在顶底面都包含的同一 XY 检验连续实心竖直线段，记录坐标、顶底高程、坐标基准和不可提取原因。候选仍需逐板复核适用性和量测口径。

JT-12 的有效通行净宽可按已有量测记录补导。在 **门** 类别绑定四个实例共享参数：`BIMDown_DoorEffectiveClearWidth`（长度）、`BIMDown_DoorMeasuredOpeningAngle`（角度）、`BIMDown_DoorClearWidthLine`（文字）、`BIMDown_DoorClearWidthSource`（文字）。同一樘门的四项应来自同一次量测。导出时保留门实例标识、参数 GUID、米制净宽和角度，并作为网页待复核候选。

JT-11 可从 **窗** 类别的实例共享参数补导已有量测。绑定 `BIMDown_WindowSillClearHeight`（长度）、`BIMDown_WindowSillBasis`（文字，填 `finished-floor` 或 `walkable-surface`）、`BIMDown_WindowSillLocation`（文字）、`BIMDown_WindowSillSource`（文字）。网页按窗型核对起算面后允许带入，同部位防护另行复核。

JT-02 可从 **房间** 类别的实例共享参数补导已有完成面净高分析。绑定 `BIMDown_RoomMinimumFinishedClearHeight` 和 `BIMDown_RoomLowClearanceThreshold`（长度）、`BIMDown_RoomUsableArea` 和 `BIMDown_RoomLowClearanceArea`（面积）、`BIMDown_RoomClearHeightBoundary` 和 `BIMDown_RoomClearHeightSource`（文字）。同一房间的最低净高和两项面积使用同一完成面使用面积边界。低净高面积按严格低于所填阈值统计，可填零。净高分析应涵盖装修完成面、梁下、吊顶和其他实际限制，并填写可定位的分析图号或记录编号。勾选「房间」导出后，候选写入 `engineering_evidence.json` 的 `roomClearHeightSample`，供网页逐房间复核。

机电连接件按 `cn-*` 编号，随对应设备、末端或机电节点写入同一目录。导出连接件时，请同时勾选对应的宿主类别。

- **钢筋保护层设计设置**随结构楼板、梁、结构柱和结构墙导出。板、梁、柱读取顶面、底面和其他面；墙读取外侧、内侧和其他面。每个面保留配置距离（mm）、保护层类型 UniqueId、Revit 原参数及提取状态。墙内外侧以 Revit 墙体朝向为准。未设置及类型引用无法解析分别保留。该字段用于复核模型设计配置，实物保护层仍需独立量测。
- **结构混凝土强度等级**随结构板、结构墙、结构柱和梁导出。板墙优先采用已指定的结构材料层，未指定时可识别唯一的结构功能层。梁柱采用 Revit 实例的 `StructuralMaterialId`。材料上的文本共享参数 `BIMDown_ConcreteStrengthGrade`、`BIMDown_ConcreteGradeBasis`、`BIMDown_ConcreteGradeSource` 随材料标识和绑定依据一起导出。Revit 结构资产的抗压参数另保留内部原值，用于查证来源。等级核查采用明确填写的设计等级。

在 Revit 附加模块的 BimDown 导出窗口按需勾选楼层、房间、结构板、门或窗。未填写扩展名时自动保存为 `.zip`，也可以明确填写 `.bimdown`。两者都是 ZIP 归档。工程证据与网格选项独立。解压后可在根目录查看 `engineering_evidence.json`。每包生成独立的工程版本，和同包 `project_metadata.json` 中的 `engineering_revision` 匹配。每条观测带 BIMDown 的目录、表、短 ID 和 Revit UniqueId。

导出弹窗与证据里的 `roomExport` 会记录宿主建筑房间、已放置房间、正面积房间、CSV 记录、楼层绑定和有效轮廓的数量。未勾选房间、宿主没有建筑房间、房间未放置或没有正面积、缺楼层绑定及轮廓提取失败各有状态。链接实例和机电空间单独计数。模型核查的 **工程证据预检** 会显示该总览。

- **楼层**记录 Revit 标高、项目标高和相邻标高候选。等标高出现多条记录时保留配对待定。
- **房间**记录名称、编号、部门、Revit 房间面积和未约束高度。有效房间的完成面边界写入所属楼层的 `space.geojson`，保留单外环和内部洞口。坐标为 Revit 宿主模型内部 XY、单位为米。曲边记录为 Revit 折线近似。断开、自交、相触或多个独立外环的房间保留诊断。墙中线、产权套界和净高分析需单独核定。
- **结构板**记录板型、名义厚度、复合层功能及各型层厚度、结构材质层与可变层索引。实际施工类型、悬挑状态及有效结构层厚度需复核。
- **楼板和屋面实体面**在勾选建筑板、结构板或屋面时输出顶底面和三维边界环，包含洞口和曲线离散化标记。标高以宿主内部坐标为基准，单位为米。每侧记录提取状态。实体面可用于定位和复核，完成面净高和上盖资格需另外取证。
- **墙体实体侧面**随建筑墙、结构墙及幕墙类别导出。观测保留 Revit 墙种类、类型功能、结构用途和类型标识，记录两侧三维边界环、边界点标高范围及提取诊断。Revit API 无法提取的侧面显示为缺证。内外侧遵循墙体建模方向，建筑外围和产权边界需另行复核。
- **柱水平实体面**随建筑柱和结构柱导出。按朝上、朝下保留可取得的水平实体面、各面标高和三维边界环。多段或多实体的柱可以有多个标高。缺少可用水平面时保留诊断，指定标高处的测算截面需另行复核。
- **Revit 面积方案**通过 `revit_area_plans.json` 导出宿主项目的 Area 对象、方案类别、BIMDown 标高绑定、面积参数原值、二维边界和来源。用于核算时应勾选楼层类别。总建筑面积方案的对象可经人工选定和复核后作为差额法幢总量来源。
- **门**记录名义尺寸、类型、开启操作和宿主标识。防火属性保留 Revit「耐火等级」原文，可通过门类别绑定的 `BIMDown_DoorSelfClosing` 是/否共享参数记录自闭配置。实例值和类型值分别保留，自动标记冲突。门两侧房间按 Revit 项目阶段导出，建议同时勾选楼层、房间和门，以便绑定到对应楼层的房间记录。未绑定时保留可用的 Revit 房间标识。Revit 返回空侧时仍需确认实际空间。门用途、适用阶段及有效通行净宽需复核。
- **窗**记录 Revit 实例的窗台和窗头参数，单位为米，并记录可用的窗族、类型、宿主及标高引用。缺失参数保留为空，合法的零值照常导出。网页的 JT-11 诊断可显示待复核的窗台参数。外窗适用性、完成地面或可踏面起算的窗台净高及同部位防护需逐窗复核。
- **护栏**记录 `Railing.GetPath` 的原始路径和可用宿主。多段路径全量保留，曲边附离散采样标记，坐标使用 Revit 宿主内部 XYZ，单位为米。护栏用途、实际构造、边侧和覆盖范围继续由工程人员复核。
- **楼梯**在勾选楼梯时补导 `stair_run` 梯段和 `stair_landing` 平台，并保留同一楼层目录中的 `stair` 宿主关系。直梯段提供定位轴线，可提取的平台提供平面轮廓和相对标高。多层组通过 Revit 放置楼层、同组成员、上下层高差及全部子构件校验后，分别导出到实际放置楼层。派生梯段按楼层标高差平移 Z，平台保留相对本层的高差。派生记录保留源构件和标高关联，供逐层核查。绑定不足的组保留待确认状态。GG-07 的实际最低净空、适用性及障碍覆盖需另行复核。

如需运行模型核查，在同一导出包内按证据契约补充经复核的 `measurements`、`applicability`，以及相应的 `clearHeightAreas`、`doorUses`、`windowGuards` 或 `spaceRelations`。逐对象保留量测口径和依据。模型重新导出后需复核记录与新版本是否对应。面积分摊的房间归属、受益范围和计入系数继续在项目配置中审核。 [工程证据契约](../spec/engineering_evidence.schema.yaml) · [导出开发清单](../research/BIMDown数据导出待开发.md)

## Installation

Copy `BimDown.addin` to `%AppData%\Autodesk\Revit\Addins\{version}\` and update the `<Assembly>` path to point to the built DLL.

## 工程量清单导出

选中相应主体、房间、门窗及机电节点表。插件读取 Revit 实例计算面积、体积、墙类型功能、材质和房间四项装修做法。以下可选值使用同名实例共享参数，文本须填入可定位的来源或实际编码。

| 类别 | 参数与口径 |
|---|---|
| 主体 | `BIMDown_Zone`、`BIMDown_Pour`（文字） |
| 房间 | `BIMDown_RoomFinishHeight`（长度）、`BIMDown_RoomFinishHeightSource`（文字），用于墙面装修。另以 `BIMDown_RoomOpeningInventory`（文字）记录本房间不同门窗的核定总数，无门窗填 0 |
| 门窗 | `BIMDown_DeductionWidth`、`BIMDown_DeductionHeight`（长度）和 `BIMDown_DeductionSource`（文字）。导出时同时勾选房间，保留各阶段两侧关联 |
| 机电节点 | `BIMDown_AccessoryKind`、`BIMDown_Specification`、`BIMDown_Connection`、`BIMDown_PressureClass`（文字）。规格可取实例计算尺寸，类别可取族名 |

IFC 自定义属性按相同名称映射。房间装修做法可用 `BIMDown_FloorFinish`、`BIMDown_BaseFinish`、`BIMDown_WallFinish`、`BIMDown_CeilingFinish`。 [算量规则及对账](../cli/src/qto/README.md#revit-与-ifc-取量)

## 数据集增强导出 v7

在 Revit 常规导出窗口勾选「数据集增强」及需要的类别，建议同时选择楼层及宿主类别。默认关闭，补充导出不可选。仅处理宿主文档，增加 [dataset_context](../spec/dataset_context.schema.yaml) 清单和逐对象 JSONL。源包含原始标识、定义名、参数值、共享数值参数 GUID、链接实例名称和原有项目数据，应保留在受控环境内。参数为模型观测，不代表复核量测。后续处理见 [CLI](../cli/src/bim-dataset/README.md)。

[共用清单](../cli/src/bim-dataset/revit-profile.json) 配置 32 张对象表：27 张原有原生表，加上 `stair`、`stair_run`、`stair_landing`、`opening` 和 `connector`。修改清单后需重新构建插件及 CLI；CLI 继续接受旧版 v1/v2/v3/v4/v5/v6 增强包。

- **原生行与派生行。** 原生行带 `origin: "element"`，以 Revit UniqueId 绑定 `_IdMap.csv`；关系 `instanceOf`、`hostedBy`、`belongsToLevel` 来自 Revit API。平台的 `hostedBy` 也识别楼梯梯段/平台的所属楼梯和洞口的宿主。派生行带 `origin: "derived"`、`derivation` 和 `derivedFrom`（原生源对象 UniqueId），不带参数副本：多层楼梯组按放置楼层展开的梯段、平台和楼梯本体（`stair-placement`，键在 `_PlacementMap.csv`），楼板内环派生洞口（`slab-opening`），以及设备、末端和附件端口（`connector-port`，后两者在 `_IdMap.csv`）。派生行不是额外的原生实例，不计入原生关系的分母。
- **带类型的数值参数。** 长度参数仍同时写 `feet` 与 `metres`。白名单新增面积、体积、角度、无量纲数、整数和是/否：原生内置参数按清单的 `typedInstance` 逐项读取；共享参数按实际存储类型与数据类型分类（不按名称），数值采集长度、面积、体积、角度、数和整数/布尔，文本见下条，其他类型不采集。每条带 `kind`、`unit`、`status`、`raw` 与换算后的 `value`（面积 m²、体积 m³、角度 rad、无量纲 `1`、整数 `count`、布尔 `bool`）。`present` 以外的状态保留空值，不补零。主机面积、体积、房间面积等仍只是 Revit 原始定义，不替代完成面、可使用面积或工程复核量测。
- **白名单文本属性与共享文本（v4）。** 内置文本按清单 `textInstance`/`textType` 读取并标注角色：`attribute` 表示可经 CLI 规范化后进入文本候选（当前为门的耐火等级原文、开启操作、构造类型、面层与框材，墙类型的 `Fire Rating` 原文，以及房间用途、部门与四项装修做法）；`raw` 表示仅保存在私有源包。共享文本参数按 GUID 与纯文本/多行文本数据类型采集，值可为显式空字符串。文本记录带 `kind: "text"`、`unit: "text"`、`raw: null` 与原始 `value`；未设置时 `value` 为 null。URL 类共享文本不采集，房间名称、编号、注释、标记等标识性字段不在白名单内。文本均为模型原始录入，不是工程复核结论。
- **多专业工程物理量（v5）。** 在 v3 的面积、体积、角度等基础上，新增流量 `flow`（m³/s）、速度 `velocity`（m/s）、压力 `pressure`（Pa）、比摩阻 `friction`（Pa/m）、粗糙度 `roughness`（m）、功率/得热 `power`（W）与功率密度 `powerDensity`（W/m²）。白名单读取风管流量与附加流量、风速、动压、压降、比摩阻及类型粗糙度；管道流量、流速、粗糙度；管件压降；末端实例流量及类型最大/最小流量；房间照明/电力设计及实际负荷、对应功率密度和人员总/显热/潜热得热。共享参数按实际 HVAC/管道等数据类型同样分类采集。规范值由 Revit `UnitUtils.ConvertFromInternalUnits` 换算，同时保留内部 `raw`；零值与未设置分开。负荷、得热、流量等可能是设计参数、计算值或零值，不证明实测性能、水力平衡或规范达标。
- **热工与房间负荷密度（v7）。** 清单新增 `typedInstanceSince7`/`typedTypeSince7`，仅 v7+ 要求这些字段，旧包仍按各自版次校验。新增 `thermalResistance`（m²K/W，Revit 解析热阻）、`heatTransferCoefficient`（W/m²K，解析传热系数）、`thermalMass`（J/m²K，按面积热容 `HeatCapacityPerArea`，不是按质量比热容）、`coolingLoadDensity`/`heatingLoadDensity`（W/m²，计算冷/热负荷密度）与 `airflowDensity`（(m³/s)/m²，计算送风量密度）。白名单读取墙/幕墙/结构墙/板/结构板/屋顶/天花类型的解析热阻、传热系数、按面积热容及吸收比；门/窗类型的解析热阻、传热系数、太阳得热系数与可见光透射比（后四类无量纲参数沿用 `number`）；房间的计算冷/热负荷密度、计算送风密度及吊顶静压箱照明系数（`Factor` 作为无量纲 `number`）。值为 Revit 解析/计算参数，未设置不等同于零；不能据此断言围护结构合规、负荷计算完成或设备选型成立。
- **覆盖与缺口统计。** `coverage` 按检查候选数、导出器原始输出行、被表条件过滤数及提取失败数记录每张已尝试的表，并列出 `nativeRows`、`derivedRows`、`failedRows` 与按派生类型汇总。显式洞口只计原生部分，楼板内环行计入派生。`emitted` 是流水线后续展开/移除前的原始行数，例如宿主未导出的连接件会被移除。未纳入增强契约的表（如 `mesh`）列在 `unprofiledTables`。这些计数只说明本次导出检查范围，不证明源模型完整。
- **链接实例描述（v6）。** `linkedInstances` 列出宿主文档中的 `RevitLinkInstance`：实例与类型标识、链接文件状态、是否已加载、已加载文档标题及总变换（平移换算为米，基向量为 Revit 原始方向）。不打开或导出链接文档内容。v6 起 CLI 将宿主链接实例投影为独立的局部 `E#` 图节点（类别“链接模型”），输出类型关系、受控 `LinkedFileStatus` 状态题及有变换时的平移向量长度题；标题、原始标识与旋转基向量不进入候选，也不建立链接文档内部构件的关系。v1–v5 导出保持各自冻结的候选投影，不新增链接题。

CLI 评审输出只把角色为 `attribute` 的内置文本转为 `text-attribute` 候选，并先剔除空值、控制字符、过长文本、路径/URL/邮箱样式、UUID、长数字串和文件扩展名样式；规范化仅去除首尾空白并合并水平空格。其余原文只留在受控的私有源包，供补证或后续受控标注。共享文本永不生成候选。该过滤是保守卫生措施，不构成匿名化证明。
