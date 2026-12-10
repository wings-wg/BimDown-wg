using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Engineering;

internal static class WindowSillClearanceEvidence
{
    internal static object Read(FamilyInstance window)
    {
        const string heightName = "BIMDown_WindowSillClearHeight";
        const string basisName = "BIMDown_WindowSillBasis";
        const string locationName = "BIMDown_WindowSillLocation";
        const string sourceName = "BIMDown_WindowSillSource";
        var height = SharedInstanceEvidenceParameter.Read(window, heightName, SpecTypeId.Length, StorageType.Double);
        var basis = ReadText(basisName);
        var location = ReadText(locationName);
        var source = ReadText(sourceName);
        var missing = new[] { (heightName, height), (basisName, basis), (locationName, location), (sourceName, source) }
            .Where(field => field.Item2 is null).Select(field => field.Item1).ToArray();
        if (missing.Length > 0) return new { status = "missing-or-unusable-parameters", parameters = missing };
        var heightM = UnitConverter.Length(height!.AsDouble());
        var measurementBasis = basis!.AsString()?.Trim();
        var measurementLocation = location!.AsString()?.Trim();
        var sourceReference = source!.AsString()?.Trim();
        if (!double.IsFinite(heightM) || heightM < 0 || measurementBasis is not ("finished-floor" or "walkable-surface") ||
            string.IsNullOrEmpty(measurementLocation) || string.IsNullOrEmpty(sourceReference))
            return new { status = "invalid-value" };
        return new
        {
            status = "unreviewed", ownerRevitUniqueId = window.UniqueId, heightM,
            measurementBasis, measurementLocation, sourceReference,
            parameterGuids = new { height = height.GUID, basis = basis.GUID, location = location.GUID, source = source.GUID }
        };

        Parameter? ReadText(string name) => SharedInstanceEvidenceParameter.Read(window, name, SpecTypeId.String.Text, StorageType.String);
    }
}
