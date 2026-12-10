using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Engineering;

internal static class SlabThicknessEvidence
{
    const double GeometryToleranceFeet = 1e-6;
    const double EdgeClearanceFeet = 1e-5;
    const double ThicknessToleranceMetres = 1e-6;
    const int MaximumSamplesPerFace = 24;
    const string Source = "Revit HostObjectUtils, Face.Project and Solid.IntersectWithCurve";

    internal static object Read(Floor floor, CompoundStructure? compound)
    {
        var layers = compound?.GetLayers();
        if (layers is not { Count: 1 } || layers[0].Function != MaterialFunctionAssignment.Structure ||
            compound!.VariableLayerIndex != -1 || layers[0].Width <= 0)
            return Missing("structure-layer");

        try
        {
            var topRefs = HostObjectUtils.GetTopFaces(floor);
            var bottomRefs = HostObjectUtils.GetBottomFaces(floor);
            if (topRefs.Count != 1 || bottomRefs.Count != 1) return Missing("face-count");
            using var top = floor.GetGeometryObjectFromReference(topRefs[0]) as PlanarFace;
            using var bottom = floor.GetGeometryObjectFromReference(bottomRefs[0]) as PlanarFace;
            if (top is null || bottom is null || top.FaceNormal.Z < 1 - 1e-8 || bottom.FaceNormal.Z > -1 + 1e-8 ||
                Math.Abs(top.FaceNormal.X) > 1e-8 || Math.Abs(top.FaceNormal.Y) > 1e-8 ||
                Math.Abs(bottom.FaceNormal.X) > 1e-8 || Math.Abs(bottom.FaceNormal.Y) > 1e-8)
                return Missing("horizontal-faces");

            var thicknessM = UnitConverter.Length(top.Origin.Z - bottom.Origin.Z);
            var layerWidthM = UnitConverter.Length(layers[0].Width);
            if (thicknessM <= 0 || Math.Abs(thicknessM - layerWidthM) > ThicknessToleranceMetres)
                return Missing("thickness-mismatch");

            using var options = new Options { DetailLevel = ViewDetailLevel.Fine };
            using var geometry = floor.get_Geometry(options);
            var solids = geometry is null ? [] : GeometryUtils.PositiveVolumeSolids(geometry).ToArray();
            if (solids.Length != 1) return Missing("single-solid");
            using var intersectionOptions = new SolidCurveIntersectionOptions
            {
                ResultType = SolidCurveIntersectionMode.CurveSegmentsInside
            };
            foreach (var sample in SamplePoints(top).Concat(SamplePoints(bottom)))
            {
                var high = new XYZ(sample.X, sample.Y, top.Origin.Z);
                var low = new XYZ(sample.X, sample.Y, bottom.Origin.Z);
                if (!OnFace(top, high) || !OnFace(bottom, low)) continue;
                using var line = Line.CreateBound(low, high);
                using var intersection = solids[0].IntersectWithCurve(line, intersectionOptions);
                if (intersection.SegmentCount != 1) continue;
                using var segment = intersection.GetCurveSegment(0);
                if (Math.Abs(segment.Length - line.Length) > GeometryToleranceFeet) continue;
                var x = UnitConverter.Length(sample.X);
                var y = UnitConverter.Length(sample.Y);
                return new
                {
                    status = "unreviewed", source = Source, frame = "revit-host-internal-xyz", unit = "m",
                    method = "vertical-segment-through-single-fixed-structural-layer",
                    measurementGroup = FormattableString.Invariant($"revit-host-internal-xyz / XY({x:F6}, {y:F6}) m"),
                    pointXYM = new[] { x, y }, upperM = UnitConverter.Length(high.Z), lowerM = UnitConverter.Length(low.Z),
                    sampledThicknessM = thicknessM, typeLayerWidthM = layerWidthM, continuousSolid = true,
                };
            }
            return Missing("no-verified-sample");
        }
        catch (Exception ex)
        {
            return new { status = "unavailable", source = Source, reason = "revit-geometry-error",
                diagnostic = string.IsNullOrWhiteSpace(ex.Message) ? ex.GetType().Name : ex.Message };
        }
    }

    static object Missing(string reason) => new { status = "unavailable", source = Source, reason };

    static bool OnFace(PlanarFace face, XYZ point)
    {
        using var projection = face.Project(point);
        if (projection is null || projection.XYZPoint.DistanceTo(point) > GeometryToleranceFeet) return false;
        var uv = projection.UVPoint;
        return face.IsInside(uv) &&
            face.IsInside(new UV(uv.U + EdgeClearanceFeet, uv.V)) &&
            face.IsInside(new UV(uv.U - EdgeClearanceFeet, uv.V)) &&
            face.IsInside(new UV(uv.U, uv.V + EdgeClearanceFeet)) &&
            face.IsInside(new UV(uv.U, uv.V - EdgeClearanceFeet));
    }

    static XYZ[] SamplePoints(PlanarFace face)
    {
        using var mesh = face.Triangulate();
        return Enumerable.Range(0, mesh.NumTriangles).Select(i =>
        {
            var triangle = mesh.get_Triangle(i);
            var a = triangle.get_Vertex(0);
            var b = triangle.get_Vertex(1);
            var c = triangle.get_Vertex(2);
            return (Point: (a + b + c) / 3, Area: (b - a).CrossProduct(c - a).GetLength());
        }).Where(sample => sample.Area > 0).OrderByDescending(sample => sample.Area)
            .Take(MaximumSamplesPerFace).Select(sample => sample.Point).ToArray();
    }
}
