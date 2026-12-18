using Autodesk.Revit.DB;
using BimDown.RevitAddin.Geojson;
using BimDown.RevitAddin.Tables;

namespace BimDown.RevitAddin;

/// <summary>
/// Pure (UI-free) BimDown export pipeline. Lives outside <see cref="ExportCommand"/>
/// — which implements IExternalCommand and therefore drags in RevitAPIUI.dll — so it
/// can be exercised by headless TUnit tests that only have RevitAPI.dll available.
/// </summary>
internal static class ExportPipeline
{
    /// <summary>
    /// Runs the full export pipeline to the specified directory.
    /// Returns the number of exported tables and any errors encountered.
    /// </summary>
    internal static (int TableCount, List<string> Errors, Engineering.EngineeringEvidenceExporter.RoomExportSummary? RoomExport) RunExport(
        Document doc, ExportSettings settings, string outputDir, DatasetLinkExport? links = null, int depth = 0, string[]? placementPath = null)
    {
        var child = depth > 0;
        if (!child && settings.DatasetContext && settings.DatasetLinks)
            links = new DatasetLinkExport(doc, outputDir, settings.EnabledTables, settings.DatasetVerticalSegments, settings.DatasetSolidOverlaps);
        var enabled = settings.EnabledTables;
        var engineeringRevision = Guid.NewGuid().ToString("N");
        var sourceRevision = Engineering.EngineeringEvidenceExporter.ReadSourceRevision(doc);

        ITableExporter[] allExporters =
        [
            // Global
            new LevelTableExporter(),
            new GridTableExporter(),
            // Architecture
            ArchitectureTableExporters.Wall(),
            ArchitectureTableExporters.Column(),
            ArchitectureTableExporters.Slab(),
            ArchitectureTableExporters.Space(),
            ArchitectureTableExporters.Door(),
            ArchitectureTableExporters.Window(),
            ArchitectureTableExporters.Stair(),
            StairTableExporters.Run(),
            StairTableExporters.Landing(),
            ArchitectureTableExporters.CurtainWall(),
            ArchitectureTableExporters.Roof(),
            ArchitectureTableExporters.Ceiling(),
            ArchitectureTableExporters.Opening(),
            ArchitectureTableExporters.Ramp(),
            ArchitectureTableExporters.Railing(),
            ArchitectureTableExporters.RoomSeparator(),
            // Structure
            StructureTableExporters.StructureWall(),
            StructureTableExporters.StructureColumn(),
            StructureTableExporters.StructureSlab(),
            StructureTableExporters.Beam(),
            StructureTableExporters.Brace(),
            StructureTableExporters.Foundation(),
            // MEP
            MepTableExporters.Duct(),
            MepTableExporters.Pipe(),
            MepTableExporters.CableTray(),
            MepTableExporters.Conduit(),
            MepTableExporters.MepNode(),
            MepTableExporters.Equipment(),
            MepTableExporters.Terminal(),
            new ConnectorTableExporter(),
        ];

        var exporters = allExporters.Where(e => enabled.Contains(e.TableName) ||
            (enabled.Contains("stair") && e.TableName is "stair_run" or "stair_landing")).ToArray();
        ITableExporter[] withMesh = settings.ExportMesh
            ? [.. exporters, new MeshExporter()]
            : exporters;

        var idGen = new ShortIdGenerator();
        var errors = new List<string>();
        var meshFallback = new MeshFallbackSet();

        foreach (var exp in withMesh)
        {
            if (exp is TableExporter te)
                te.MeshFallback = meshFallback;
        }

        if (settings.Supplement != null)
            settings.Supplement.Seed(idGen);
        else
        {
            if (!child) EnsureParameter(doc, errors);
            SeedIds(doc, idGen, errors);
        }
        var exportStats = new Dictionary<string, Tables.ExportStats>();
        var results = settings.DatasetContext ? new Dictionary<string, int?>() : null;
        var exported = ExportTables(doc, withMesh, errors, settings.DatasetContext ? exportStats : null, results);
        RunStep("Stair placements", errors, () => StairPlacementExporter.Expand(doc, exported));
        // Capture native identities before IDs are replaced. Do not expand engineering evidence scope.
        if (settings.DatasetContext)
            foreach (var table in exported.Where(t => DatasetContextExporter.Supports(t.Exporter.TableName)))
                foreach (var row in table.Rows)
                    row["_dataset_uid"] = row["id"];

        // ID remapping in two passes so references resolve regardless of table order:
        //   1. assign global ids (level, grid)
        //   2. resolve level references (targets now assigned) → enables partitioning
        //   3. assign partitioned ids using the resolved level → directory
        //   4. resolve remaining references (host_id, node ids) after every id exists
        AssignGlobalIds(exported, idGen);
        ResolveLevelReferences(exported, idGen);
        var levelIndex = BuildLevelIndex(exported);
        AssignPartitionedIds(exported, idGen, levelIndex);
        AssignConnectorIds(exported, idGen);
        ResolveOtherReferences(exported, idGen);

        if (settings.ExportMesh)
        {
            ExportMeshFiles(outputDir, exported, idGen, errors);
            ExportFallbackMeshFiles(doc, outputDir, exported, idGen, meshFallback, errors);
        }

        WriteCsvs(outputDir, exported, levelIndex, errors);
        WriteIdMap(outputDir, idGen);
        if (!child)
        {
            // Room feature evidence is independent of mesh export and precedes row mutation by WriteGeometry.
            RunStep("Area feature evidence", errors, () =>
                Area.AreaFeatureExporter.Write(doc, outputDir, idGen.Mappings, idGen.GetDirectory, errors));
            RunStep("Revit area plan evidence", errors, () =>
                Engineering.RevitAreaPlanExporter.Write(doc, outputDir, engineeringRevision, idGen.Mappings));
        }
        Engineering.EngineeringEvidenceExporter.RoomExportSummary? roomExport = null;
        IEnumerable<Engineering.ExportObject> SourceObjects(string key) =>
            exported.SelectMany(table => table.Rows
                    .Where(row => row.ContainsKey(key))
                    .Select(row => new Engineering.ExportObject(
                        new Engineering.ObjectRef(table.Exporter.IsGlobal ? "global" : GetPartitionDir(row, levelIndex),
                            table.Exporter.TableName, row["id"]!), row[key]!, row)));
        if (!child)
            RunStep("Engineering evidence", errors, () =>
                roomExport = Engineering.EngineeringEvidenceExporter.Write(doc, outputDir, engineeringRevision, sourceRevision,
                    SourceObjects("_engineering_uid"),
                    enabled.Contains("space"), enabled.Contains("level")));
        if (settings.DatasetContext)
            RunStep("Dataset context", errors, () => DatasetContextExporter.Write(doc, outputDir,
                engineeringRevision, SourceObjects("_dataset_uid"), enabled, errors.Count, exportStats, results!, links, depth,
                settings.DatasetVerticalSegments, settings.DatasetSolidOverlaps, placementPath));
        if (!child) WriteGeometry(outputDir, exported, levelIndex, errors);
        WriteMetadata(outputDir, doc, engineeringRevision, errors);
        if (!child && settings.WriteIdsToModel && settings.Supplement == null)
            WriteIdsToModel(doc, idGen, errors);

        return (exported.Count, errors, roomExport);
    }

    static void EnsureParameter(Document doc, List<string> errors)
    {
        using var tx = new Transaction(doc, "BimDown: Ensure parameter");
        tx.Start();
        try
        {
            BimDownParameter.EnsureParameter(doc);
            tx.Commit();
        }
        catch (Exception ex)
        {
            tx.RollBack();
            errors.Add($"Parameter setup: {ex.Message}");
        }
    }

    static void SeedIds(Document doc, ShortIdGenerator idGen, List<string> errors)
    {
        foreach (var category in BimDownParameter.AllCategories)
        {
            RunStep($"ID seed ({category})", errors, () =>
            {
                var collector = new FilteredElementCollector(doc)
                    .OfCategory(category)
                    .WhereElementIsNotElementType();
                idGen.SeedFromModel(collector.OrderBy(e => e.Id.Value).ToList());
            });
        }
    }

    static List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> ExportTables(
        Document doc, ITableExporter[] exporters, List<string> errors, Dictionary<string, Tables.ExportStats>? stats, Dictionary<string, int?>? results)
    {
        var exported = new List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)>();
        foreach (var exporter in exporters)
        {
            if (results != null) results[exporter.TableName] = null;
            RunStep(exporter.TableName, errors, () =>
            {
                var rows = exporter.Export(doc);
                if (stats is not null && exporter.LastStats is { } coverage) stats[exporter.TableName] = coverage;
                if (exporter.TableName is "level" or "space" or "slab" or "structure_slab" or "roof" or "door" or "window"
                    or "stair" or "stair_run" or "stair_landing" or "railing" or "wall" or "structure_wall" or "curtain_wall"
                    or "column" or "structure_column" or "beam" or "foundation" or "mep_node")
                    foreach (var row in rows)
                        if (row.GetValueOrDefault("id") is { Length: > 0 } uid) row["_engineering_uid"] = uid;
                if (rows.Count > 0)
                    exported.Add((exporter, rows));
                if (results != null) results[exporter.TableName] = rows.Count;
            });
        }
        return exported;
    }

    // Pass 1: assign short ids for global tables (level, grid).
    static void AssignGlobalIds(
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        ShortIdGenerator idGen)
    {
        foreach (var (exporter, rows) in exported)
        {
            if (!exporter.IsGlobal) continue;
            foreach (var row in rows)
                idGen.AssignRowId(exporter.TableName, row, "global");
        }
    }

    // Pass 2: resolve level references on every row (level targets assigned in pass 1).
    static void ResolveLevelReferences(
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        ShortIdGenerator idGen)
    {
        foreach (var (_, rows) in exported)
            foreach (var row in rows)
                idGen.ResolveLevelReferences(row);
    }

    // Pass 3: assign short ids for partitioned tables using the resolved level id.
    static void AssignPartitionedIds(
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        ShortIdGenerator idGen, Dictionary<string, int> levelIndex)
    {
        foreach (var (exporter, rows) in exported)
        {
            if (exporter.IsGlobal || exporter is ConnectorTableExporter) continue;
            foreach (var row in rows)
                idGen.AssignRowId(exporter.TableName, row, GetPartitionDir(row, levelIndex));
        }
    }

    // A connector has no independent level. Its host_id is scoped to the host's CSV directory.
    static void AssignConnectorIds(
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported, ShortIdGenerator idGen)
    {
        var connectors = exported.FindIndex(table => table.Exporter is ConnectorTableExporter);
        if (connectors < 0) return;
        var (exporter, rows) = exported[connectors];
        rows.RemoveAll(row => row.GetValueOrDefault("host_id") is not { } host || idGen.GetDirectory(host) is null);
        if (rows.Count == 0)
        {
            exported.RemoveAt(connectors);
            return;
        }

        foreach (var row in rows)
        {
            var directory = idGen.GetDirectory(row["host_id"]!)!;
            if (directory != "global") row["level_id"] = directory;
            idGen.AssignRowId(exporter.TableName, row, directory);
        }
    }

    // Pass 4: resolve non-level references now that every id has been assigned.
    static void ResolveOtherReferences(
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        ShortIdGenerator idGen)
    {
        foreach (var (_, rows) in exported)
            foreach (var row in rows)
                idGen.ResolveOtherReferences(row);
    }

    static Dictionary<string, int> BuildLevelIndex(
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported)
    {
        var levelIndex = new Dictionary<string, int>();
        var levelData = exported.FirstOrDefault(e => e.Exporter.TableName == "level");
        if (levelData.Rows is null) return levelIndex;

        var sorted = levelData.Rows
            .Where(r => r.GetValueOrDefault("id") is not null && r.GetValueOrDefault("elevation") is not null)
            .OrderBy(r => double.Parse(r["elevation"]!, System.Globalization.CultureInfo.InvariantCulture))
            .ToList();
        for (var i = 0; i < sorted.Count; i++)
            levelIndex[sorted[i]["id"]!] = i;

        return levelIndex;
    }

    static void WriteCsvs(string outputDir,
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        Dictionary<string, int> levelIndex, List<string> errors)
    {
        foreach (var (exporter, rows) in exported)
        {
            if (exporter.IsGlobal)
            {
                var globalDir = Path.Combine(outputDir, "global");
                Directory.CreateDirectory(globalDir);
                var filePath = Path.Combine(globalDir, $"{exporter.TableName}.csv");
                CsvWriter.Write(filePath, exporter.CsvColumns, rows);
            }
            else
            {
                WriteLevelPartitionedCsv(outputDir, exporter, rows, levelIndex);
            }
        }
    }

    static void WriteLevelPartitionedCsv(string outputDir, ITableExporter exporter,
        List<Dictionary<string, string?>> rows, Dictionary<string, int> levelIndex)
    {
        var levelRows = new Dictionary<string, List<Dictionary<string, string?>>>();

        foreach (var row in rows)
        {
            var dirName = GetPartitionDir(row, levelIndex);
            if (!levelRows.TryGetValue(dirName, out var list))
            {
                list = [];
                levelRows[dirName] = list;
            }
            list.Add(row);
        }

        foreach (var (dirName, groupRows) in levelRows)
        {
            var dir = Path.Combine(outputDir, dirName);
            Directory.CreateDirectory(dir);
            var filePath = Path.Combine(dir, $"{exporter.TableName}.csv");
            CsvWriter.Write(filePath, exporter.CsvColumns, groupRows);
        }
    }

    static string GetPartitionDir(Dictionary<string, string?> row, Dictionary<string, int> levelIndex)
    {
        var levelId = row.GetValueOrDefault("level_id");
        var topLevelId = row.GetValueOrDefault("top_level_id");

        var isMultiStory = false;
        if (row.GetValueOrDefault("_stair_container") != "true" && levelId is not null && topLevelId is not null
            && levelIndex.TryGetValue(levelId, out var baseIdx)
            && levelIndex.TryGetValue(topLevelId, out var topIdx))
        {
            isMultiStory = topIdx - baseIdx > 1;
        }

        return (isMultiStory || levelId is null) ? "global" : levelId;
    }

    static void WriteIdMap(string outputDir, ShortIdGenerator idGen)
    {
        Write("_IdMap.csv", idGen.Mappings);
        // Derived stair placements have no Revit element of their own. Keep them out of the import map.
        if (idGen.Placements.Any()) Write("_PlacementMap.csv", idGen.Placements);

        void Write(string name, IEnumerable<KeyValuePair<string, string>> mappings)
        {
            var idMapRows = mappings.Select(kvp => new Dictionary<string, string?>
            {
                ["id"] = kvp.Value,
                ["uuid"] = kvp.Key,
                ["directory"] = idGen.GetDirectory(kvp.Key)
            }).Where(row => row["directory"] is not null).ToList();
            CsvWriter.Write(Path.Combine(outputDir, name), ["id", "uuid", "directory"], idMapRows);
        }
    }

    static void ExportMeshFiles(string outputDir,
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        ShortIdGenerator idGen, List<string> errors)
    {
        var meshData = exported.FirstOrDefault(e => e.Exporter is MeshExporter);
        if (meshData.Exporter is MeshExporter meshExporter && meshData.Rows is not null)
        {
            RunStep("GLB export", errors, () =>
                errors.AddRange(meshExporter.ExportGlbFiles(outputDir, meshData.Rows, idGen.Mappings)));
        }
    }

    /// <summary>
    /// Exports GLB files for elements flagged by exporters as imprecise.
    /// Sets the mesh_file field in the element's existing row.
    /// </summary>
    static void ExportFallbackMeshFiles(Document doc, string outputDir,
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        ShortIdGenerator idGen, MeshFallbackSet meshFallback, List<string> errors)
    {
        if (meshFallback.Count == 0) return;

        // Build reverse map: short ID → element ID
        var shortIdToElementId = new Dictionary<string, ElementId>();
        foreach (var (uid, shortId) in idGen.Mappings)
        {
            var element = doc.GetElement(uid);
            if (element is not null)
                shortIdToElementId[shortId] = element.Id;
        }

        // Build map: ElementId → (row, shortId) for all exported rows
        var elementIdToRow = new Dictionary<ElementId, (Dictionary<string, string?> Row, string ShortId)>();
        foreach (var (_, rows) in exported)
        {
            foreach (var row in rows)
            {
                var shortId = row.GetValueOrDefault("id");
                if (shortId is null) continue;
                if (shortIdToElementId.TryGetValue(shortId, out var elemId))
                    elementIdToRow.TryAdd(elemId, (row, shortId));
            }
        }

        // Dedup loadable-family meshes by TypeId so e.g. 500 instances of the same
        // air diffuser share one GLB. System families (walls, slabs) keep per-instance
        // world-coord meshes because each carries a unique sketch/profile.
        var typeToMeshPath = new Dictionary<ElementId, string?>();

        RunStep("Mesh fallback GLB", errors, () =>
        {
            foreach (var (elementId, _) in meshFallback.Elements)
            {
                if (!elementIdToRow.TryGetValue(elementId, out var entry)) continue;
                var element = doc.GetElement(elementId);
                if (element is null) continue;

                try
                {
                    string? meshPath;
                    if (element is FamilyInstance)
                    {
                        var typeId = element.GetTypeId();
                        if (typeId != ElementId.InvalidElementId
                            && typeToMeshPath.TryGetValue(typeId, out var cached))
                        {
                            meshPath = cached;
                        }
                        else
                        {
                            // Local coords (origin + rotation from LocationPoint/Curve)
                            // so the typed row's x/y/z/rotation place the GLB.
                            var (origin, rotationRad) = MeshExporter.GetPlacement(element);
                            meshPath = GlbExporter.ExportElement(element, outputDir, entry.ShortId, origin, rotationRad);
                            if (typeId != ElementId.InvalidElementId)
                                typeToMeshPath[typeId] = meshPath;
                        }
                    }
                    else
                    {
                        // System families (Wall, Floor, …): per-instance world coords.
                        meshPath = GlbExporter.ExportElement(element, outputDir, entry.ShortId);
                    }
                    entry.Row["mesh_file"] = meshPath ?? "";
                }
                catch (Exception ex)
                {
                    System.Diagnostics.Debug.WriteLine($"GLB fallback failed for {entry.ShortId}: {ex}");
                }
            }
        });
    }

    static void WriteGeometry(string outputDir,
        List<(ITableExporter Exporter, List<Dictionary<string, string?>> Rows)> exported,
        Dictionary<string, int> levelIndex, List<string> errors)
    {
        var levelData = exported.FirstOrDefault(e => e.Exporter.TableName == "level");
        if (levelData.Rows is null) return;

        // Partition rows using the same multi-story logic as CSV, so geometry lands
        // in the same directory as their CSVs (level dir or global/).
        var partitioned = new List<(string TableName, List<Dictionary<string, string?>> Rows)>();
        foreach (var (exporter, rows) in exported)
        {
            if (exporter.IsGlobal) continue;

            var groups = new Dictionary<string, List<Dictionary<string, string?>>>();
            foreach (var row in rows)
            {
                var dirName = GetPartitionDir(row, levelIndex);
                if (!groups.TryGetValue(dirName, out var list))
                {
                    list = [];
                    groups[dirName] = list;
                }
                list.Add(row);
            }

            foreach (var (dirName, groupRows) in groups)
            {
                // Set level_id to partition dir so GeoJsonWriter groups correctly.
                // Rows are not used after geometry writing.
                foreach (var row in groupRows)
                    row["level_id"] = dirName;
                partitioned.Add((exporter.TableName, groupRows));
            }
        }

        RunStep("GeoJSON export", errors, () =>
            GeoJsonWriter.WriteAll(outputDir, partitioned, levelData.Rows));
    }

    static void WriteMetadata(string outputDir, Document doc, string engineeringRevision, List<string> errors)
    {
        RunStep("Metadata", errors, () =>
        {
            var metadata = new Dictionary<string, string>
            {
                ["format_version"] = "2",
                ["project_name"] = doc.Title ?? "",
                ["revit_project_uid"] = doc.ProjectInformation.UniqueId,
                ["units"] = "m",
                ["engineering_revision"] = engineeringRevision,
                ["source"] = $"Revit {doc.Application.VersionNumber}"
            };
            var json = System.Text.Json.JsonSerializer.Serialize(metadata,
                new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
            File.WriteAllText(Path.Combine(outputDir, "project_metadata.json"), json);
        });
    }

    static void WriteIdsToModel(Document doc, ShortIdGenerator idGen, List<string> errors)
    {
        using var tx = new Transaction(doc, "BimDown: Write short IDs");
        tx.Start();
        try
        {
            foreach (var (uniqueId, shortId) in idGen.Mappings)
            {
                var element = doc.GetElement(uniqueId);
                if (element is not null)
                    BimDownParameter.Set(element, shortId);
            }
            tx.Commit();
        }
        catch (Exception ex)
        {
            tx.RollBack();
            errors.Add($"Write IDs: {ex.Message}");
        }
    }

    static void RunStep(string name, List<string> errors, Action action)
    {
        try
        {
            action();
        }
        catch (Exception ex)
        {
            errors.Add($"{name}: {ex.Message}");
        }
    }
}
