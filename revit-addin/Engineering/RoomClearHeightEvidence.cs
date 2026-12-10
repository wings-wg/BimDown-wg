using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;

namespace BimDown.RevitAddin.Engineering;

internal static class RoomClearHeightEvidence
{
    internal static object Read(Room room)
    {
        const string minimumName = "BIMDown_RoomMinimumFinishedClearHeight";
        const string usableName = "BIMDown_RoomUsableArea";
        const string lowName = "BIMDown_RoomLowClearanceArea";
        const string thresholdName = "BIMDown_RoomLowClearanceThreshold";
        const string boundaryName = "BIMDown_RoomClearHeightBoundary";
        const string sourceName = "BIMDown_RoomClearHeightSource";
        var minimum = ReadNumber(minimumName, SpecTypeId.Length);
        var usable = ReadNumber(usableName, SpecTypeId.Area);
        var low = ReadNumber(lowName, SpecTypeId.Area);
        var threshold = ReadNumber(thresholdName, SpecTypeId.Length);
        var boundary = ReadText(boundaryName);
        var source = ReadText(sourceName);
        var missing = new[] { (minimumName, minimum), (usableName, usable), (lowName, low),
            (thresholdName, threshold), (boundaryName, boundary), (sourceName, source) }
            .Where(field => field.Item2 is null).Select(field => field.Item1).ToArray();
        if (missing.Length > 0) return new { status = "missing-or-unusable-parameters", parameters = missing };

        // Normalize floating-point residue from conversion out of Revit internal units.
        var minimumHeightM = Math.Round(UnitConverter.Length(minimum!.AsDouble()), 9);
        var usableAreaM2 = Math.Round(UnitConverter.Area(usable!.AsDouble()), 9);
        var lowAreaM2 = Math.Round(UnitConverter.Area(low!.AsDouble()), 9);
        var belowHeightMetres = Math.Round(UnitConverter.Length(threshold!.AsDouble()), 9);
        var boundaryRef = boundary!.AsString()?.Trim();
        var sourceReference = source!.AsString()?.Trim();
        if (!double.IsFinite(minimumHeightM) || minimumHeightM <= 0 || !double.IsFinite(belowHeightMetres) ||
            belowHeightMetres <= 0 || !double.IsFinite(usableAreaM2) || usableAreaM2 <= 0 ||
            !double.IsFinite(lowAreaM2) || lowAreaM2 < 0 || lowAreaM2 > usableAreaM2 ||
            string.IsNullOrEmpty(boundaryRef) || string.IsNullOrEmpty(sourceReference))
            return new { status = "invalid-value" };

        return new
        {
            status = "unreviewed", ownerRevitUniqueId = room.UniqueId,
            minimumHeightM, usableAreaM2, lowAreaM2, belowHeightMetres, boundaryRef, sourceReference,
            parameterGuids = new { minimum = minimum.GUID, usable = usable.GUID, low = low.GUID,
                threshold = threshold.GUID, boundary = boundary.GUID, source = source.GUID }
        };

        Parameter? ReadNumber(string name, ForgeTypeId spec) =>
            SharedInstanceEvidenceParameter.Read(room, name, spec, StorageType.Double);
        Parameter? ReadText(string name) =>
            SharedInstanceEvidenceParameter.Read(room, name, SpecTypeId.String.Text, StorageType.String);
    }
}
