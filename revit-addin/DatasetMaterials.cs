using System.Security.Cryptography;
using System.Text.Json;
using Autodesk.Revit.DB;

namespace BimDown.RevitAddin;

/// <summary>Private, document-local material observations. No inference from material names.</summary>
internal sealed class DatasetMaterials(Document doc)
{
    readonly SortedDictionary<string, object> materials = new(StringComparer.Ordinal);
    readonly SortedDictionary<string, object> assemblies = new(StringComparer.Ordinal);

    // Keep individual API failures separate from measured zero.
    static double? Measure(Func<double> read, ForgeTypeId unit)
    {
        try
        {
            var value = UnitUtils.ConvertFromInternalUnits(read(), unit);
            return double.IsFinite(value) && value >= 0 ? value : null;
        }
        catch (Exception) { return null; }
    }

    static object Thermal(Material material)
    {
        try
        {
            var id = material.ThermalAssetId;
            if (id == ElementId.InvalidElementId) return new { status = "unassigned" };
            if (material.Document.GetElement(id) is not PropertySetElement asset)
                return new { status = "unresolved" };
            using var thermal = asset.GetThermalAsset();
            return new
            {
                status = "observed", asset = asset.UniqueId,
                medium = thermal.ThermalMaterialType.ToString(), behavior = thermal.Behavior.ToString(),
                conductivityWmK = Measure(() => thermal.ThermalConductivity, UnitTypeId.WattsPerMeterKelvin),
                densityKgM3 = Measure(() => thermal.Density, UnitTypeId.KilogramsPerCubicMeter),
                specificHeatJKgK = Measure(() => thermal.SpecificHeat, UnitTypeId.JoulesPerKilogramDegreeCelsius)
            };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    string? Register(ElementId id)
    {
        if (id == ElementId.InvalidElementId || doc.GetElement(id) is not Material material) return null;
        var uid = material.UniqueId;
        if (!materials.ContainsKey(uid))
            materials[uid] = new { name = material.Name, materialClass = material.MaterialClass, thermal = Thermal(material) };
        return uid;
    }

    object Assembly(HostObjAttributes type)
    {
        try
        {
            using var structure = type.GetCompoundStructure();
            if (structure == null) return new { status = "unavailable" };
            var first = structure.GetFirstCoreLayerIndex();
            var last = structure.GetLastCoreLayerIndex();
            var layers = structure.GetLayers().Select((layer, index) => new
            {
                index, function = layer.Function.ToString(), core = index >= first && index <= last,
                variable = index == structure.VariableLayerIndex, deck = layer.Function == MaterialFunctionAssignment.StructuralDeck,
                widthFeet = layer.Width, widthM = UnitConverter.Length(layer.Width),
                material = Register(layer.MaterialId),
                byCategory = layer.MaterialId == ElementId.InvalidElementId
            }).ToArray();
            return new { status = "observed", vertical = structure.IsVerticallyCompound,
                widthM = UnitConverter.Length(structure.GetWidth()), layers };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    object Quantities(Element element, bool paint)
    {
        try
        {
            var rows = element.GetMaterialIds(paint).OrderBy(id => id.Value).Select(id => new
            {
                material = Register(id),
                areaM2 = Measure(() => element.GetMaterialArea(id, paint), UnitTypeId.SquareMeters),
                volumeM3 = paint ? null : Measure(() => element.GetMaterialVolume(id), UnitTypeId.CubicMeters)
            }).ToArray();
            return new { status = "observed", rows };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    internal object Observe(Element instance, Element? type)
    {
        string? assembly = null;
        if (type is HostObjAttributes host)
        {
            assembly = host.UniqueId;
            if (!assemblies.ContainsKey(assembly)) assemblies[assembly] = Assembly(host);
        }
        return new { assembly, body = Quantities(instance, false), paint = Quantities(instance, true) };
    }

    internal string Write(string directory, JsonSerializerOptions options)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new { materials, assemblies }, options);
        File.WriteAllBytes(Path.Combine(directory, "materials.json"), bytes);
        return Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
    }
}
