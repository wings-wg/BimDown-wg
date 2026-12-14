using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;

namespace BimDown.RevitAddin.Engineering;

internal static class QuantityEvidence
{
    internal static object? Read(ExportObject entry, Element element, Func<object> roomRelation)
    {
        var table = entry.Object.Table;
        string? Text(string name) => SharedInstanceEvidenceParameter.Read(element, "BIMDown_" + name,
            SpecTypeId.String.Text, StorageType.String)?.AsString()?.Trim();
        double? Length(string name)
        {
            var p = SharedInstanceEvidenceParameter.Read(element, "BIMDown_" + name, SpecTypeId.Length, StorageType.Double);
            return p != null && p.AsDouble() > 0 ? UnitConverter.Length(p.AsDouble()) : null;
        }
        string? Finish(BuiltInParameter id) => element.get_Parameter(id)?.AsString()?.Trim();
        if (element is Room)
            return new
            {
                openingInventory = Text("RoomOpeningInventory"),
                floorFinish = Finish(BuiltInParameter.ROOM_FINISH_FLOOR),
                baseFinish = Finish(BuiltInParameter.ROOM_FINISH_BASE),
                wallFinish = Finish(BuiltInParameter.ROOM_FINISH_WALL),
                ceilingFinish = Finish(BuiltInParameter.ROOM_FINISH_CEILING),
                finishHeightM = Length("RoomFinishHeight"), finishHeightSource = Text("RoomFinishHeightSource")
            };
        if (table is "door" or "window")
            return new
            {
                roomRelation = roomRelation(), deductionWidthM = Length("DeductionWidth"),
                deductionHeightM = Length("DeductionHeight"), deductionSource = Text("DeductionSource")
            };
        if (table is not ("wall" or "structure_wall" or "slab" or "structure_slab" or "column" or
            "structure_column" or "beam" or "foundation" or "mep_node")) return null;
        var type = element.Document.GetElement(element.GetTypeId()) as ElementType;
        var materials = element.GetMaterialIds(false).Select(id => element.Document.GetElement(id)?.Name)
            .Where(name => !string.IsNullOrWhiteSpace(name)).Distinct().Order().ToArray();
        if (table == "mep_node")
            return new
            {
                family = type?.FamilyName, type = type?.Name, materials, category = element.Category?.Name,
                specification = Text("Specification") ?? Finish(BuiltInParameter.RBS_CALCULATED_SIZE),
                connection = Text("Connection"), pressureClass = Text("PressureClass"),
                system = Finish(BuiltInParameter.RBS_SYSTEM_NAME_PARAM), subType = Text("AccessoryKind") ?? type?.FamilyName
            };
        object? Measure(BuiltInParameter id, string unit, Func<double, double> convert)
        {
            var parameter = element.get_Parameter(id);
            if (parameter is not { HasValue: true, StorageType: StorageType.Double }) return null;
            var value = convert(parameter.AsDouble());
            return double.IsFinite(value) && value >= 0 ? new { value, unit, source = id.ToString() } : null;
        }
        return new
        {
            family = type?.FamilyName, type = type?.Name, materials,
            function = (element as Wall)?.WallType.Function.ToString().ToLowerInvariant(),
            zone = Text("Zone"), pour = Text("Pour"),
            volume = Measure(BuiltInParameter.HOST_VOLUME_COMPUTED, "m3", UnitConverter.Volume),
            area = Measure(BuiltInParameter.HOST_AREA_COMPUTED, "m2", UnitConverter.Area)
        };
    }
}
