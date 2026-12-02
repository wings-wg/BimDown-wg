using System.Globalization;
using System.Text.Json;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using BimDown.RevitAddin.Engineering;
using BimDown.RevitAddin.Extractors;

namespace BimDown.RevitAddin.Tables;

internal static class StairTableExporters
{
    internal static ITableExporter Run() => new TableExporter("stair_run", [BuiltInCategory.OST_StairsRuns],
        new CompositeExtractor(CompositeExtractor.ExpandSpatialLineElement(), ["host_id", "width", "step_count"],
            e => ReadRun((StairsRun)e)), e => e is StairsRun);

    internal static ITableExporter Landing() => new TableExporter("stair_landing", [BuiltInCategory.OST_StairsLandings],
        new CompositeExtractor([new ElementExtractor()], ["host_id", "thickness"],
            e => ReadLanding((StairsLanding)e)), e => e is StairsLanding);

    internal static Dictionary<string, string?> Container(Stairs stair)
    {
        var level = BaseLevel(stair);
        return new()
        {
            ["_stair_container"] = "true",
            ["level_id"] = level?.UniqueId,
            ["base_level_id"] = level?.UniqueId,
            ["start_x"] = null,
            ["start_y"] = null,
            ["end_x"] = null,
            ["end_y"] = null,
        };
    }

    internal static Level? BaseLevel(Stairs? stair)
    {
        if (stair is null) return null;
        var parameterId = stair.get_Parameter(BuiltInParameter.STAIRS_BASE_LEVEL_PARAM)?.AsElementId();
        return parameterId is not null && stair.Document.GetElement(parameterId) is Level level
            ? level : stair.Document.GetElement(stair.LevelId) as Level;
    }

    static double? Offset(Stairs? stair) =>
        stair?.get_Parameter(BuiltInParameter.STAIRS_BASE_OFFSET) is { HasValue: true, StorageType: StorageType.Double } offset
            ? offset.AsDouble() : null;

    static Dictionary<string, string?> ReadRun(StairsRun run)
    {
        var stair = run.GetStairs();
        var level = BaseLevel(stair);
        var row = new Dictionary<string, string?>
        {
            ["host_id"] = stair?.UniqueId,
            ["level_id"] = level?.UniqueId,
            ["width"] = run.ActualRunWidth > 0 ? Metres(run.ActualRunWidth) : null,
            ["step_count"] = run.ActualRisersNumber.ToString(CultureInfo.InvariantCulture),
            ["start_x"] = null, ["start_y"] = null, ["end_x"] = null, ["end_y"] = null,
        };
        using var path = run.GetStairsPath();
        var segments = path.ToArray();
        if (level is null || Offset(stair) is not double offset || Math.Abs(level.Elevation - level.ProjectElevation) > 1e-7 ||
            segments is not [Line line] || run.StairsRunStyle != StairsRunStyle.Straight || run.TopElevation <= run.BaseElevation)
            return row;

        var start = line.GetEndPoint(0);
        var end = line.GetEndPoint(1);
        var baseElevation = level.ProjectElevation + offset;
        row["start_x"] = Metres(start.X);
        row["start_y"] = Metres(start.Y);
        row["start_z"] = Metres(baseElevation + run.BaseElevation);
        row["end_x"] = Metres(end.X);
        row["end_y"] = Metres(end.Y);
        row["end_z"] = Metres(baseElevation + run.TopElevation);
        return row;
    }

    static Dictionary<string, string?> ReadLanding(StairsLanding landing)
    {
        var stair = landing.GetStairs();
        var level = BaseLevel(stair);
        var row = new Dictionary<string, string?>
        {
            ["host_id"] = stair?.UniqueId,
            ["level_id"] = level?.UniqueId,
            ["thickness"] = landing.Thickness > 0 ? Metres(landing.Thickness) : null,
            ["base_offset"] = null,
        };
        if (level is null || Offset(stair) is not double offset) return row;
        using var loop = landing.GetFootprintBoundary();
        var points = new List<PlanPoint>();
        foreach (var curve in loop)
        {
            var vertices = curve.Tessellate().Select(p => new PlanPoint(UnitConverter.Length(p.X), UnitConverter.Length(p.Y))).ToArray();
            if (vertices.Length < 2 || (points.Count > 0 && !RoomFootprint.Near(points[^1], vertices[0]))) return row;
            foreach (var point in vertices)
                if (points.Count == 0 || !RoomFootprint.Near(points[^1], point)) points.Add(point);
            if (curve is not Line) row["_stair_boundary_sampling"] = "tessellated";
        }
        if (points.Count < 4 || !RoomFootprint.Near(points[0], points[^1])) return row;
        points.RemoveAt(points.Count - 1);
        try { row["points"] = JsonSerializer.Serialize(RoomFootprint.Polygon([points])[0]); }
        catch (ArgumentException) { return row; }
        row["base_offset"] = Metres(offset + landing.BaseElevation);
        return row;
    }

    static string? Metres(double value) => double.IsFinite(value)
        ? UnitConverter.Length(value).ToString("0.######", CultureInfo.InvariantCulture) : null;
}
