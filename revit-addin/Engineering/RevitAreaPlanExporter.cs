using Autodesk.Revit.DB;
using RevitArea = Autodesk.Revit.DB.Area;

namespace BimDown.RevitAddin.Engineering;

internal static class RevitAreaPlanExporter
{
    internal static void Write(Document doc, string output, string modelRevision, IReadOnlyDictionary<string, string> ids)
    {
        var areas = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Areas)
            .WhereElementIsNotElementType().OfType<RevitArea>().OrderBy(area => area.Id.Value);
        EngineeringEvidenceExporter.WriteJson(Path.Combine(output, "revit_area_plans.json"), new
        {
            version = 1, modelRevision, frame = "revit-host-internal-xy", unit = "m",
            source = "Revit Area.Area, Area.AreaScheme and Area.GetBoundarySegments (Center)",
            areas = areas.Select(area => Read(area, ids)).ToArray()
        });
    }

    static object Read(RevitArea area, IReadOnlyDictionary<string, string> ids)
    {
        var level = area.Document.GetElement(area.LevelId) as Level;
        var levelId = level is null ? null : ids.GetValueOrDefault(level.UniqueId);
        var scheme = area.AreaScheme;
        var diagnostics = new List<string>();
        var boundaryUids = new HashSet<string>();
        var modelAreaM2 = area.Area > 0 ? UnitUtils.ConvertFromInternalUnits(area.Area, UnitTypeId.SquareMeters) : (double?)null;
        double[][][]? ringsM = null;
        string? sampling = null;
        if (levelId is null) diagnostics.Add("No exported BIMDown level binding.");
        if (scheme is null) diagnostics.Add("No Revit area scheme.");
        if (modelAreaM2 is null) diagnostics.Add("No positive Revit area. Check placement and boundary.");
        else
        {
            try
            {
                // Area lines can be offset and disconnected when the room Finish option is used.
                var (polygon, tessellated) = EngineeringEvidenceExporter.ExtractSpatialBoundary(
                    area, boundaryUids, SpatialElementBoundaryLocation.Center, reorderSegments: true);
                ringsM = polygon;
                sampling = tessellated ? "revit-curve-tessellation" : "linear";
            }
            catch (Exception ex) { diagnostics.Add($"Area boundary unavailable: {ex.Message}"); }
        }
        return new
        {
            id = area.UniqueId, levelId, levelRevitUniqueId = level?.UniqueId,
            schemeId = scheme?.UniqueId, schemeName = scheme?.Name, grossScheme = scheme?.IsGrossBuildingArea,
            number = area.Number, name = area.Name,
            modelAreaM2, ringsM, sampling,
            boundaryRevitUniqueIds = boundaryUids.OrderBy(id => id, StringComparer.Ordinal), diagnostics
        };
    }
}
