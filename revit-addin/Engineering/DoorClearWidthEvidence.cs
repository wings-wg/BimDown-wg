using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Engineering;

internal static class DoorClearWidthEvidence
{
    const string WidthName = "BIMDown_DoorEffectiveClearWidth";
    const string AngleName = "BIMDown_DoorMeasuredOpeningAngle";
    const string LineName = "BIMDown_DoorClearWidthLine";
    const string SourceName = "BIMDown_DoorClearWidthSource";

    internal static object Read(FamilyInstance door)
    {
        var width = ReadOne(WidthName, SpecTypeId.Length, StorageType.Double);
        var angle = ReadOne(AngleName, SpecTypeId.Angle, StorageType.Double);
        var line = ReadOne(LineName, SpecTypeId.String.Text, StorageType.String);
        var source = ReadOne(SourceName, SpecTypeId.String.Text, StorageType.String);
        var missing = new[] { (WidthName, width), (AngleName, angle), (LineName, line), (SourceName, source) }
            .Where(field => field.Item2 is null).Select(field => field.Item1).ToArray();
        if (missing.Length > 0) return new { status = "missing-or-unusable-parameters", parameters = missing };
        var widthM = UnitUtils.ConvertFromInternalUnits(width!.AsDouble(), UnitTypeId.Meters);
        var openingAngleDeg = UnitUtils.ConvertFromInternalUnits(angle!.AsDouble(), UnitTypeId.Degrees);
        var measurementLine = line!.AsString()?.Trim();
        var sourceReference = source!.AsString()?.Trim();
        if (!double.IsFinite(widthM) || widthM <= 0 || !double.IsFinite(openingAngleDeg) ||
            openingAngleDeg <= 0 || openingAngleDeg > 180 || string.IsNullOrEmpty(measurementLine) || string.IsNullOrEmpty(sourceReference))
            return new { status = "invalid-value" };
        return new
        {
            status = "unreviewed",
            source = "Revit instance shared parameters for effective clear passage",
            ownerRevitUniqueId = door.UniqueId,
            widthM, openingAngleDeg, measurementLine, sourceReference,
            parameterGuids = new { width = width.GUID, angle = angle.GUID, line = line.GUID, source = source.GUID }
        };

        Parameter? ReadOne(string name, ForgeTypeId spec, StorageType storage)
            => SharedInstanceEvidenceParameter.Read(door, name, spec, storage);
    }
}
