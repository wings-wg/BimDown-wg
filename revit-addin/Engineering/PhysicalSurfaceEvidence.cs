using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Engineering;

internal static class PhysicalSurfaceEvidence
{
    // Revit internal feet. Treat only sub-0.004 mm endpoint discrepancies as coincident.
    const double EndpointTolerance = 1e-5;

    internal static object Read(HostObject host) => new
    {
        source = "Revit HostObjectUtils.GetTopFaces/GetBottomFaces and Face.GetEdgesAsCurveLoops",
        frame = "revit-host-internal-xyz",
        unit = "m",
        status = "unreviewed",
        top = ReadSide(host, HostObjectUtils.GetTopFaces),
        bottom = ReadSide(host, HostObjectUtils.GetBottomFaces)
    };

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
        return new { status = faces.Count == 0 ? "unavailable" : diagnostics.Count == 0 ? "available" : "partial",
            faces, diagnostics };
    }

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
                loops.Add(ConnectLoop(edges).Select(Metres).ToArray());
            }
        }
        if (loops.Count == 0) throw new InvalidOperationException("Face has no edge loops.");
        var elevation = loops.SelectMany(loop => loop).Select(point => point[2]).ToArray();
        var planar = face as PlanarFace;
        var normal = planar?.FaceNormal;
        var horizontal = normal is not null && Math.Abs(normal.X) <= 1e-8 && Math.Abs(normal.Y) <= 1e-8;
        return new
        {
            kind = planar is null ? "nonplanar" : horizontal ? "horizontal" : "inclined",
            edgeSampling = tessellated ? "revit-curve-tessellation" : "linear",
            loopsM = loops,
            minBoundaryZM = elevation.Min(),
            maxBoundaryZM = elevation.Max(),
            horizontalElevationM = horizontal ? UnitConverter.Length(planar!.Origin.Z) : (double?)null,
            normal = normal is null ? null : new[] { normal.X, normal.Y, normal.Z }
        };
    }

    static List<XYZ> ConnectLoop(List<XYZ[]> edges)
    {
        if (edges.Count == 0) throw new InvalidOperationException("Face boundary loop is empty.");
        var points = edges[0].ToList();
        edges.RemoveAt(0);
        while (edges.Count > 0)
        {
            var end = points[^1];
            var matches = edges.Select((edge, index) => (edge, index,
                    forward: end.DistanceTo(edge[0]) <= EndpointTolerance,
                    reverse: end.DistanceTo(edge[^1]) <= EndpointTolerance))
                .Where(match => match.forward || match.reverse).Take(2).ToList();
            if (matches.Count != 1) throw new InvalidOperationException("Face boundary is disconnected or branches.");
            var (edge, index, forward, _) = matches[0];
            points.AddRange((forward ? edge : edge.Reverse()).Skip(1));
            edges.RemoveAt(index);
        }
        if (points.Count < 4 || points[0].DistanceTo(points[^1]) > EndpointTolerance)
            throw new InvalidOperationException("Face boundary is open or degenerate.");
        points[^1] = points[0];
        return points;
    }

    static double[] Metres(XYZ point) =>
        [UnitConverter.Length(point.X), UnitConverter.Length(point.Y), UnitConverter.Length(point.Z)];
}
