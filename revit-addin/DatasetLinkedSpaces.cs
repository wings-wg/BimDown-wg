using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Space = Autodesk.Revit.DB.Mechanical.Space;

namespace BimDown.RevitAddin;

// Coordinates are private, in each document's internal axes, converted to metres.
internal sealed class DatasetLinkedSpaces
{
    internal sealed record Sample(double[] pointM, string status);
    internal sealed record Grid(string status, double[]? boundsM = null, Sample[]? samples = null);
    internal sealed record Site(string kind, string? phaseId, string status, double[]? pointM, Grid? grid = null);

    static Grid ReadGrid(Element e, double z)
    {
        try
        {
            var box = e.get_BoundingBox(null);
            if (box == null || box.Max.X <= box.Min.X || box.Max.Y <= box.Min.Y)
                return new("unavailable");
            var min = Metres(box.Min);
            var max = Metres(box.Max);
            var samples = new List<Sample>();
            for (int i = 0; i < 9; i++)
            {
                var x = box.Min.X + (box.Max.X - box.Min.X) * (i % 3 + 0.5) / 3;
                var y = box.Min.Y + (box.Max.Y - box.Min.Y) * (i / 3 + 0.5) / 3;
                var point = new XYZ(x, y, z);
                try
                {
                    bool inside = e is Room r ? r.IsPointInRoom(point) : ((Space)e).IsPointInSpace(point);
                    samples.Add(new(Metres(point), inside ? "inside" : "outside"));
                }
                catch (Exception) { samples.Add(new(Metres(point), "extraction-failed")); }
            }
            return new("observed", [min[0], min[1], max[0], max[1]], samples.ToArray());
        }
        catch (Exception) { return new("extraction-failed"); }
    }

    internal readonly Dictionary<string, Site> Sites = new();
    static double[] Metres(XYZ p) => [UnitConverter.Length(p.X), UnitConverter.Length(p.Y), UnitConverter.Length(p.Z)];

    internal DatasetLinkedSpaces(Document doc)
    {
        foreach (var e in new FilteredElementCollector(doc).OfClass(typeof(SpatialElement)))
        {
            if (e is not (Room or Space)) continue;
            var kind = e is Room ? "room" : "mep-space";
            var id = e.UniqueId;
            string? phaseId = null;
            try
            {
                var phase = e.get_Parameter(BuiltInParameter.ROOM_PHASE)?.AsElementId();
                if (phase != null) phaseId = (doc.GetElement(phase) as Phase)?.UniqueId;
                if (phaseId == null || e.Location is not LocationPoint location)
                {
                    Sites[id] = new(kind, phaseId, "unavailable", null);
                    continue;
                }
                var point = location.Point + XYZ.BasisZ * UnitConverter.LengthToFeet(1);
                bool inside = e is Room room ? room.IsPointInRoom(point) : ((Space)e).IsPointInSpace(point);
                Sites[id] = new(kind, phaseId, inside ? "inside" : "outside", Metres(point), ReadGrid(e, point.Z));
            }
            catch (Exception) { Sites[id] = new(kind, phaseId, "extraction-failed", null); }
        }
    }

    static bool Contains(Element element, XYZ point) => element switch
    {
        Room room => room.IsPointInRoom(point),
        Space space => space.IsPointInSpace(point),
        _ => throw new InvalidDataException("Unexpected spatial element")
    };

    // Follow the linked document's vertical axis. Always test the original pair, not a new nearest target.
    static object CheckSlices(Document host, string sourceId, SpatialElement target, XYZ hit, Transform placement)
    {
        try
        {
            if (target.Location is not LocationPoint anchor) return new { status = "unavailable" };
            var z = anchor.Point.Z + UnitConverter.LengthToFeet(1);
            if (Math.Abs(UnitConverter.Length(z - hit.Z)) <= 1e-6) return new { status = "same-height" };
            var source = host.GetElement(sourceId);
            object At(double height)
            {
                var local = new XYZ(hit.X, hit.Y, height);
                var parent = placement.OfPoint(local);
                return new { pointM = Metres(local), hostPointM = Metres(parent),
                    sourceInside = Contains(source, parent), targetInside = Contains(target, local) };
            }
            return new { status = "observed", midpoint = At((hit.Z + z) / 2), reference = At(z) };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    internal object Check(
        RevitLinkInstance instance,
        Document linked,
        Transform? transform,
        DatasetVerticalSegments.Options? verticalOptions = null,
        DatasetSolidOverlaps.Options? solidOptions = null)
    {
        if (transform == null) return new { status = "unavailable" };
        try
        {
            var doc = instance.Document;
            var type = (RevitLinkType)doc.GetElement(instance.GetTypeId());
            var phaseMap = type.GetPhaseMap().ToDictionary(kv => doc.GetElement(kv.Key).UniqueId,
                kv => (Phase)linked.GetElement(kv.Value));
            var inverse = transform.Inverse;
            var verticalRequests = verticalOptions is { Enabled: true }
                ? new List<DatasetVerticalSegments.HitRequest>()
                : null;
            var gridHitPairs = solidOptions is { Enabled: true } ? new HashSet<string>() : null;
            object Probe(Site site, double[] xyz, string? gridSource = null, int gridIndex = -1)
            {
                if (!phaseMap.TryGetValue(site.phaseId!, out var phase)) return new { status = "unmapped" };
                try
                {
                    var point = inverse.OfPoint(new XYZ(xyz[0], xyz[1], xyz[2]) * UnitConverter.LengthToFeet(1));
                    SpatialElement? target = site.kind == "room" ? linked.GetSpaceAtPoint(point, phase)
                        : linked.GetRoomAtPoint(point, phase);
                    var inside = target switch
                    {
                        Room room => room.IsPointInRoom(point),
                        Space space => space.IsPointInSpace(point),
                        _ => false
                    };
                    if (inside && gridSource != null)
                    {
                        gridHitPairs?.Add(gridSource + "\u0000" + target!.UniqueId + "\u0000" + site.phaseId + "\u0000" + phase.UniqueId);
                        if (verticalRequests != null && gridIndex >= 0)
                        {
                            verticalRequests.Add(new DatasetVerticalSegments.HitRequest(
                                SourceId: gridSource,
                                SourceKind: site.kind,
                                TargetId: target!.UniqueId,
                                TargetKind: target is Room ? "room" : "mep-space",
                                SourcePhaseId: site.phaseId!,
                                TargetPhaseId: phase.UniqueId,
                                GridIndex: gridIndex,
                                LinkedHitFeet: point));
                        }
                        return new { status = "hit", pointM = Metres(point), targetId = target!.UniqueId,
                            slices = CheckSlices(doc, gridSource, target, point, transform) };
                    }
                    return new { status = target == null ? "no-hit" : inside ? "hit" : "inconsistent",
                        pointM = Metres(point), targetId = target?.UniqueId };
                }
                catch (Exception) { return new { status = "extraction-failed" }; }
            }
            var probes = new Dictionary<string, object>();
            var grids = new Dictionary<string, object?[]>();
            foreach (var (uid, site) in Sites)
            {
                if (site.status == "inside") probes[uid] = Probe(site, site.pointM!);
                if (site.grid?.samples is { } samples)
                    grids[uid] = samples.Select((s, idx) => s.status == "inside" ? Probe(site, s.pointM, uid, idx) : null).ToArray();
            }
            var mappedPhases = phaseMap.ToDictionary(kv => kv.Key, kv => kv.Value.UniqueId);
            var solid = solidOptions is { Enabled: true }
                ? DatasetSolidOverlaps.Build(doc, linked, transform, Sites, mappedPhases, gridHitPairs!, solidOptions)
                : null;
            if (verticalOptions != null)
            {
                var vertical = DatasetVerticalSegments.Build(
                    doc,
                    linked,
                    transform,
                    verticalRequests ?? (IReadOnlyList<DatasetVerticalSegments.HitRequest>)Array.Empty<DatasetVerticalSegments.HitRequest>(),
                    verticalOptions);
                if (solid != null)
                    return new { status = "observed", grids, phaseMap = mappedPhases, probes, vertical, solid };
                return new { status = "observed", grids, phaseMap = mappedPhases, probes, vertical };
            }
            if (solid != null) return new { status = "observed", grids, phaseMap = mappedPhases, probes, solid };
            return new { status = "observed", grids, phaseMap = mappedPhases, probes };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }
}
