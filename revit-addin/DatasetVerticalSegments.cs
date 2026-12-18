using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Space = Autodesk.Revit.DB.Mechanical.Space;

namespace BimDown.RevitAddin;

/// <summary>
/// V24.3: extracts coaxial vertical line-segment intersections against native
/// Revit Room and MEP Space solids along a fixed linked-document XY axis.
/// Bounding-box heights, level heights, and discrete sample points are never
/// substituted for closed solid intersections.
/// </summary>
internal static class DatasetVerticalSegments
{
    internal const string ReferenceFrame = "linked-internal-xyz";
    internal const string SourceUnit = "ft";
    internal const string CanonicalUnit = "m";
    internal const string AlgorithmVersion = "vertical-line-interval@1";
    internal const double DefaultToleranceM = 1e-6;
    internal const double DefaultMarginM = 0.5;

    internal sealed record Options(
        bool Enabled,
        string HostRevision,
        string LinkedDocumentId,
        string LinkedRevision,
        string[] PlacementPath,
        SpatialElementBoundaryLocation BoundaryLocation = SpatialElementBoundaryLocation.Finish,
        double ToleranceM = DefaultToleranceM,
        double MarginM = DefaultMarginM);

    internal sealed record HitRequest(
        string SourceId,
        string SourceKind,
        string TargetId,
        string TargetKind,
        string SourcePhaseId,
        string TargetPhaseId,
        int GridIndex,
        XYZ LinkedHitFeet);

    internal sealed record SegmentRecord(
        double startM,
        double endM,
        double startFt,
        double endFt);

    internal sealed record LineRecord(
        double[] linkedStartM,
        double[] linkedEndM,
        double[] hostStartM,
        double[] hostEndM,
        double marginM);

    internal static string GeometrySourceTag(SpatialElementBoundaryLocation location) => location switch
    {
        SpatialElementBoundaryLocation.Finish => "revit-spatial-solid:finish",
        SpatialElementBoundaryLocation.Center => "revit-spatial-solid:center",
        SpatialElementBoundaryLocation.CoreBoundary => "revit-spatial-solid:core-boundary",
        SpatialElementBoundaryLocation.CoreCenter => "revit-spatial-solid:core-center",
        _ => "revit-spatial-solid",
    };

    internal static bool IsParallelToHostZ(Transform placement, double tolerance = 1e-6)
    {
        var bz = placement.BasisZ;
        return Math.Abs(bz.X) <= tolerance &&
               Math.Abs(bz.Y) <= tolerance &&
               Math.Abs(Math.Abs(bz.Z) - 1.0) <= tolerance;
    }

    internal static object Build(
        Document hostDoc,
        Document linkedDoc,
        Transform placement,
        IReadOnlyList<HitRequest> requests,
        Options options)
    {
        if (!options.Enabled)
        {
            return new { status = "not-requested" };
        }

        if (placement == null)
        {
            return new { status = "unavailable", reason = "missing-link-transform" };
        }

        Transform inverse;
        try
        {
            inverse = placement.Inverse;
        }
        catch (Exception)
        {
            return new { status = "unavailable", reason = "non-invertible-link-transform" };
        }

        var parallelToHostZ = IsParallelToHostZ(placement);
        var geometrySource = GeometrySourceTag(options.BoundaryLocation);
        var records = new List<object>(requests.Count);

        foreach (var req in requests)
        {
            records.Add(ExtractSingle(hostDoc, linkedDoc, placement, inverse, parallelToHostZ, req, options));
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
            geometrySource,
            toleranceM = options.ToleranceM,
            algorithmVersion = AlgorithmVersion,
            records,
        };
    }

    static object ExtractSingle(
        Document hostDoc,
        Document linkedDoc,
        Transform placement,
        Transform inverse,
        bool parallelToHostZ,
        HitRequest req,
        Options options)
    {
        try
        {
            if (hostDoc.GetElement(req.SourceId) is not SpatialElement sourceElement)
                return Unavailable(req, "missing-source-element");
            if (linkedDoc.GetElement(req.TargetId) is not SpatialElement targetElement)
                return Unavailable(req, "missing-target-element");

            if (!TryExtractClosedSolids(hostDoc, sourceElement, options.BoundaryLocation, out var sourceSolids, out var srcReason))
                return Unavailable(req, srcReason ?? "missing-source-solid");

            if (!TryExtractClosedSolids(linkedDoc, targetElement, options.BoundaryLocation, out var targetSolids, out var tgtReason))
                return Unavailable(req, tgtReason ?? "missing-target-solid");

            if (!TryComputeLinkedZSpanFeet(sourceElement, targetElement, inverse, options.MarginM, out var zMinFt, out var zMaxFt))
                return Unavailable(req, "invalid-bounding-box-span");

            var linkedStartFt = new XYZ(req.LinkedHitFeet.X, req.LinkedHitFeet.Y, zMinFt);
            var linkedEndFt = new XYZ(req.LinkedHitFeet.X, req.LinkedHitFeet.Y, zMaxFt);
            var hostStartFt = placement.OfPoint(linkedStartFt);
            var hostEndFt = placement.OfPoint(linkedEndFt);

            if (linkedStartFt.DistanceTo(linkedEndFt) <= 1e-6 || hostStartFt.DistanceTo(hostEndFt) <= 1e-6)
                return Unavailable(req, "degenerate-vertical-line");

            var linkedLine = Line.CreateBound(linkedStartFt, linkedEndFt);
            var hostLine = Line.CreateBound(hostStartFt, hostEndFt);

            var sourceSegments = IntersectSolidsAlongLinkedZ(sourceSolids, hostLine, inverse);
            var targetSegments = IntersectSolidsAlongLinkedZ(targetSolids, linkedLine, null);

            var lineRecord = new LineRecord(
                Metres(linkedStartFt),
                Metres(linkedEndFt),
                Metres(hostStartFt),
                Metres(hostEndFt),
                options.MarginM);

            return new
            {
                sourceId = req.SourceId,
                sourceKind = req.SourceKind,
                targetId = req.TargetId,
                targetKind = req.TargetKind,
                sourcePhaseId = req.SourcePhaseId,
                targetPhaseId = req.TargetPhaseId,
                gridIndex = req.GridIndex,
                status = "completed",
                parallelToHostZ,
                line = lineRecord,
                sourceSegmentsM = sourceSegments,
                targetSegmentsM = targetSegments,
            };
        }
        catch (Exception ex)
        {
            return new
            {
                sourceId = req.SourceId,
                sourceKind = req.SourceKind,
                targetId = req.TargetId,
                targetKind = req.TargetKind,
                sourcePhaseId = req.SourcePhaseId,
                targetPhaseId = req.TargetPhaseId,
                gridIndex = req.GridIndex,
                status = "extraction-failed",
                reason = ex.GetType().Name,
            };
        }
    }

    static object Unavailable(HitRequest req, string reason) => new
    {
        sourceId = req.SourceId,
        sourceKind = req.SourceKind,
        targetId = req.TargetId,
        targetKind = req.TargetKind,
        sourcePhaseId = req.SourcePhaseId,
        targetPhaseId = req.TargetPhaseId,
        gridIndex = req.GridIndex,
        status = "unavailable",
        reason,
    };

    /// <summary>
    /// Extracts positive-volume closed solids from a Room or MEP Space using
    /// SpatialElementGeometryCalculator with explicit boundary location.
    /// Revit 2026 can reject the calculator for a linked MEP Space even when
    /// CanCalculateGeometry is true; in that case use the native Solid returned
    /// by the spatial element's own geometry. Never synthesize a solid from a
    /// bounding box, level height or discrete sample points.
    /// </summary>
    internal static bool TryExtractClosedSolids(
        Document doc,
        SpatialElement element,
        SpatialElementBoundaryLocation boundaryLocation,
        out List<Solid> solids,
        out string? reason)
    {
        solids = new List<Solid>();
        reason = null;

        if (element.Area <= 0)
        {
            reason = "unplaced-or-unbounded-spatial-element";
            return false;
        }

        var calcOptions = new SpatialElementBoundaryOptions
        {
            SpatialElementBoundaryLocation = boundaryLocation,
            StoreFreeBoundaryFaces = false,
        };

        try
        {
            using var calculator = new SpatialElementGeometryCalculator(doc, calcOptions);
            var solid = calculator.CalculateSpatialElementGeometry(element)?.GetGeometry();
            if (solid != null && solid.Volume > 1e-9 && solid.Faces.Size > 0)
            {
                solids.Add(solid);
                return true;
            }
        }
        catch (Exception) { }

        try
        {
            var options = new Autodesk.Revit.DB.Options
            {
                ComputeReferences = false,
                IncludeNonVisibleObjects = true,
                DetailLevel = ViewDetailLevel.Fine,
            };
            var geometry = element.get_Geometry(options);
            if (geometry != null)
                foreach (var solid in geometry.OfType<Solid>())
                    if (solid.Volume > 1e-9 && solid.Faces.Size > 0) solids.Add(solid);
            if (solids.Count > 0) return true;
            reason = "missing-or-empty-spatial-solid";
            return false;
        }
        catch (Exception)
        {
            reason = "native-spatial-solid-extraction-failed";
            return false;
        }
    }

    /// <summary>
    /// Computes linked-frame Z bounds covering all 8 transformed corners of the host source
    /// bounding box and the linked target bounding box, plus symmetric marginM.
    /// </summary>
    internal static bool TryComputeLinkedZSpanFeet(
        Element hostSource,
        Element linkedTarget,
        Transform hostToLinked,
        double marginM,
        out double zMinFt,
        out double zMaxFt)
    {
        zMinFt = double.PositiveInfinity;
        zMaxFt = double.NegativeInfinity;

        var srcBox = hostSource.get_BoundingBox(null);
        var tgtBox = linkedTarget.get_BoundingBox(null);
        if (srcBox == null || tgtBox == null) return false;

        foreach (var corner in Corners(srcBox))
        {
            var local = hostToLinked.OfPoint(corner);
            if (!double.IsFinite(local.Z)) return false;
            if (local.Z < zMinFt) zMinFt = local.Z;
            if (local.Z > zMaxFt) zMaxFt = local.Z;
        }

        if (!double.IsFinite(tgtBox.Min.Z) || !double.IsFinite(tgtBox.Max.Z)) return false;
        if (tgtBox.Min.Z < zMinFt) zMinFt = tgtBox.Min.Z;
        if (tgtBox.Max.Z > zMaxFt) zMaxFt = tgtBox.Max.Z;

        if (!double.IsFinite(zMinFt) || !double.IsFinite(zMaxFt) || zMaxFt <= zMinFt) return false;

        var marginFt = UnitConverter.LengthToFeet(Math.Max(0, marginM));
        zMinFt -= marginFt;
        zMaxFt += marginFt;
        return zMinFt < zMaxFt;
    }

    static IEnumerable<XYZ> Corners(BoundingBoxXYZ box)
    {
        double[] xs = [box.Min.X, box.Max.X];
        double[] ys = [box.Min.Y, box.Max.Y];
        double[] zs = [box.Min.Z, box.Max.Z];
        foreach (var x in xs)
            foreach (var y in ys)
                foreach (var z in zs)
                    yield return new XYZ(x, y, z);
    }

    static List<SegmentRecord> IntersectSolidsAlongLinkedZ(
        IReadOnlyList<Solid> solids,
        Line lineInSolidDoc,
        Transform? solidDocToLinked)
    {
        var raw = new List<SegmentRecord>();
        var intersectOpts = new SolidCurveIntersectionOptions
        {
            ResultType = SolidCurveIntersectionMode.CurveSegmentsInside,
        };

        foreach (var solid in solids)
        {
            using var result = solid.IntersectWithCurve(lineInSolidDoc, intersectOpts);
            if (result == null) continue;
            for (int i = 0; i < result.SegmentCount; i++)
            {
                var curve = result.GetCurveSegment(i);
                var p0 = curve.GetEndPoint(0);
                var p1 = curve.GetEndPoint(1);
                if (solidDocToLinked != null)
                {
                    p0 = solidDocToLinked.OfPoint(p0);
                    p1 = solidDocToLinked.OfPoint(p1);
                }

                var startFt = Math.Min(p0.Z, p1.Z);
                var endFt = Math.Max(p0.Z, p1.Z);
                if (!double.IsFinite(startFt) || !double.IsFinite(endFt)) continue;

                raw.Add(new SegmentRecord(
                    UnitConverter.Length(startFt),
                    UnitConverter.Length(endFt),
                    startFt,
                    endFt));
            }
        }

        raw.Sort((a, b) => a.startFt != b.startFt ? a.startFt.CompareTo(b.startFt) : a.endFt.CompareTo(b.endFt));
        return raw;
    }

    static double[] Metres(XYZ p) => [UnitConverter.Length(p.X), UnitConverter.Length(p.Y), UnitConverter.Length(p.Z)];
}
