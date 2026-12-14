using System.Globalization;
using System.Text.Json;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Autodesk.Revit.DB.Structure;

namespace BimDown.RevitAddin.Engineering;

internal sealed record ObjectRef(string Scope, string Table, string Id);
internal sealed record ExportObject(ObjectRef Object, string RevitUniqueId, Dictionary<string, string?> Row);

internal static class EngineeringEvidenceExporter
{
    const string Frame = "revit-host-internal-xy";
    static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    internal sealed record SourceRevision(string? VersionGuid, int? NumberOfSaves, bool HadUnsavedChanges);
    sealed record Observation(ObjectRef Object, string RevitUniqueId, object? ModelFacts, string[] ReviewRequired,
        object? Qto = null);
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
        var roomRefs = objects.Where(entry => entry.Object.Table == "space")
            .ToLookup(entry => entry.RevitUniqueId, entry => entry.Object);
        var phases = doc.Phases.Cast<Phase>().ToArray();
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
                Observation observation = (entry.Object.Table, element) switch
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
                        structuralConcreteGrade = entry.Object.Table == "structure_wall" ? ReadWallConcreteGrade(wall) : null,
                        reinforcementCover = entry.Object.Table == "structure_wall" ? ReadReinforcementCover(wall) : null,
                        wallSides = PhysicalSurfaceEvidence.ReadWallSides(wall)
                    }, ["Confirm the building boundary, structural layer and applicable property measurement basis."]),
                    ("column" or "structure_column", FamilyInstance column) => new(entry.Object, entry.RevitUniqueId, new
                    {
                        columnTypeRevitUniqueId = column.Symbol?.UniqueId,
                        structuralConcreteGrade = entry.Object.Table == "structure_column" ? ReadInstanceConcreteGrade(column) : null,
                        reinforcementCover = entry.Object.Table == "structure_column" ? ReadReinforcementCover(column) : null,
                        horizontalFaces = PhysicalSurfaceEvidence.ReadColumnHorizontalFaces(column)
                    }, ["Confirm the section and elevation applicable to the reviewed column boundary."]),
                    ("beam", FamilyInstance beam) => new(entry.Object, entry.RevitUniqueId, new
                    {
                        beamTypeRevitUniqueId = beam.Symbol?.UniqueId,
                        structuralConcreteGrade = ReadInstanceConcreteGrade(beam),
                        reinforcementCover = ReadReinforcementCover(beam)
                    }, ["Confirm the structural material grade and applicable design requirements."]),
                    ("door", FamilyInstance door) => DoorEvidence(entry, door, phases, roomRefs),
                    ("window", FamilyInstance window) => WindowEvidence(entry, window),
                    ("foundation" or "mep_node", not null) => new(entry.Object, entry.RevitUniqueId, null, []),
                    ("railing", Railing railing) => RailingEvidence(entry, railing),
                    ("stair", Stairs stair) => StairEvidence(entry, stair, stair, "container"),
                    ("stair_run", StairsRun run) => StairEvidence(entry, run, run.GetStairs(), "flight"),
                    ("stair_landing", StairsLanding landing) => StairEvidence(entry, landing, landing.GetStairs(), "landing"),
                    ("stair", not null) => new(entry.Object, entry.RevitUniqueId, new { stairRole = "legacy" },
                        ["Confirm the physical stair part and its measurement basis; native run and landing references are unavailable."]),
                    _ => new(entry.Object, entry.RevitUniqueId, null, ["Revit object no longer resolves to the exported table."])
                };
                observations.Add(observation);
                if (element != null)
                {
                    try
                    {
                        observations[^1] = observation with { Qto = QuantityEvidence.Read(entry, element,
                            () => ReadDoorRoomRelation((FamilyInstance)element, phases, roomRefs)) };
                    }
                    catch (Exception ex)
                    {
                        observations[^1] = observation with { ReviewRequired = [.. observation.ReviewRequired, $"QTO: {ex.Message}"] };
                    }
                }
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
            roomClearHeightSample = RoomClearHeightEvidence.Read(room),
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
            structuralConcreteGrade = ReadLayerConcreteGrade(floor.Document, compound),
            reinforcementCover = ReadReinforcementCover(floor),
            physicalSurfaces = PhysicalSurfaceEvidence.Read(floor),
            structuralThicknessSample = entry.Object.Table == "structure_slab" ? SlabThicknessEvidence.Read(floor, compound) : null
        }, ["Confirm construction type, cast-in-place solid and cantilever status, and measure effective structural thickness."]);
    }

    static object ReadWallConcreteGrade(Wall wall)
    {
        using var compound = wall.WallType.GetCompoundStructure();
        return ReadLayerConcreteGrade(wall.Document, compound);
    }

    static object ReadInstanceConcreteGrade(FamilyInstance instance)
    {
        const string binding = "instance-structural-material";
        var materialId = instance.StructuralMaterialId;
        return materialId != ElementId.InvalidElementId && instance.Document.GetElement(materialId) is Material material
            ? ReadConcreteMaterial(material, binding)
            : new { status = "unresolved-material", binding };
    }

    static object ReadLayerConcreteGrade(Document document, CompoundStructure? compound)
    {
        if (compound is null || compound.LayerCount == 0)
            return new { status = "missing-structural-layer" };
        var layers = compound.GetLayers();
        var index = compound.StructuralMaterialIndex;
        var binding = "designated-layer";
        if (index < 0)
        {
            var candidates = Enumerable.Range(0, layers.Count)
                .Where(i => layers[i].Function == MaterialFunctionAssignment.Structure).ToArray();
            if (candidates.Length != 1)
                return new { status = candidates.Length == 0 ? "missing-structural-layer" : "ambiguous-structural-layer" };
            index = candidates[0];
            binding = "unique-structure-layer";
        }
        if (index >= layers.Count || layers[index].MaterialId == ElementId.InvalidElementId ||
            document.GetElement(layers[index].MaterialId) is not Material material)
            return new { status = "unresolved-material", layerIndex = index, binding };

        return ReadConcreteMaterial(material, binding, index);
    }

    static object ReadConcreteMaterial(Material material, string binding, int? index = null)
    {
        const string gradeName = "BIMDown_ConcreteStrengthGrade";
        const string basisName = "BIMDown_ConcreteGradeBasis";
        const string sourceName = "BIMDown_ConcreteGradeSource";
        using var asset = (material.Document.GetElement(material.StructuralAssetId) as PropertySetElement)?.GetStructuralAsset();
        var assetClass = asset?.StructuralAssetClass.ToString();
        var compression = asset?.StructuralAssetClass == StructuralAssetClass.Concrete ? asset.ConcreteCompression : (double?)null;
        if (compression is double v && !double.IsFinite(v)) compression = null;
        var grades = Parameters(gradeName);
        var bases = Parameters(basisName);
        var sources = Parameters(sourceName);
        var valid = grades.Length == 1 && bases.Length == 1 && sources.Length == 1 &&
            grades[0] is not null && bases[0] is not null && sources[0] is not null;
        var grade = valid ? grades[0] : null;
        var basis = valid ? bases[0] : null;
        var source = valid ? sources[0] : null;
        var status = valid ? "observed" : grades.Length + bases.Length + sources.Length == 0 ? "missing-grade" : "invalid-grade";
        return new { status, layerIndex = index, binding, materialUniqueId = material.UniqueId,
            materialName = material.Name, structuralAssetClass = assetClass, concreteCompressionInternal = compression,
            grade, basis, source };

        string?[] Parameters(string name) => material.GetParameters(name).Where(p => p.IsShared && p.HasValue)
            .Select(p => p.StorageType == StorageType.String ? p.AsString()?.Trim() : null)
            .Select(value => string.IsNullOrWhiteSpace(value) ? null : value).ToArray();
    }

    static object ReadReinforcementCover(Element host) => host is Wall
        ? new
        {
            exterior = ReadCover(host, BuiltInParameter.CLEAR_COVER_EXTERIOR),
            interior = ReadCover(host, BuiltInParameter.CLEAR_COVER_INTERIOR),
            other = ReadCover(host, BuiltInParameter.CLEAR_COVER_OTHER)
        }
        : new
        {
            top = ReadCover(host, BuiltInParameter.CLEAR_COVER_TOP),
            bottom = ReadCover(host, BuiltInParameter.CLEAR_COVER_BOTTOM),
            other = ReadCover(host, BuiltInParameter.CLEAR_COVER_OTHER)
        };

    static object ReadCover(Element host, BuiltInParameter parameterId)
    {
        var parameter = host.get_Parameter(parameterId);
        var source = parameterId.ToString();
        if (parameter is not { HasValue: true, StorageType: StorageType.ElementId } ||
            parameter.AsElementId() == ElementId.InvalidElementId)
            return new { status = "missing", source };
        if (host.Document.GetElement(parameter.AsElementId()) is not RebarCoverType cover)
            return new { status = "unresolved", source };
        var distanceM = UnitConverter.Length(cover.CoverDistance);
        if (!double.IsFinite(distanceM) || distanceM < 0)
            return new { status = "unresolved", source };
        return new { status = "observed", source, coverTypeUniqueId = cover.UniqueId,
            coverTypeName = cover.Name, distanceMm = Math.Round(distanceM * 1000, 6) };
    }

    static Observation DoorEvidence(ExportObject entry, FamilyInstance door, Phase[] phases,
        ILookup<string, ObjectRef> roomRefs) =>
        new(entry.Object, entry.RevitUniqueId, new
        {
            source = "Revit door exporter parameters",
            typeName = door.Symbol?.Name, typeRevitUniqueId = door.Symbol?.UniqueId,
            hostRevitUniqueId = door.Host?.UniqueId,
            nominalWidthM = Number(entry.Row, "width"), nominalHeightM = Number(entry.Row, "height"),
            operation = entry.Row.GetValueOrDefault("operation"),
            doorFireProtection = ReadDoorFireProtection(door),
            doorRoomRelation = ReadDoorRoomRelation(door, phases, roomRefs),
            doorClearWidthSample = DoorClearWidthEvidence.Read(door)
        }, [
            "Confirm door use and effective clear passage at the reviewed leaf angle and measurement line, accounting for frame and hardware.",
            "Confirm the applicable phase, adjacent space use and fire protection requirements. Fire protection parameters describe model settings."
        ]);

    sealed record DoorParameterEvidence<T>(string Status, string? OwnerRevitUniqueId, T Value);

    static object ReadDoorFireProtection(FamilyInstance door)
    {
        var symbol = door.Symbol;
        var instanceRating = ReadRating(door);
        var typeRating = ReadRating(symbol);
        var instanceSelfClosing = ReadSelfClosing(door);
        var typeSelfClosing = ReadSelfClosing(symbol);
        return new
        {
            fireRating = new
            {
                source = "Revit FIRE_RATING",
                instance = instanceRating, type = typeRating,
                conflict = instanceRating.Value is { } rating && typeRating.Value is { } typeRatingValue &&
                    !string.Equals(rating.Trim(), typeRatingValue.Trim(), StringComparison.Ordinal)
            },
            selfClosing = new
            {
                source = "Revit shared Yes/No parameter BIMDown_DoorSelfClosing",
                instance = instanceSelfClosing, type = typeSelfClosing,
                conflict = instanceSelfClosing.Value is { } configured && typeSelfClosing.Value is { } typeSelfClosingValue &&
                    configured != typeSelfClosingValue
            }
        };

        static DoorParameterEvidence<string?> ReadRating(Element? element)
        {
            var parameter = element?.get_Parameter(BuiltInParameter.FIRE_RATING);
            if (parameter is not { HasValue: true }) return new("missing", element?.UniqueId, null);
            if (parameter.StorageType != StorageType.String) return new("invalid", element?.UniqueId, null);
            var value = parameter.AsString();
            return string.IsNullOrWhiteSpace(value)
                ? new("missing", element?.UniqueId, null)
                : new("observed", element?.UniqueId, value);
        }

        static DoorParameterEvidence<bool?> ReadSelfClosing(Element? element)
        {
            const string name = "BIMDown_DoorSelfClosing";
            var parameters = element?.GetParameters(name).Where(parameter => parameter.IsShared).ToArray() ?? [];
            if (parameters.Length == 0) return new("missing", element?.UniqueId, null);
            if (parameters.Length > 1 || parameters[0].StorageType != StorageType.Integer ||
                parameters[0].Definition.GetDataType() != SpecTypeId.Boolean.YesNo)
                return new("invalid", element?.UniqueId, null);
            if (!parameters[0].HasValue) return new("missing", element?.UniqueId, null);
            return parameters[0].AsInteger() switch
            {
                0 => new("observed", element?.UniqueId, false),
                1 => new("observed", element?.UniqueId, true),
                _ => new("invalid", element?.UniqueId, null)
            };
        }
    }

    static object ReadDoorRoomRelation(FamilyInstance door, Phase[] phases, ILookup<string, ObjectRef> roomRefs)
    {
        var relations = new List<object>();
        foreach (var phase in phases)
        {
            var phaseStatus = door.GetPhaseStatus(phase.Id);
            if (phaseStatus is not (ElementOnPhaseStatus.New or ElementOnPhaseStatus.Existing or ElementOnPhaseStatus.Temporary))
                continue;
            relations.Add(new
            {
                phaseRevitUniqueId = phase.UniqueId,
                phaseName = phase.Name,
                doorPhaseStatus = phaseStatus.ToString(),
                from = ReadSide(door.get_FromRoom(phase)),
                to = ReadSide(door.get_ToRoom(phase))
            });
        }
        return new
        {
            status = relations.Count == 0 ? "no-applicable-phase" : "unreviewed",
            source = "Revit FromRoom(Phase) and ToRoom(Phase)",
            phases = relations
        };

        object ReadSide(Room? room)
        {
            if (room is null) return new { status = "no-room" };
            var refs = roomRefs[room.UniqueId].ToArray();
            var reference = refs.Length == 1 && refs[0].Scope != "global" ? refs[0] : null;
            var status = refs.Length switch
            {
                0 => "not-exported",
                1 when reference is null => "missing-level-scope",
                1 => "bound",
                _ => "ambiguous"
            };
            return new { status, revitUniqueId = room.UniqueId, room.Name, room.Number, @object = reference };
        }
    }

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
            windowAirtightness = ReadWindowAirtightness(window),
            windowSillClearanceSample = WindowSillClearanceEvidence.Read(window),
            windowPlacement = new
            {
                status = "unreviewed",
                source = "Revit INSTANCE_SILL_HEIGHT_PARAM and INSTANCE_HEAD_HEIGHT_PARAM",
                sillParameterM = sill,
                headParameterM = head
            }
        }, [.. review]);
    }

    static object ReadWindowAirtightness(FamilyInstance window)
    {
        var instance = Read(window, "instance");
        var type = window.Symbol is { } symbol ? Read(symbol, "type") : null;
        return new { instance, type };

        static object? Read(Element element, string scope)
        {
            const string gradeName = "BIMDown_AirtightnessGrade";
            const string basisName = "BIMDown_AirtightnessBasis";
            const string sourceName = "BIMDown_AirtightnessSource";
            var grade = element.GetParameters(gradeName).Where(p => p.IsShared && p.HasValue).ToArray();
            var basis = element.GetParameters(basisName).Where(p => p.IsShared && p.HasValue).ToArray();
            var source = element.GetParameters(sourceName).Where(p => p.IsShared && p.HasValue).ToArray();
            if (grade.Length + basis.Length + source.Length == 0) return null;
            if (grade.Length != 1 || basis.Length != 1 || source.Length != 1 ||
                grade[0].StorageType != StorageType.Integer || grade[0].AsInteger() <= 0 ||
                basis[0].StorageType != StorageType.String || source[0].StorageType != StorageType.String ||
                string.IsNullOrWhiteSpace(basis[0].AsString()) || string.IsNullOrWhiteSpace(source[0].AsString()))
                return new { status = "invalid", scope, ownerRevitUniqueId = element.UniqueId };
            return new { status = "observed", scope, ownerRevitUniqueId = element.UniqueId, grade = grade[0].AsInteger(),
                basis = basis[0].AsString().Trim(), source = source[0].AsString().Trim() };
        }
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
