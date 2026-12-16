using System.Globalization;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Row = System.Collections.Generic.Dictionary<string, string?>;

namespace BimDown.RevitAddin.Tables;

internal static class StairPlacementExporter
{
    const double ElevationToleranceFeet = 1e-6;
    sealed record Placement(Level Base, Level Top, double ShiftMetres);

    internal static void Expand(Document doc, List<(ITableExporter Exporter, List<Row> Rows)> tables)
    {
        var levels = FindRows("level").Select(row => row["id"]).ToHashSet();
        var stairs = FindRows("stair");
        if (levels.Count == 0 || stairs.Count == 0) return;
        var runs = FindRows("stair_run");
        var landings = FindRows("stair_landing");
        var runsByHost = ByHost(runs);
        var landingsByHost = ByHost(landings);
        foreach (var parent in stairs.ToArray())
        {
            if (!parent.ContainsKey("_stair_container") || parent["id"] is not { } uid ||
                doc.GetElement(uid) is not Stairs stair || stair.MultistoryStairsId == ElementId.InvalidElementId ||
                doc.GetElement(stair.MultistoryStairsId) is not MultistoryStairs group)
                continue;
            var sourceRuns = runsByHost[uid].ToArray();
            var sourceLandings = landingsByHost[uid].ToArray();
            try
            {
                if (StairTableExporters.BaseLevel(stair) is not { } sourceBase ||
                    parent.GetValueOrDefault("top_level_id") is not { } topUid || doc.GetElement(topUid) is not Level sourceTop ||
                    !HasAllParts(doc, stair.GetStairsRuns(), sourceRuns) || !HasAllParts(doc, stair.GetStairsLandings(), sourceLandings))
                    continue;
                var placements = ResolvePlacements(stair, group, sourceBase, sourceTop, levels);
                if (placements.Length < 2) continue;
                MarkPlacement(parent, sourceBase, 0);
                foreach (var child in sourceRuns.Concat(sourceLandings)) MarkPlacement(child, sourceBase, 0);
                foreach (var placement in placements.Where(item => item.Base.Id != sourceBase.Id))
                {
                    var copy = Copy(parent, placement);
                    copy["base_level_id"] = placement.Base.UniqueId;
                    copy["top_level_id"] = placement.Top.UniqueId;
                    stairs.Add(copy);
                    CopyParts(sourceRuns, runs, copy, placement);
                    CopyParts(sourceLandings, landings, copy, placement);
                }
            }
            catch (Autodesk.Revit.Exceptions.ApplicationException)
            {
                // A placement the API cannot resolve stays on its representative level.
                parent["_stair_placement_unresolved"] = "true";
            }
        }

        List<Row> FindRows(string name) => tables.FirstOrDefault(table => table.Exporter.TableName == name).Rows ?? [];
    }

    static ILookup<string, Row> ByHost(IEnumerable<Row> rows) => rows.Where(row => row.GetValueOrDefault("host_id") is not null)
        .ToLookup(row => row["host_id"]!);

    static bool HasAllParts(Document doc, ICollection<ElementId> ids, Row[] rows) => ids.Count == rows.Length &&
        rows.Select(row => row["id"]).ToHashSet().SetEquals(ids.Select(id => doc.GetElement(id)?.UniqueId));

    static Placement[] ResolvePlacements(Stairs stair, MultistoryStairs group, Level sourceBase, Level sourceTop,
        HashSet<string?> exportedLevels)
    {
        var ids = group.GetStairsPlacementLevels(stair);
        var rise = sourceTop.ProjectElevation - sourceBase.ProjectElevation;
        if (ids.Count < 2 || !ids.Contains(sourceBase.Id) || !double.IsFinite(rise) || rise <= 0) return [];
        var doc = stair.Document;
        var connected = group.GetAllConnectedLevels().Select(id => doc.GetElement(id)).OfType<Level>().ToArray();
        var placements = new List<Placement>();
        foreach (var id in ids.Distinct())
        {
            if (doc.GetElement(id) is not Level level || group.GetStairsOnLevel(id)?.Id != stair.Id ||
                !exportedLevels.Contains(level.UniqueId) || Math.Abs(level.Elevation - level.ProjectElevation) > ElevationToleranceFeet)
                return [];
            var top = connected.Where(candidate => Math.Abs(candidate.ProjectElevation - level.ProjectElevation - rise) <= ElevationToleranceFeet).ToArray();
            if (top is not [Level topLevel] || !exportedLevels.Contains(topLevel.UniqueId) ||
                (id == sourceBase.Id && topLevel.Id != sourceTop.Id)) return [];
            placements.Add(new(level, topLevel, UnitConverter.Length(level.ProjectElevation - sourceBase.ProjectElevation)));
        }
        return placements.OrderBy(placement => placement.Base.ProjectElevation).ThenBy(placement => placement.Base.Id.Value).ToArray();
    }

    static void MarkPlacement(Row row, Level level, double shiftMetres)
    {
        row["_stair_placement_level_uid"] = level.UniqueId;
        row["_stair_z_shift_m"] = shiftMetres.ToString("R", CultureInfo.InvariantCulture);
    }

    static Row Copy(Row source, Placement placement)
    {
        var copy = new Row(source)
        {
            ["id"] = $"{source["id"]}@{placement.Base.UniqueId}",
            ["_derived_kind"] = "stair-placement",
            ["_derived_from"] = source["id"],
            ["level_id"] = placement.Base.UniqueId,
            ["_stair_copy"] = "true",
        };
        MarkPlacement(copy, placement.Base, placement.ShiftMetres);
        return copy;
    }

    static void CopyParts(Row[] parts, List<Row> rows, Row host, Placement placement)
    {
        foreach (var part in parts)
        {
            var copy = Copy(part, placement);
            copy["host_id"] = host["id"];
            // A landing's offset is relative to its placement level and is kept as-is.
            foreach (var field in new[] { "start_z", "end_z" })
                if (double.TryParse(copy.GetValueOrDefault(field), NumberStyles.Float, CultureInfo.InvariantCulture, out var z))
                    copy[field] = (z + placement.ShiftMetres).ToString("0.######", CultureInfo.InvariantCulture);
            rows.Add(copy);
        }
    }
}
