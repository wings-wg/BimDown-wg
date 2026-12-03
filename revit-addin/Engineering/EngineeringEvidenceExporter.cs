using System.Globalization;
using System.Text.Json;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;

namespace BimDown.RevitAddin.Engineering;

internal sealed record ObjectRef(string Scope, string Table, string Id);
internal sealed record ExportObject(ObjectRef Object, string RevitUniqueId, Dictionary<string, string?> Row);

internal static class EngineeringEvidenceExporter
{
    const string Frame = "revit-host-internal-xy";
    static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    internal sealed record SourceRevision(string? VersionGuid, int? NumberOfSaves, bool HadUnsavedChanges);
    sealed record Observation(ObjectRef Object, string RevitUniqueId, object? ModelFacts, string[] ReviewRequired);
    sealed record RoomFeature(string Type, object Properties, object Geometry);
    internal sealed record RoomExportSummary(string Status, bool RoomTableRequested, bool LevelTableRequested,
        int HostRooms, int PlacedRooms, int RoomsWithPositiveArea, int CsvRows, int RowsWithLevel, int Footprints,
        int MepSpaces, int LinkInstances);

    internal static SourceRevision ReadSourceRevision(Document doc)
    {
        var modified = doc.IsModified;
        try
        {
            using var version = Document.GetDocumentVersion(doc);
            return version is null ? new(null, null, modified)
                : new(version.VersionGUID.ToString("D"), version.NumberOfSaves, modified);
        }
        catch (Autodesk.Revit.Exceptions.InvalidOperationException)
        {
            return new(null, null, modified);
        }
    }

    internal static RoomExportSummary Write(Document doc, string outputDir, string modelRevision, SourceRevision sourceRevision,
        IEnumerable<ExportObject> exported, bool roomTableRequested, bool levelTableRequested)
    {
        var objects = exported.ToList();
        // The same printed CSV elevations (not unrounded Revit levels) define pairing candidates.
        var byElevation = objects.Where(entry => entry.Object.Table == "level")
            .GroupBy(entry => Number(entry.Row, "elevation"))
            .Where(group => group.Key.HasValue)
            .OrderBy(group => group.Key)
            .Select(group => group.ToArray()).ToArray();
        var candidates = new Dictionary<string, (string? Lower, string? Upper)>();
        for (int i = 0; i < byElevation.Length; i++)
            if (byElevation[i].Length == 1)
                candidates[byElevation[i][0].Object.Id] = (
                    i > 0 && byElevation[i - 1].Length == 1 ? byElevation[i - 1][0].Object.Id : null,
                    i + 1 < byElevation.Length && byElevation[i + 1].Length == 1 ? byElevation[i + 1][0].Object.Id : null);

        var observations = new List<Observation>();
        var footprints = objects.Where(entry => entry.Object.Table == "space" && entry.Object.Scope != "global")
            .Select(entry => entry.Object.Scope).Distinct().ToDictionary(scope => scope, _ => new List<RoomFeature>());
        foreach (var entry in objects)
        {
            try
            {
                var element = doc.GetElement(entry.RevitUniqueId);
                observations.Add((entry.Object.Table, element) switch
                {
                    ("level", Level level) => LevelEvidence(entry, level, candidates.GetValueOrDefault(entry.Object.Id)),
                    ("space", Room room) => RoomEvidence(entry, room, footprints.GetValueOrDefault(entry.Object.Scope)),
                    ("slab" or "structure_slab", Floor floor) => SlabEvidence(entry, floor),
                    ("roof", RoofBase roof) => new(entry.Object, entry.RevitUniqueId,
                        new { physicalSurfaces = PhysicalSurfaceEvidence.Read(roof) },
                        ["Confirm roof cover, construction layers and the applicable property measurement boundary."]),
                    ("wall" or "structure_wall" or "curtain_wall", Wall wall) => new(entry.Object, entry.RevitUniqueId, new
                    {
                        wallKind = wall.WallType.Kind.ToString(),
                        wallFunction = wall.WallType.Function.ToString(),
                        wallTypeRevitUniqueId = wall.WallType.UniqueId,
                        structuralUsage = wall.StructuralUsage.ToString(),
                        wallSides = PhysicalSurfaceEvidence.ReadWallSides(wall)
                    }, ["Confirm the building boundary, structural layer and applicable property measurement basis."]),
                    ("column" or "structure_column", FamilyInstance column) => new(entry.Object, entry.RevitUniqueId, new
                    {
                        columnTypeRevitUniqueId = column.Symbol?.UniqueId,
                        horizontalFaces = PhysicalSurfaceEvidence.ReadColumnHorizontalFaces(column)
                    }, ["Confirm the section and elevation applicable to the reviewed column boundary."]),
                    ("door", FamilyInstance door) => DoorEvidence(entry, door),
                    ("window", FamilyInstance window) => WindowEvidence(entry, window),
                    ("railing", Railing railing) => RailingEvidence(entry, railing),
                    ("stair", Stairs stair) => StairEvidence(entry, stair, stair, "container"),
                    ("stair_run", StairsRun run) => StairEvidence(entry, run, run.GetStairs(), "flight"),
                    ("stair_landing", StairsLanding landing) => StairEvidence(entry, landing, landing.GetStairs(), "landing"),
                    ("stair", not null) => new(entry.Object, entry.RevitUniqueId, new { stairRole = "legacy" },
                        ["Confirm the physical stair part and its measurement basis; native run and landing references are unavailable."]),
                    _ => new(entry.Object, entry.RevitUniqueId, null, ["Revit object no longer resolves to the exported table."])
                });
            }
            catch (Exception ex)
            {
                observations.Add(new(entry.Object, entry.RevitUniqueId, null, [$"Revit evidence extraction failed: {ex.Message}"]));
            }
        }

        foreach (var (scope, features) in footprints)
            WriteJson(Path.Combine(outputDir, scope, "space.geojson"), new { type = "FeatureCollection", features });

        var rooms = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Rooms)
            .WhereElementIsNotElementType().OfType<Room>().ToList();
        var placedRooms = rooms.Where(room => room.Location is LocationPoint).ToList();
        var positive = placedRooms.Count(room => room.Area > 0);
        var rows = objects.Count(entry => entry.Object.Table == "space");
        var rowsWithLevel = objects.Count(entry => entry.Object.Table == "space" && entry.Object.Scope != "global");
        var footprintCount = footprints.Values.Sum(features => features.Count);
        var status = !roomTableRequested ? "disabled"
            : rooms.Count == 0 ? "no-host-rooms"
            : placedRooms.Count == 0 ? "no-placed-rooms"
            : rows == 0 ? "no-csv-rows"
            : positive == 0 ? "no-positive-area"
            : rowsWithLevel == 0 ? "missing-level-scope"
            : footprintCount == 0 ? "no-footprints"
            : footprintCount < rooms.Count ? "partial"
            : "complete";
        var roomExport = new RoomExportSummary(status, roomTableRequested, levelTableRequested,
            rooms.Count, placedRooms.Count, positive, rows, rowsWithLevel, footprintCount,
            new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_MEPSpaces).WhereElementIsNotElementType().GetElementCount(),
            new FilteredElementCollector(doc).OfClass(typeof(RevitLinkInstance)).GetElementCount());
        WriteJson(Path.Combine(outputDir, "engineering_evidence.json"), new
        {
            version = 1, modelRevision, sourceRevision, planarFrame = Frame,
            measurements = Array.Empty<object>(),
            applicability = Array.Empty<object>(),
            roomExport,
            observations
        });
        return roomExport;
    }

    static Observation LevelEvidence(ExportObject entry, Level level, (string? Lower, string? Upper) candidates) =>
        new(entry.Object, entry.RevitUniqueId, new
        {
            source = "Revit Level.Elevation and Level.ProjectElevation",
            exportedElevationM = Number(entry.Row, "elevation"),
            projectElevationM = UnitConverter.Length(level.ProjectElevation),
            candidateLowerLevelId = candidates.Lower, candidateUpperLevelId = candidates.Upper
        },
        ["Confirm level use, finished-floor elevation datum and the actual lower/upper level pairing."]);

    static Observation RoomEvidence(ExportObject entry, Room room, List<RoomFeature>? destination)
    {
        var review = new List<string>
        {
            "Confirm room use, the finished usable-floor boundary and the applicable rule.",
            "Provide reviewed minimum clear height and low-clearance area at the rule's height, including limiting surfaces."
        };
        var boundaryUids = new HashSet<string>();
        string? footprintPath = null;
        if (destination is null) review.Add("Missing exported level directory for room footprint.");
        else if (!(room.Area > 0)) review.Add("No positive Revit room area. Check if the room is placed and bounded.");
        else
        {
            try
            {
                var (polygon, tessellated) = ExtractSpatialBoundary(room, boundaryUids);
                destination.Add(new("Feature", new
                {
                    id = entry.Object.Id, boundary_basis = "revit-room-finish", frame = Frame,
                    boundary_approximation = tessellated ? "revit-curve-tessellation" : "linear"
                }, new { type = "Polygon", coordinates = polygon }));
                footprintPath = $"{entry.Object.Scope}/space.geojson";
            }
            catch (Exception ex)
            {
                review.Add($"Room footprint unavailable: {ex.Message}");
            }
        }
        return new(entry.Object, entry.RevitUniqueId, new
        {
            name = room.Name, number = room.Number,
            department = room.get_Parameter(BuiltInParameter.ROOM_DEPARTMENT)?.AsString(),
            source = "Revit Room.Area, Room.UnboundedHeight and room Finish boundary",
            revitRoomAreaM2 = room.Area * UnitConverter.Length(1) * UnitConverter.Length(1),
            revitUnboundedHeightM = UnitConverter.Length(room.UnboundedHeight),
            footprintPath,
            boundaryRevitUniqueIds = boundaryUids.OrderBy(id => id, StringComparer.Ordinal)
        }, [.. review]);
    }

    internal static (double[][][] Polygon, bool Tessellated) ExtractSpatialBoundary(
        SpatialElement space, HashSet<string> boundaryUids,
        SpatialElementBoundaryLocation boundaryLocation = SpatialElementBoundaryLocation.Finish, bool reorderSegments = false)
    {
        using var options = new SpatialElementBoundaryOptions
        {
            SpatialElementBoundaryLocation = boundaryLocation
        };
        var segments = space.GetBoundarySegments(options);
        if (segments is null) throw new ArgumentException("No Revit spatial boundary.");
        var loops = new List<List<PlanPoint>>();
        var tessellated = false;
        foreach (var loop in segments)
        {
            var points = new List<PlanPoint>();
            List<PlanPoint[]>? unorderedEdges = reorderSegments ? [] : null;
            foreach (var segment in loop)
            {
                var element = space.Document.GetElement(segment.ElementId);
                if (element is not null) boundaryUids.Add(element.UniqueId);
                using var curve = segment.GetCurve();
                tessellated |= curve is not Line;
                var vertices = curve.Tessellate().Select(p => new PlanPoint(
                    Math.Round(UnitConverter.Length(p.X), 6), Math.Round(UnitConverter.Length(p.Y), 6))).ToArray();
                if (vertices.Length < 2) throw new ArgumentException("Boundary curve has no usable XY segment.");
                if (unorderedEdges is not null)
                {
                    unorderedEdges.Add(vertices);
                    continue;
                }
                if (points.Count > 0 && !RoomFootprint.Near(points[^1], vertices[0]))
                    throw new ArgumentException("Boundary segments are disconnected in XY.");
                foreach (var point in vertices)
                    if (points.Count == 0 || !RoomFootprint.Near(points[^1], point)) points.Add(point);
            }
            if (unorderedEdges is not null)
                foreach (var point in GeometryUtils.ConnectClosedLoop(unorderedEdges, RoomFootprint.Near))
                    if (points.Count == 0 || !RoomFootprint.Near(points[^1], point)) points.Add(point);
            if (points.Count < 4 || !RoomFootprint.Near(points[0], points[^1]))
                throw new ArgumentException("Spatial boundary loop is open or degenerate in XY.");
            points.RemoveAt(points.Count - 1);
            loops.Add(points);
        }
        return (RoomFootprint.Polygon(loops), tessellated);
    }

    static Observation SlabEvidence(ExportObject entry, Floor floor)
    {
        var floorType = floor.Document.GetElement(floor.GetTypeId()) as FloorType;
        using var compound = floorType?.GetCompoundStructure();
        var layers = compound?.GetLayers().Select(layer => new
        {
            function = layer.Function.ToString(),
            typeLayerWidthM = UnitConverter.Length(layer.Width)
        }).ToArray();
        return new(entry.Object, entry.RevitUniqueId, new
        {
            source = "Revit floor type compound structure and exported nominal floor thickness",
            typeName = floorType?.Name, typeRevitUniqueId = floorType?.UniqueId,
            nominalThicknessM = Number(entry.Row, "thickness"),
            structuralMaterialIndex = compound?.StructuralMaterialIndex,
            variableLayerIndex = compound?.VariableLayerIndex,
            layers,
            physicalSurfaces = PhysicalSurfaceEvidence.Read(floor)
        }, ["Confirm construction type, cast-in-place solid and cantilever status, and measure effective structural thickness."]);
    }

    static Observation DoorEvidence(ExportObject entry, FamilyInstance door) =>
        new(entry.Object, entry.RevitUniqueId, new
        {
            source = "Revit door exporter parameters",
            typeName = door.Symbol?.Name, hostRevitUniqueId = door.Host?.UniqueId,
            nominalWidthM = Number(entry.Row, "width"), nominalHeightM = Number(entry.Row, "height"),
            operation = entry.Row.GetValueOrDefault("operation")
        }, ["Confirm door use and effective clear passage at the reviewed leaf angle and measurement line, accounting for frame and hardware."]);

    static Observation WindowEvidence(ExportObject entry, FamilyInstance window)
    {
        var level = window.Document.GetElement(window.LevelId) as Level;
        var host = window.Host;
        var sill = InstanceLength(window, BuiltInParameter.INSTANCE_SILL_HEIGHT_PARAM);
        var head = InstanceLength(window, BuiltInParameter.INSTANCE_HEAD_HEIGHT_PARAM);
        var review = new List<string>
        {
            "Confirm exterior-window applicability and window type for the rule.",
            "Review the lowest sill clearance from the finished floor or walkable surface, and protection at the same opening portion."
        };
        if (sill is null) review.Add("The Revit instance sill-height parameter has no usable value.");
        if (head is null) review.Add("The Revit instance head-height parameter has no usable value.");
        if (level is null) review.Add("The window's Revit level reference is unavailable.");
        if (host is null) review.Add("The window has no resolved Revit host.");
        if (entry.Object.Scope == "global") review.Add("The window has no exported level directory.");

        return new(entry.Object, entry.RevitUniqueId, new
        {
            source = "Revit window instance and exported window.csv fields",
            familyName = window.Symbol?.FamilyName,
            typeName = window.Symbol?.Name,
            typeRevitUniqueId = window.Symbol?.UniqueId,
            hostRevitUniqueId = host?.UniqueId,
            hostWallFunction = (host as Wall)?.WallType.Function.ToString(),
            levelRevitUniqueId = level?.UniqueId,
            nominalWidthM = Number(entry.Row, "width"),
            nominalHeightM = Number(entry.Row, "height"),
            operation = entry.Row.GetValueOrDefault("operation"),
            windowPlacement = new
            {
                status = "unreviewed",
                source = "Revit INSTANCE_SILL_HEIGHT_PARAM and INSTANCE_HEAD_HEIGHT_PARAM",
                sillParameterM = sill,
                headParameterM = head
            }
        }, [.. review]);
    }

    static double? InstanceLength(FamilyInstance instance, BuiltInParameter parameterId)
    {
        var parameter = instance.get_Parameter(parameterId);
        if (parameter is not { HasValue: true, StorageType: StorageType.Double }) return null;
        var metres = UnitConverter.Length(parameter.AsDouble());
        return double.IsFinite(metres) ? metres : null;
    }

    static Observation RailingEvidence(ExportObject entry, Railing railing)
    {
        var segments = new List<object>();
        var diagnostics = new List<string>();
        try
        {
            foreach (Curve curve in railing.GetPath())
            {
                var points = curve.Tessellate().Select(point => new[]
                    { UnitConverter.Length(point.X), UnitConverter.Length(point.Y), UnitConverter.Length(point.Z) }).ToArray();
                if (points.Length < 2 || points.Any(point => point.Any(value => !double.IsFinite(value))) ||
                    points.Zip(points.Skip(1)).Any(pair => pair.First.SequenceEqual(pair.Second)))
                {
                    diagnostics.Add("A path segment has no usable coordinates.");
                    continue;
                }
                segments.Add(new { sampling = curve is Line ? "linear" : "tessellated", pointsM = points });
            }
        }
        catch (Autodesk.Revit.Exceptions.ApplicationException ex)
        {
            diagnostics.Add($"Revit railing path extraction failed: {ex.Message}");
        }
        if (segments.Count == 0 && diagnostics.Count == 0) diagnostics.Add("Revit returned an empty railing path.");
        var host = railing.HasHost ? railing.Document.GetElement(railing.HostId) : null;
        return new(entry.Object, entry.RevitUniqueId, new
        {
            hostRevitUniqueId = host?.UniqueId,
            hostClass = host?.GetType().Name,
            levelRevitUniqueId = railing.Document.GetElement(railing.LevelId)?.UniqueId,
            railingPath = new
            {
                status = "unreviewed",
                availability = segments.Count == 0 ? "unavailable" : diagnostics.Count == 0 ? "available" : "partial",
                frame = "revit-host-internal-xyz",
                unit = "m",
                source = "Revit Railing.GetPath",
                segments,
                diagnostics
            }
        }, ["Confirm railing versus handrail use, actual placement, qualifying sides and coverage from project evidence."]);
    }

    static Observation StairEvidence(ExportObject entry, Element component, Stairs? stair, string role)
    {
        var level = Tables.StairTableExporters.BaseLevel(stair);
        var instanceLevelUid = entry.Row.GetValueOrDefault("_stair_placement_level_uid");
        var placement = level is null ? "unknown" : "single";
        var placementLevelUids = level is null ? Array.Empty<string>() : new[] { level.UniqueId };
        if (role == "container" && stair is not null && stair.MultistoryStairsId != ElementId.InvalidElementId)
        {
            var group = stair.Document.GetElement(stair.MultistoryStairsId) as MultistoryStairs;
            var placements = entry.Row.ContainsKey("_stair_placement_unresolved") ? null : group?.GetStairsPlacementLevels(stair);
            placementLevelUids = placements?.Select(id => stair.Document.GetElement(id)).OfType<Level>()
                .Select(placementLevel => placementLevel.UniqueId).OrderBy(id => id, StringComparer.Ordinal).ToArray() ?? [];
            placement = placements is null || placements.Count == 0 || placements.Count != placementLevelUids.Length ? "unknown"
                : placements.Count > 1 ? "repeated" : "single";
        }
        if (instanceLevelUid is not null) placement = "resolved-instance";
        var hasGeometry = role == "flight" ? entry.Row.GetValueOrDefault("start_z") is not null
            : role == "landing" && entry.Row.GetValueOrDefault("points") is not null;
        var review = new List<string>();
        if (role == "container") review.Add("The host row groups physical stair runs and landings.");
        else review.Add("Confirm applicability, minimum vertical headroom and structural and service obstruction coverage at the measurement location.");
        if (role != "container" && !hasGeometry) review.Add("No supported straight run axis or closed landing outline was exported.");
        if (entry.Object.Scope == "global" || stair is null) review.Add("The same-level stair host could not be bound.");
        if (placement is "repeated" or "unknown") review.Add("Resolve the physical stair placements before reviewing headroom.");
        return new(entry.Object, entry.RevitUniqueId, new
        {
            source = "Revit Stairs, StairsRun, StairsLanding and MultistoryStairs",
            stairRole = role,
            stairPlacement = role == "container" ? placement : null,
            placementLevelRevitUniqueIds = role == "container" ? placementLevelUids : null,
            hostRevitUniqueId = stair?.UniqueId,
            levelRevitUniqueId = instanceLevelUid ?? level?.UniqueId,
            stairPlacementKind = instanceLevelUid is null ? null : entry.Row.ContainsKey("_stair_copy") ? "derived" : "representative",
            placementSourceLevelRevitUniqueId = instanceLevelUid is null ? null : level?.UniqueId,
            verticalTranslationM = Number(entry.Row, "_stair_z_shift_m"),
            modelPartName = component.Name,
            geometry = role == "container" ? "container" : hasGeometry ? role == "flight" ? "axis" : "footprint" : "unavailable",
            boundarySampling = entry.Row.GetValueOrDefault("_stair_boundary_sampling"),
        }, [.. review]);
    }

    static double? Number(Dictionary<string, string?> row, string key) =>
        double.TryParse(row.GetValueOrDefault(key), NumberStyles.Float, CultureInfo.InvariantCulture, out var value)
        && double.IsFinite(value) ? value : null;

    internal static void WriteJson(string path, object value)
    {
        using var stream = File.Create(path);
        JsonSerializer.Serialize(stream, value, JsonOptions);
    }
}
