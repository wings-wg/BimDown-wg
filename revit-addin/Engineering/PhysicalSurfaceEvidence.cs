using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Engineering;

internal static class PhysicalSurfaceEvidence
{
    // Revit internal feet. Treat only sub-0.004 mm endpoint discrepancies as coincident.
    const double EndpointTolerance = 1e-5;
    const double NormalTolerance = 1e-8;

    internal static object Read(HostObject host) => new
    {
        source = "Revit HostObjectUtils.GetTopFaces/GetBottomFaces and Face.GetEdgesAsCurveLoops",
        frame = "revit-host-internal-xyz",
        unit = "m",
        status = "unreviewed",
        top = ReadSide(host, HostObjectUtils.GetTopFaces),
        bottom = ReadSide(host, HostObjectUtils.GetBottomFaces)
    };

    internal static object ReadWallSides(Wall wall) => new
    {
        source = "Revit HostObjectUtils.GetSideFaces and Face.GetEdgesAsCurveLoops",
        frame = "revit-host-internal-xyz",
        unit = "m",
        status = "unreviewed",
        exterior = ReadSide(wall, host => HostObjectUtils.GetSideFaces(host, ShellLayerType.Exterior)),
        interior = ReadSide(wall, host => HostObjectUtils.GetSideFaces(host, ShellLayerType.Interior))
    };

    internal static object ReadColumnHorizontalFaces(FamilyInstance column)
    {
        var upward = new List<object>();
        var downward = new List<object>();
        var upwardIssues = new List<string>();
        var downwardIssues = new List<string>();
        var solidCount = 0;
        try
        {
            using var options = new Options { DetailLevel = ViewDetailLevel.Fine };
            using var geometry = column.get_Geometry(options);
            if (geometry is not null)
            {
                foreach (var solid in GeometryUtils.PositiveVolumeSolids(geometry))
                {
                    solidCount++;
                    var upwardBefore = upward.Count;
                    var downwardBefore = downward.Count;
                    foreach (Face face in solid.Faces)
                    {
                        if (face is not PlanarFace planar || !IsHorizontal(planar.FaceNormal)) continue;
                        var (faces, issues) = planar.FaceNormal.Z > 0 ? (upward, upwardIssues) : (downward, downwardIssues);
                        try { faces.Add(ReadFace(planar)); }
                        catch (Exception ex) { issues.Add($"Solid {solidCount}: {ex.Message}"); }
                    }
                    if (upward.Count == upwardBefore) upwardIssues.Add($"Solid {solidCount}: no usable upward horizontal face.");
                    if (downward.Count == downwardBefore) downwardIssues.Add($"Solid {solidCount}: no usable downward horizontal face.");
                }
            }
        }
        catch (Exception ex)
        {
            upwardIssues.Add(ex.Message);
            downwardIssues.Add(ex.Message);
        }
        return new
        {
            source = "Revit Element.get_Geometry (Fine), GeometryInstance.GetInstanceGeometry and Face.GetEdgesAsCurveLoops",
            frame = "revit-host-internal-xyz",
            unit = "m",
            status = "unreviewed",
            upward = SideResult(upward, upwardIssues, "Revit returned no positive-volume column solid."),
            downward = SideResult(downward, downwardIssues, "Revit returned no positive-volume column solid.")
        };
    }

    static object ReadSide(HostObject host, Func<HostObject, IList<Reference>> select)
    {
        var faces = new List<object>();
        var diagnostics = new List<string>();
        try
        {
            foreach (var reference in select(host))
            {
                try
                {
                    using var face = host.GetGeometryObjectFromReference(reference) as Face
                        ?? throw new InvalidOperationException("Reference did not resolve to a face.");
                    faces.Add(ReadFace(face));
                }
                catch (Exception ex)
                {
                    diagnostics.Add(ex.Message);
                }
            }
        }
        catch (Exception ex)
        {
            diagnostics.Add(ex.Message);
        }
        return SideResult(faces, diagnostics, "Revit returned no face references.");
    }

    static object SideResult(List<object> faces, List<string> diagnostics, string emptyMessage)
    {
        if (faces.Count == 0 && diagnostics.Count == 0) diagnostics.Add(emptyMessage);
        return new { status = faces.Count == 0 ? "unavailable" : diagnostics.Count == 0 ? "available" : "partial",
            faces, diagnostics };
    }

    static bool IsHorizontal(XYZ normal) =>
        Math.Abs(normal.X) <= NormalTolerance && Math.Abs(normal.Y) <= NormalTolerance;

    static object ReadFace(Face face)
    {
        var loops = new List<double[][]>();
        var tessellated = false;
        foreach (var loop in face.GetEdgesAsCurveLoops())
        {
            using (loop)
            {
                var edges = new List<XYZ[]>();
                foreach (var curve in loop)
                {
                    using (curve)
                    {
                        tessellated |= curve is not Line;
                        var vertices = curve.Tessellate().ToArray();
                        if (vertices.Length < 2) throw new InvalidOperationException("Face edge has no usable coordinates.");
                        edges.Add(vertices);
                    }
                }
                loops.Add(GeometryUtils.ConnectClosedLoop(edges, (a, b) => a.DistanceTo(b) <= EndpointTolerance)
                    .Select(Metres).ToArray());
            }
        }
        if (loops.Count == 0) throw new InvalidOperationException("Face has no edge loops.");
        var elevation = loops.SelectMany(loop => loop).Select(point => point[2]).ToArray();
        var planar = face as PlanarFace;
        var normal = planar?.FaceNormal;
        var horizontal = normal is not null && IsHorizontal(normal);
        return new
        {
            kind = normal is null ? "nonplanar" : horizontal ? "horizontal" : Math.Abs(normal.Z) <= NormalTolerance ? "vertical" : "inclined",
            edgeSampling = tessellated ? "revit-curve-tessellation" : "linear",
            loopsM = loops,
            minBoundaryZM = elevation.Min(),
            maxBoundaryZM = elevation.Max(),
            horizontalElevationM = horizontal ? UnitConverter.Length(planar!.Origin.Z) : (double?)null,
            normal = normal is null ? null : new[] { normal.X, normal.Y, normal.Z }
        };
    }

    static double[] Metres(XYZ point) =>
        [UnitConverter.Length(point.X), UnitConverter.Length(point.Y), UnitConverter.Length(point.Z)];
}
