using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Space = Autodesk.Revit.DB.Mechanical.Space;

namespace BimDown.RevitAddin;

/// <summary>
/// V25 optional native 3D solid-overlap evidence for linked Room/MEP Space pairs.
/// Volumes and boolean intersections are Revit model observations pending an
/// independent geometry check; bounding boxes only screen candidates.
/// </summary>
internal static class DatasetSolidOverlaps
{
    internal const string AlgorithmVersion = "solid-volume-overlap@1";
    internal const string ReferenceFrame = "host-internal-xyz";
    internal const string SourceUnit = "ft3";
    internal const string CanonicalUnit = "m3";
    internal const double DefaultToleranceM3 = 1e-6;
    internal const int DefaultMaxPairs = 2000;
    internal const double CubicFeetToCubicMetres = 0.028316846592;

    internal sealed record Options(
        bool Enabled,
        string HostRevision,
        string LinkedDocumentId,
        string LinkedRevision,
        string[] PlacementPath,
        double VolumeToleranceM3 = DefaultToleranceM3,
        int MaxPairs = DefaultMaxPairs);

    sealed record Entry(string Id, string Kind, string PhaseId, SpatialElement Element, double[]? BoxFt);
    sealed record Candidate(string SourceId, string SourceKind, string SourcePhaseId,
        string TargetId, string TargetKind, string TargetPhaseId, string CandidateSource);

    static string BoundaryOption(SpatialElementBoundaryLocation location) => location switch
    {
        SpatialElementBoundaryLocation.Finish => "finish",
        SpatialElementBoundaryLocation.Center => "center",
        SpatialElementBoundaryLocation.CoreBoundary => "core-boundary",
        SpatialElementBoundaryLocation.CoreCenter => "core-center",
        _ => "finish",
    };

    static string PairKey(string sourceId, string targetId, string sourcePhase, string targetPhase) =>
        sourceId + "\u0000" + targetId + "\u0000" + sourcePhase + "\u0000" + targetPhase;

    static double[]? ReadBox(SpatialElement element)
    {
        try
        {
            var box = element.get_BoundingBox(null);
            if (box == null) return null;
            var values = new[] { box.Min.X, box.Min.Y, box.Min.Z, box.Max.X, box.Max.Y, box.Max.Z };
            if (values.Any(v => !double.IsFinite(v)) || box.Max.X < box.Min.X || box.Max.Y < box.Min.Y || box.Max.Z < box.Min.Z)
                return null;
            return values;
        }
        catch (Exception) { return null; }
    }

    static double[] TransformBox(double[] box, Transform placement)
    {
        double minX = double.PositiveInfinity, minY = double.PositiveInfinity, minZ = double.PositiveInfinity;
        double maxX = double.NegativeInfinity, maxY = double.NegativeInfinity, maxZ = double.NegativeInfinity;
        foreach (var x in new[] { box[0], box[3] })
            foreach (var y in new[] { box[1], box[4] })
                foreach (var z in new[] { box[2], box[5] })
                {
                    var p = placement.OfPoint(new XYZ(x, y, z));
                    minX = Math.Min(minX, p.X); maxX = Math.Max(maxX, p.X);
                    minY = Math.Min(minY, p.Y); maxY = Math.Max(maxY, p.Y);
                    minZ = Math.Min(minZ, p.Z); maxZ = Math.Max(maxZ, p.Z);
                }
        return [minX, minY, minZ, maxX, maxY, maxZ];
    }

    static bool BoxesIntersect(double[] a, double[] b, double toleranceFt) =>
        a[0] <= b[3] + toleranceFt && b[0] <= a[3] + toleranceFt &&
        a[1] <= b[4] + toleranceFt && b[1] <= a[4] + toleranceFt &&
        a[2] <= b[5] + toleranceFt && b[2] <= a[5] + toleranceFt;

    static List<Entry> LinkedEntries(Document linked)
    {
        var entries = new List<Entry>();
        foreach (var element in new FilteredElementCollector(linked).OfClass(typeof(SpatialElement)))
        {
            if (element is not (Room or Space) || element is not SpatialElement spatial) continue;
            string? phaseId = null;
            try
            {
                var phase = spatial.get_Parameter(BuiltInParameter.ROOM_PHASE)?.AsElementId();
                phaseId = phase == null ? null : (linked.GetElement(phase) as Phase)?.UniqueId;
            }
            catch (Exception) { }
            entries.Add(new Entry(spatial.UniqueId, spatial is Room ? "room" : "mep-space", phaseId ?? "",
                spatial, ReadBox(spatial)));
        }
        return entries;
    }

    internal static object Build(
        Document hostDoc,
        Document linkedDoc,
        Transform placement,
        IReadOnlyDictionary<string, DatasetLinkedSpaces.Site> hostSites,
        IReadOnlyDictionary<string, string> phaseMap,
        IReadOnlySet<string> gridHitPairs,
        Options options)
    {
        if (!options.Enabled) return new { status = "not-requested" };
        try
        {
            if (placement == null) return new { status = "unavailable", reason = "missing-link-transform" };
            if (!(options.VolumeToleranceM3 > 0) || options.VolumeToleranceM3 > 1e-2 ||
                !double.IsFinite(options.VolumeToleranceM3))
                return new { status = "unavailable", reason = "invalid-volume-tolerance" };

            var hostEntries = new List<Entry>();
            foreach (var (uid, site) in hostSites)
            {
                if (site.status is not ("inside" or "outside")) continue;
                if (hostDoc.GetElement(uid) is not SpatialElement spatial || site.phaseId == null) continue;
                hostEntries.Add(new Entry(uid, site.kind, site.phaseId, spatial, ReadBox(spatial)));
            }
            var linkedEntries = LinkedEntries(linkedDoc);
            var hostMap = hostEntries.ToDictionary(e => e.Id);
            var linkedMap = linkedEntries.ToDictionary(e => e.Id);
            int noBox = hostEntries.Count(e => e.BoxFt == null) + linkedEntries.Count(e => e.BoxFt == null);
            int incomparable = hostEntries.Count(e => !phaseMap.ContainsKey(e.PhaseId));
            double toleranceFt = UnitConverter.LengthToFeet(options.VolumeToleranceM3);
            var gridKeys = new HashSet<string>(gridHitPairs);
            var candidates = new List<Candidate>();
            var bboxKeys = new HashSet<string>();
            int gridMissed = 0;

            foreach (var host in hostEntries)
            {
                if (!phaseMap.TryGetValue(host.PhaseId, out var linkedPhase) || host.BoxFt is not { } hostBox) continue;
                foreach (var target in linkedEntries)
                {
                    if (target.PhaseId != linkedPhase || target.Kind == host.Kind || target.BoxFt is not { } targetBox) continue;
                    var transformed = TransformBox(targetBox, placement);
                    if (!BoxesIntersect(hostBox, transformed, toleranceFt)) continue;
                    var key = PairKey(host.Id, target.Id, host.PhaseId, target.PhaseId);
                    bboxKeys.Add(key);
                    var source = gridKeys.Contains(key) ? "grid-and-bbox" : "bbox-only";
                    if (source == "bbox-only") gridMissed++;
                    candidates.Add(new Candidate(host.Id, host.Kind, host.PhaseId, target.Id, target.Kind,
                        target.PhaseId, source));
                }
            }
            foreach (var key in gridKeys)
            {
                if (bboxKeys.Contains(key)) continue;
                var parts = key.Split('\u0000');
                if (parts.Length != 4 || !hostMap.TryGetValue(parts[0], out var host) ||
                    !linkedMap.TryGetValue(parts[1], out var target)) continue;
                candidates.Add(new Candidate(host.Id, host.Kind, parts[2], target.Id, target.Kind,
                    parts[3], "grid-only"));
            }
            candidates.Sort((a, b) => string.CompareOrdinal(PairKey(a.SourceId, a.TargetId, a.SourcePhaseId, a.TargetPhaseId),
                PairKey(b.SourceId, b.TargetId, b.SourcePhaseId, b.TargetPhaseId)));
            int maxPairs = Math.Max(0, options.MaxPairs);
            int processed = Math.Min(maxPairs, candidates.Count);
            bool truncated = processed < candidates.Count;
            bool mirrored = placement.Determinant < 0;
            var records = new List<object>(processed);
            for (int i = 0; i < processed; i++)
                records.Add(Extract(hostDoc, linkedDoc, placement, candidates[i], options, mirrored));
            if (!mirrored)
            {
                foreach (var group in records.OfType<Dictionary<string, object?>>()
                    .Where(r => r["status"] as string == "completed")
                    .GroupBy(r => (string)r["sourceId"]! + "\u0000" + (string)r["sourcePhaseId"]!))
                {
                    var positive = group.Where(r => r["relationClass"] as string == "positive-overlap").ToArray();
                    double? unionM3;
                    if (positive.Length == 0) unionM3 = 0;
                    else if (positive.Length == 1) unionM3 = (double)positive[0]["overlapVolumeM3"]!;
                    else
                    {
                        var first = group.First();
                        unionM3 = TryUnionOverlapVolumeM3(hostDoc, linkedDoc, placement,
                            (string)first["sourceId"]!, (string)first["sourcePhaseId"]!,
                            group.Select(r => (string)r["targetId"]!).ToArray(), options);
                    }
                    if (unionM3 is { } coverage)
                        foreach (var record in group) record["unionCoverageM3"] = Math.Round(coverage, 6);
                }
            }
            return new
            {
                status = "completed",
                hostRevision = options.HostRevision,
                linkedDocumentId = options.LinkedDocumentId,
                linkedRevision = options.LinkedRevision,
                placementPath = options.PlacementPath,
                referenceFrame = ReferenceFrame,
                sourceUnit = SourceUnit,
                canonicalUnit = CanonicalUnit,
                boundaryOption = "finish",
                volumeToleranceM3 = options.VolumeToleranceM3,
                algorithmVersion = AlgorithmVersion,
                budget = new { maxPairs, processedPairs = processed, truncated,
                    unprocessedPairs = candidates.Count - processed },
                omissions = new { gridMissedPairs = gridMissed, noBoundingBoxCount = noBox,
                    incomparableCount = incomparable },
                records,
            };
        }
        catch (Exception ex) { return new { status = "extraction-failed", reason = ex.GetType().Name }; }
    }

    static object Extract(Document hostDoc, Document linkedDoc, Transform placement, Candidate c, Options options, bool mirrored)
    {
        Dictionary<string, object?> Identity(object extra)
        {
            var result = new Dictionary<string, object?>
            {
                ["sourceId"] = c.SourceId, ["sourceKind"] = c.SourceKind, ["sourcePhaseId"] = c.SourcePhaseId,
                ["targetId"] = c.TargetId, ["targetKind"] = c.TargetKind, ["targetPhaseId"] = c.TargetPhaseId,
                ["candidateSource"] = c.CandidateSource,
            };
            foreach (var property in extra.GetType().GetProperties())
                result[property.Name] = property.GetValue(extra);
            return result;
        }
        if (mirrored) return Identity(new { status = "degraded-mirror", reason = "mirrored-link-transform" });
        try
        {
            if (hostDoc.GetElement(c.SourceId) is not SpatialElement source ||
                linkedDoc.GetElement(c.TargetId) is not SpatialElement target)
                return Identity(new { status = "unavailable", reason = "missing-spatial-element" });
            if (!DatasetVerticalSegments.TryExtractClosedSolids(hostDoc, source, SpatialElementBoundaryLocation.Finish,
                    out var sourceSolids, out var sourceReason))
                return Identity(new { status = "degraded-invalid-solid", reason = sourceReason ?? "missing-source-solid" });
            if (!DatasetVerticalSegments.TryExtractClosedSolids(linkedDoc, target, SpatialElementBoundaryLocation.Finish,
                    out var targetSolids, out var targetReason))
                return Identity(new { status = "degraded-invalid-solid", reason = targetReason ?? "missing-target-solid" });
            var targetInHost = targetSolids.Select(s => SolidUtils.CreateTransformed(s, placement)).ToList();
            double sourceFt3 = sourceSolids.Sum(s => s.Volume);
            double targetFt3 = targetInHost.Sum(s => s.Volume);
            double overlapFt3 = 0;
            bool booleanReturnedSolid = false;
            var toleranceFt3 = options.VolumeToleranceM3 / CubicFeetToCubicMetres;
            foreach (var a in sourceSolids)
            {
                var boxA = a.GetBoundingBox();
                foreach (var b in targetInHost)
                {
                    var boxB = b.GetBoundingBox();
                    if (boxA == null || boxB == null || !BoxesIntersect(
                        [boxA.Min.X, boxA.Min.Y, boxA.Min.Z, boxA.Max.X, boxA.Max.Y, boxA.Max.Z],
                        [boxB.Min.X, boxB.Min.Y, boxB.Min.Z, boxB.Max.X, boxB.Max.Y, boxB.Max.Z], toleranceFt3)) continue;
                    Solid? intersection;
                    try
                    {
                        intersection = BooleanOperationsUtils.ExecuteBooleanOperation(a, b, BooleanOperationsType.Intersect);
                    }
                    catch (Autodesk.Revit.Exceptions.ApplicationException)
                    {
                        return Identity(new { status = "extraction-failed", reason = "native-boolean-intersection-failed" });
                    }
                    if (intersection == null) continue;
                    if (intersection.Volume > 0) overlapFt3 += intersection.Volume;
                    else if (intersection.Faces.Size > 0) booleanReturnedSolid = true;
                }
            }
            overlapFt3 = Math.Clamp(overlapFt3, 0, Math.Min(sourceFt3, targetFt3));
            double sourceM3 = sourceFt3 * CubicFeetToCubicMetres;
            double targetM3 = targetFt3 * CubicFeetToCubicMetres;
            double overlapM3 = overlapFt3 * CubicFeetToCubicMetres;
            string relation = overlapM3 > options.VolumeToleranceM3 ? "positive-overlap"
                : overlapM3 > 0 ? "sub-tolerance-indeterminate"
                : booleanReturnedSolid ? "touch-only" : "disjoint";
            return Identity(new
            {
                status = "completed", sourceVolumeM3 = Math.Round(sourceM3, 6),
                targetVolumeM3 = Math.Round(targetM3, 6), overlapVolumeM3 = Math.Round(overlapM3, 6),
                sourceRatio = sourceM3 > 0 ? Math.Round(Math.Min(1, overlapM3 / sourceM3), 6) : (double?)null,
                targetRatio = targetM3 > 0 ? Math.Round(Math.Min(1, overlapM3 / targetM3), 6) : (double?)null,
                relationClass = relation,
                solidMeta = new { multiSolid = sourceSolids.Count > 1 || targetInHost.Count > 1, mirroredTransform = false },
            });
        }
        catch (Exception ex) { return Identity(new { status = "extraction-failed", reason = ex.GetType().Name }); }
    }

    /// <summary>
    /// Exact union volume of the positive source∩target solids for one source.
    /// Returns null instead of approximating when Revit's boolean union cannot
    /// complete; the optional unionCoverageM3 field is then omitted for safety.
    /// </summary>
    static double? TryUnionOverlapVolumeM3(Document hostDoc, Document linkedDoc, Transform placement,
        string sourceId, string sourcePhaseId, string[] targetIds, Options options)
    {
        try
        {
            if (hostDoc.GetElement(sourceId) is not SpatialElement source ||
                !DatasetVerticalSegments.TryExtractClosedSolids(hostDoc, source, SpatialElementBoundaryLocation.Finish,
                    out var sourceSolids, out _)) return null;
            var overlaps = new List<Solid>();
            foreach (var targetId in targetIds)
            {
                if (linkedDoc.GetElement(targetId) is not SpatialElement target ||
                    !DatasetVerticalSegments.TryExtractClosedSolids(linkedDoc, target, SpatialElementBoundaryLocation.Finish,
                        out var targets, out _)) continue;
                foreach (var a in sourceSolids)
                    foreach (var rawTarget in targets)
                    {
                        var b = SolidUtils.CreateTransformed(rawTarget, placement);
                        try
                        {
                            var hit = BooleanOperationsUtils.ExecuteBooleanOperation(a, b, BooleanOperationsType.Intersect);
                            if (hit != null && hit.Volume > 1e-12 && hit.Faces.Size > 0) overlaps.Add(hit);
                        }
                        catch (Autodesk.Revit.Exceptions.ApplicationException) { }
                    }
            }
            if (overlaps.Count == 0) return 0;
            var union = overlaps[0];
            for (int i = 1; i < overlaps.Count; i++)
            {
                try
                {
                    union = BooleanOperationsUtils.ExecuteBooleanOperation(union, overlaps[i], BooleanOperationsType.Union);
                }
                catch (Autodesk.Revit.Exceptions.ApplicationException) { return null; }
                if (union == null || !double.IsFinite(union.Volume) || union.Volume < 0) return null;
            }
            return union.Volume * CubicFeetToCubicMetres;
        }
        catch (Exception) { return null; }
    }
}
