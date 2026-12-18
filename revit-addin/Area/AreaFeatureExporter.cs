using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using System.Text.Json;

namespace BimDown.RevitAddin.Area;

/// <summary>Host-document room evidence. No view creation, model mutation or linked-model inference.</summary>
internal static class AreaFeatureExporter
{
    // Explicit shared/project text parameters: "true"/"false" only; absent stays unknown.
    static bool? Confirmed(Element element, string name)
    {
        var value = element.LookupParameter("BimDown_Area_" + name)?.AsString();
        return bool.TryParse(value, out var parsed) ? parsed : null;
    }

    internal static void Write(Document doc, string directory,
        IReadOnlyDictionary<string, string> ids, Func<string, string?> scopeOf, List<string> errors)
    {
        // Keep every mapped room in the evidence, including rooms whose geometry
        // cannot be extracted. Missing evidence is never silently dropped or
        // turned into zero/false observations.
        var rooms = new FilteredElementCollector(doc).OfClass(typeof(SpatialElement)).OfType<Room>()
            .Select(room => (Room: room, Scope: scopeOf(room.UniqueId)))
            .Where(item => item.Scope is not null)
            .OrderBy(item => item.Scope, StringComparer.Ordinal)
            .ThenBy(item => item.Room.UniqueId, StringComparer.Ordinal).ToList();
        var doors = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Doors)
            .WhereElementIsNotElementType().OfType<FamilyInstance>().ToList();
        var covers = new List<(string Id, Solid Solid, BoundingBoxXYZ Box)>();
        int coverGeometryWarnings = 0;
        BuiltInCategory[] coverCategories = rooms.Count == 0 ? [] :
            [BuiltInCategory.OST_Roofs, BuiltInCategory.OST_Floors, BuiltInCategory.OST_Ceilings];
        foreach (var category in coverCategories)
            foreach (var element in new FilteredElementCollector(doc).OfCategory(category).WhereElementIsNotElementType())
                try
                {
                    var box = element.get_BoundingBox(null);
                    if (box is null) continue;
                    var geometry = element.get_Geometry(new Options { DetailLevel = ViewDetailLevel.Fine });
                    if (geometry is null) continue;
                    foreach (var solid in GeometryUtils.PositiveVolumeSolids(geometry)) covers.Add((element.UniqueId, solid, box));
                }
                catch (Exception ex)
                {
                    coverGeometryWarnings++;
                    errors.Add($"Area cover geometry {element.UniqueId}: {ex.Message}");
                }
        var results = new List<object>();
        int observed = 0, unavailable = 0, extractionFailed = 0;
        foreach (var (room, scope) in rooms)
        {
            var id = ids.GetValueOrDefault(room.UniqueId);
            var confirmationSource = "Optional BimDown_Area_* text parameters; geometry remains evidence";
            var reviewReasons = new[] { "Sampled cover is not exact area coverage", "Room boundary does not prove full-height enclosure",
                "Door adjacency does not establish indoor use or traversability", "Host document only; links, design options and non-door openings require review" };
            object Missing(string status, string reason, string? detail = null)
            {
                if (status == "extraction-failed")
                {
                    extractionFailed++;
                    // Keep the established warning text for the pipeline/UI while
                    // also persisting a structured per-room failure record.
                    errors.Add($"Area room {room.UniqueId}: {detail ?? reason}");
                }
                else unavailable++;
                return new
                {
                    id, scope, uuid = room.UniqueId, name = room.Name, status, reason, detail,
                    isCommon = (bool?)null, covered = (bool?)null, enclosed = (bool?)null,
                    connectedToIndoor = (bool?)null, confirmationSource,
                    coverEvidence = new
                    {
                        status = "unavailable", reason, samples = (int?)null, coveredSamples = (int?)null,
                        sampledCoverageRatio = (double?)null, coverUuids = Array.Empty<string>(),
                        method = "uniform-XY-upward-solid-intersection", sampleStepMetres = (double?)null, maxRayMetres = 100
                    },
                    enclosureEvidence = new
                    {
                        status = "unavailable", reason, boundaryUuids = Array.Empty<string>(),
                        allBoundariesAreWalls = (bool?)null
                    },
                    connections = Array.Empty<object>(), reviewReasons
                };
            }
            try
            {
                if (room.Area <= 0)
                {
                    results.Add(Missing("unavailable", "non-positive-area"));
                    continue;
                }
                if (room.Location is not LocationPoint location)
                {
                    results.Add(Missing("unavailable", "missing-location-point"));
                    continue;
                }
                var box = room.get_BoundingBox(null);
                if (box is null)
                {
                    results.Add(Missing("unavailable", "missing-bounding-box"));
                    continue;
                }
                var origin = location.Point;
                var z = origin.Z + UnitConverter.LengthToFeet(0.1);
                var step = UnitConverter.LengthToFeet(0.5);
                // Cap work for large spaces; each sample has the same cell area.
                step = Math.Max(step, Math.Sqrt(Math.Max(0, (box.Max.X - box.Min.X) * (box.Max.Y - box.Min.Y)) / 10000));
                var hitIds = new HashSet<string>();
                int samples = 0, covered = 0;
                for (double x = box.Min.X + step / 2; x < box.Max.X; x += step)
                    for (double y = box.Min.Y + step / 2; y < box.Max.Y; y += step)
                    {
                        var p = new XYZ(x, y, z);
                        if (!room.IsPointInRoom(p)) continue;
                        samples++;
                        using var ray = Line.CreateBound(p, p + XYZ.BasisZ * UnitConverter.LengthToFeet(100));
                        var nearest = double.PositiveInfinity;
                        string? hit = null;
                        foreach (var cover in covers)
                        {
                            if (x < cover.Box.Min.X || x > cover.Box.Max.X || y < cover.Box.Min.Y || y > cover.Box.Max.Y || cover.Box.Max.Z <= z) continue;
                            using var intersection = cover.Solid.IntersectWithCurve(ray, new SolidCurveIntersectionOptions());
                            if (intersection.SegmentCount == 0) continue;
                            var distance = intersection.GetCurveSegment(0).GetEndPoint(0).DistanceTo(p);
                            if (distance < nearest) { nearest = distance; hit = cover.Id; }
                        }
                        if (hit is not null) { covered++; hitIds.Add(hit); }
                    }
                var boundaryIds = new HashSet<string>();
                bool boundariesSupported = true;
                var loops = room.GetBoundarySegments(new SpatialElementBoundaryOptions());
                if (loops is null || loops.Count == 0) boundariesSupported = false;
                else foreach (var loop in loops)
                    foreach (var segment in loop)
                    {
                        var boundary = doc.GetElement(segment.ElementId);
                        if (boundary is null) { boundariesSupported = false; continue; }
                        boundaryIds.Add(boundary.UniqueId);
                        // Room separators, linked boundaries and railings do not prove enclosure.
                        if (boundary is not Wall) boundariesSupported = false;
                    }
                var connections = new List<object>();
                foreach (var door in doors)
                {
                    // Resolve at the room's phase, rather than the document's last phase.
                    var phase = doc.GetElement(room.get_Parameter(BuiltInParameter.ROOM_PHASE).AsElementId()) as Phase;
                    if (phase is null) continue;
                    var from = door.get_FromRoom(phase);
                    var to = door.get_ToRoom(phase);
                    if (from?.Id != room.Id && to?.Id != room.Id) continue;
                    var other = from?.Id == room.Id ? to : from;
                    connections.Add(new { doorUuid = door.UniqueId, targetRoomUuid = other?.UniqueId,
                        targetId = other is null ? null : ids.GetValueOrDefault(other.UniqueId),
                        isUnitEntrance = Confirmed(door, "IsUnitEntrance"),
                        relation = other is null ? "unresolved_or_exterior" : "door_adjacency" });
                }
                observed++;
                results.Add(new {
                    id, scope, uuid = room.UniqueId, name = room.Name, status = "observed",
                    reason = (string?)null, detail = (string?)null,
                    phaseUuid = doc.GetElement(room.get_Parameter(BuiltInParameter.ROOM_PHASE).AsElementId())?.UniqueId,
                    isCommon = Confirmed(room, "IsCommon"),
                    // Sampling evidence is deliberately not asserted as an exact coverage boolean.
                    covered = Confirmed(room, "Covered"), enclosed = Confirmed(room, "Enclosed"),
                    connectedToIndoor = Confirmed(room, "ConnectedToIndoor"),
                    confirmationSource,
                    coverEvidence = new { status = samples == 0 ? "unavailable" : "observed",
                        reason = samples == 0 ? "no-interior-samples" : null, samples, coveredSamples = covered,
                        sampledCoverageRatio = samples == 0 ? (double?)null : (double?)covered / samples,
                        coverUuids = hitIds.OrderBy(x => x), method = "uniform-XY-upward-solid-intersection",
                        sampleStepMetres = UnitConverter.Length(step), maxRayMetres = 100 },
                    enclosureEvidence = new { boundaryUuids = boundaryIds.OrderBy(x => x),
                        allBoundariesAreWalls = boundariesSupported,
                        status = "requires-wall-height-and-opening-review" },
                    connections,
                    reviewReasons
                });
            }
            catch (Exception ex)
            {
                results.Add(Missing("extraction-failed", "geometry-extraction-failed", ex.Message));
            }
        }
        File.WriteAllText(Path.Combine(directory, "area_features.json"), JsonSerializer.Serialize(
            new
            {
                version = 2, units = "m", source = "Revit room evidence",
                summary = new
                {
                    total = rooms.Count, observed, unavailable, extractionFailed,
                    coverGeometryWarnings
                },
                rooms = results
            },
            new JsonSerializerOptions { WriteIndented = true }));
    }
}
