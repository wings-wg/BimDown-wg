using System.Security.Cryptography;
using System.Text.Json;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using BimDown.RevitAddin.Engineering;
using BimDown.RevitAddin.Tables;

namespace BimDown.RevitAddin;

/// <summary>
/// Optional private dataset snapshot. Native rows keep the Revit element UniqueId;
/// derived rows (stair placements, slab-loop openings and connector ports) keep the
/// synthetic key used by BIMDown's placement/ID maps and name their native source.
/// </summary>
internal static class DatasetContextExporter
{
    const int SchemaVersion = 7;
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    record Reading(string Owner, string Key, string Status, string? Name = null, double? Feet = null, double? Metres = null);
    record Quantity(string Owner, string Key, string Kind, string Unit, string Status, string? Name = null,
        double? Raw = null, object? Value = null);
    record Profile(string[] Instance, string[] Type, Dictionary<string, string>? TypedInstance = null,
        Dictionary<string, string>? TypedType = null, Dictionary<string, string>? TextInstance = null,
        Dictionary<string, string>? TextType = null, Dictionary<string, string>? TypedInstanceSince7 = null,
        Dictionary<string, string>? TypedTypeSince7 = null);
    static readonly Dictionary<string, Profile> Profiles = LoadProfiles();

    static Dictionary<string, Profile> LoadProfiles()
    {
        using var stream = typeof(DatasetContextExporter).Assembly.GetManifestResourceStream("revit-profile.json")!;
        return JsonSerializer.Deserialize<Dictionary<string, Profile>>(stream, Json)!;
    }

    internal static bool Supports(string table) => Profiles.ContainsKey(table);
    internal static IEnumerable<string> ParameterKeys => Profiles.Values.SelectMany(p =>
        p.Instance.Concat(p.Type)
            .Concat(p.TypedInstance?.Keys ?? Enumerable.Empty<string>())
            .Concat(p.TypedType?.Keys ?? Enumerable.Empty<string>())
            .Concat(p.TextInstance?.Keys ?? Enumerable.Empty<string>())
            .Concat(p.TextType?.Keys ?? Enumerable.Empty<string>())
            .Concat(p.TypedInstanceSince7?.Keys ?? Enumerable.Empty<string>())
            .Concat(p.TypedTypeSince7?.Keys ?? Enumerable.Empty<string>())).Distinct();

    // Revit stores these linear quantities in feet, even with discipline-specific display units.
    static bool IsLength(ForgeTypeId spec) =>
        spec.Equals(SpecTypeId.Length) || spec.Equals(SpecTypeId.DuctSize) ||
        spec.Equals(SpecTypeId.PipeSize) || spec.Equals(SpecTypeId.CableTraySize) ||
        spec.Equals(SpecTypeId.ConduitSize);

    static string Unit(string kind) => kind switch
    {
        "area" => "m2",
        "volume" => "m3",
        "angle" => "rad",
        "number" => "1",
        "integer" => "count",
        "boolean" => "bool",
        "text" => "text",
        "flow" => "m3/s",
        "velocity" => "m/s",
        "pressure" => "Pa",
        "friction" => "Pa/m",
        "roughness" => "m",
        "power" => "W",
        "powerDensity" => "W/m2",
        "thermalResistance" => "m2K/W",
        "heatTransferCoefficient" => "W/m2K",
        "thermalMass" => "J/m2K",
        "coolingLoadDensity" => "W/m2",
        "heatingLoadDensity" => "W/m2",
        "airflowDensity" => "m3/s/m2",
        _ => "unsupported",
    };

    // Only plain and multiline text are collected. URLs and other reference-like text are excluded.
    static bool IsText(ForgeTypeId spec) =>
        spec.Equals(SpecTypeId.String.Text) || spec.Equals(SpecTypeId.String.MultilineText);

    // Exact factors from the international foot definition (1 ft = 0.3048 m).
    const double SquareMetresPerSquareFoot = 0.09290304;
    const double CubicMetresPerCubicFoot = 0.028316846592;

    static Reading ReadLength(Element? element, string owner, string key, Parameter? shared = null)
    {
        try
        {
            if (element == null) return new(owner, key, "owner-unavailable");
            var p = shared ?? element.get_Parameter(Enum.Parse<BuiltInParameter>(key));
            if (p == null || p.Element.Id != element.Id) return new(owner, key, "absent");
            var name = p.Definition.Name;
            if (!p.HasValue) return new(owner, key, "unset", name);
            if (p.StorageType != StorageType.Double || !IsLength(p.Definition.GetDataType()))
                return new(owner, key, "unsupported", name);
            var feet = p.AsDouble();
            if (!double.IsFinite(feet)) return new(owner, key, "extraction-failed", name);
            return new(owner, key, "present", name, feet, UnitUtils.ConvertFromInternalUnits(feet, UnitTypeId.Meters));
        }
        catch (Exception) { return new(owner, key, "extraction-failed"); }
    }

    static Quantity ReadTyped(Element? element, string owner, string key, string kind, Parameter? shared = null)
    {
        Quantity Failed(string status, string? name = null) => new(owner, key, kind, Unit(kind), status, name);
        try
        {
            if (element == null) return Failed("owner-unavailable");
            var p = shared ?? element.get_Parameter(Enum.Parse<BuiltInParameter>(key));
            if (p == null || p.Element.Id != element.Id) return Failed("absent");
            var name = p.Definition.Name;
            if (!p.HasValue) return Failed("unset", name);
            var spec = p.Definition.GetDataType();
            switch (kind)
            {
                case "area" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.Area):
                {
                    var raw = p.AsDouble();
                    return double.IsFinite(raw)
                        ? new(owner, key, kind, Unit(kind), "present", name, raw, raw * SquareMetresPerSquareFoot)
                        : Failed("extraction-failed", name);
                }
                case "volume" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.Volume):
                {
                    var raw = p.AsDouble();
                    return double.IsFinite(raw)
                        ? new(owner, key, kind, Unit(kind), "present", name, raw, raw * CubicMetresPerCubicFoot)
                        : Failed("extraction-failed", name);
                }
                case "angle" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.Angle):
                {
                    var raw = p.AsDouble();
                    return double.IsFinite(raw)
                        ? new(owner, key, kind, Unit(kind), "present", name, raw, raw)
                        : Failed("extraction-failed", name);
                }
                case "number" when p.StorageType == StorageType.Double &&
                    (spec.Equals(SpecTypeId.Number) || spec.Equals(SpecTypeId.Factor)):
                {
                    var raw = p.AsDouble();
                    return double.IsFinite(raw)
                        ? new(owner, key, kind, Unit(kind), "present", name, raw, raw)
                        : Failed("extraction-failed", name);
                }
                case "integer" when p.StorageType == StorageType.Integer:
                {
                    var raw = p.AsInteger();
                    return new(owner, key, kind, Unit(kind), "present", name, raw, raw);
                }
                case "boolean" when p.StorageType == StorageType.Integer && spec.Equals(SpecTypeId.Boolean.YesNo):
                {
                    var raw = p.AsInteger();
                    if (raw is not (0 or 1)) return Failed("unsupported", name);
                    return new(owner, key, kind, Unit(kind), "present", name, raw, raw == 1);
                }
                case "flow" when p.StorageType == StorageType.Double &&
                    (spec.Equals(SpecTypeId.AirFlow) || spec.Equals(SpecTypeId.Flow)):
                    return Converted(p, owner, key, kind, name, UnitTypeId.CubicMetersPerSecond);
                case "velocity" when p.StorageType == StorageType.Double &&
                    (spec.Equals(SpecTypeId.HvacVelocity) || spec.Equals(SpecTypeId.PipingVelocity)):
                    return Converted(p, owner, key, kind, name, UnitTypeId.MetersPerSecond);
                case "pressure" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.HvacPressure):
                    return Converted(p, owner, key, kind, name, UnitTypeId.Pascals);
                case "friction" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.HvacFriction):
                    return Converted(p, owner, key, kind, name, UnitTypeId.PascalsPerMeter);
                case "roughness" when p.StorageType == StorageType.Double &&
                    (spec.Equals(SpecTypeId.HvacRoughness) || spec.Equals(SpecTypeId.PipingRoughness)):
                    return Converted(p, owner, key, kind, name, UnitTypeId.Meters);
                case "power" when p.StorageType == StorageType.Double &&
                    (spec.Equals(SpecTypeId.HeatGain) || spec.Equals(SpecTypeId.ElectricalPower)):
                    return Converted(p, owner, key, kind, name, UnitTypeId.Watts);
                case "powerDensity" when p.StorageType == StorageType.Double &&
                    (spec.Equals(SpecTypeId.ElectricalPowerDensity) || spec.Equals(SpecTypeId.HvacPowerDensity)):
                    return Converted(p, owner, key, kind, name, UnitTypeId.WattsPerSquareMeter);
                case "thermalResistance" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.ThermalResistance):
                    return Converted(p, owner, key, kind, name, UnitTypeId.SquareMeterKelvinsPerWatt);
                case "heatTransferCoefficient" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.HeatTransferCoefficient):
                    return Converted(p, owner, key, kind, name, UnitTypeId.WattsPerSquareMeterKelvin);
                case "thermalMass" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.HeatCapacityPerArea):
                    return Converted(p, owner, key, kind, name, UnitTypeId.JoulesPerSquareMeterKelvin);
                case "coolingLoadDensity" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.CoolingLoadDividedByArea):
                    return Converted(p, owner, key, kind, name, UnitTypeId.WattsPerSquareMeter);
                case "heatingLoadDensity" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.HeatingLoadDividedByArea):
                    return Converted(p, owner, key, kind, name, UnitTypeId.WattsPerSquareMeter);
                case "airflowDensity" when p.StorageType == StorageType.Double && spec.Equals(SpecTypeId.AirFlowDensity):
                    return Converted(p, owner, key, kind, name, UnitTypeId.LitersPerSecondSquareMeter, 0.001);
                case "text" when p.StorageType == StorageType.String && IsText(spec):
                    return new(owner, key, kind, Unit(kind), "present", name, null, p.AsString() ?? "");
                default:
                    return Failed("unsupported", name);
            }
        }
        catch (Exception) { return Failed("extraction-failed"); }
    }

    static Quantity Converted(Parameter p, string owner, string key, string kind, string name, ForgeTypeId unit, double scale = 1)
    {
        var raw = p.AsDouble();
        if (!double.IsFinite(raw)) return new(owner, key, kind, Unit(kind), "extraction-failed", name);
        var value = UnitUtils.ConvertFromInternalUnits(raw, unit) * scale;
        return double.IsFinite(value)
            ? new(owner, key, kind, Unit(kind), "present", name, raw, value)
            : new(owner, key, kind, Unit(kind), "extraction-failed", name);
    }

    // Shared numeric parameters are classified by their actual data type, never by name.
    static string? SharedKind(Parameter p)
    {
        try
        {
            if (!p.IsShared) return null;
            var spec = p.Definition.GetDataType();
            if (p.StorageType == StorageType.Double)
            {
                if (IsLength(spec)) return "length";
                if (spec.Equals(SpecTypeId.Area)) return "area";
                if (spec.Equals(SpecTypeId.Volume)) return "volume";
                if (spec.Equals(SpecTypeId.Angle)) return "angle";
                if (spec.Equals(SpecTypeId.Number) || spec.Equals(SpecTypeId.Factor)) return "number";
                if (spec.Equals(SpecTypeId.AirFlow) || spec.Equals(SpecTypeId.Flow)) return "flow";
                if (spec.Equals(SpecTypeId.HvacVelocity) || spec.Equals(SpecTypeId.PipingVelocity)) return "velocity";
                if (spec.Equals(SpecTypeId.HvacPressure)) return "pressure";
                if (spec.Equals(SpecTypeId.HvacFriction)) return "friction";
                if (spec.Equals(SpecTypeId.HvacRoughness) || spec.Equals(SpecTypeId.PipingRoughness)) return "roughness";
                if (spec.Equals(SpecTypeId.HeatGain) || spec.Equals(SpecTypeId.ElectricalPower)) return "power";
                if (spec.Equals(SpecTypeId.ElectricalPowerDensity) || spec.Equals(SpecTypeId.HvacPowerDensity)) return "powerDensity";
                if (spec.Equals(SpecTypeId.ThermalResistance)) return "thermalResistance";
                if (spec.Equals(SpecTypeId.HeatTransferCoefficient)) return "heatTransferCoefficient";
                if (spec.Equals(SpecTypeId.HeatCapacityPerArea)) return "thermalMass";
                if (spec.Equals(SpecTypeId.CoolingLoadDividedByArea)) return "coolingLoadDensity";
                if (spec.Equals(SpecTypeId.HeatingLoadDividedByArea)) return "heatingLoadDensity";
                if (spec.Equals(SpecTypeId.AirFlowDensity)) return "airflowDensity";
            }
            if (p.StorageType == StorageType.Integer) return spec.Equals(SpecTypeId.Boolean.YesNo) ? "boolean" : "integer";
            if (p.StorageType == StorageType.String && IsText(spec)) return "text";
        }
        catch (Exception) { }
        return null;
    }

    static IEnumerable<object> Readings(Element instance, Element? type, Profile profile)
    {
        foreach (var (owner, element, keys) in new[] {
            ("instance", instance, profile.Instance), ("type", type, profile.Type) })
            foreach (var key in keys) yield return ReadLength(element, owner, key);
        foreach (var (owner, element, keys) in new[] {
            ("instance", instance, profile.TypedInstance), ("type", type, profile.TypedType) })
        {
            if (keys == null) continue;
            foreach (var (key, kind) in keys.OrderBy(entry => entry.Key, StringComparer.Ordinal))
                yield return ReadTyped(element, owner, key, kind);
        }
        foreach (var (owner, element, keys) in new[] {
            ("instance", instance, profile.TypedInstanceSince7), ("type", type, profile.TypedTypeSince7) })
        {
            if (keys == null) continue;
            foreach (var (key, kind) in keys.OrderBy(entry => entry.Key, StringComparer.Ordinal))
                yield return ReadTyped(element, owner, key, kind);
        }
        foreach (var (owner, element, keys) in new[] {
            ("instance", instance, profile.TextInstance), ("type", type, profile.TextType) })
        {
            if (keys == null) continue;
            foreach (var key in keys.Keys.OrderBy(key => key, StringComparer.Ordinal))
                yield return ReadTyped(element, owner, key, "text");
        }
        foreach (var (owner, element) in new[] { ("instance", instance), ("type", type) })
        {
            if (element == null) continue;
            foreach (var p in element.Parameters.Cast<Parameter>().Where(p => p.IsShared)
                .OrderBy(p => p.GUID).ThenBy(p => p.Element.Id.Value))
            {
                var kind = SharedKind(p);
                if (kind == null) continue;
                var key = "shared:" + p.GUID.ToString("D");
                yield return kind == "length" ? ReadLength(element, owner, key, p) : ReadTyped(element, owner, key, kind, p);
            }
        }
    }

    static string? NativeHost(Element instance) => instance switch
    {
        FamilyInstance fi => fi.Host?.UniqueId,
        Opening opening => opening.Host?.UniqueId,
        StairsRun run => run.GetStairs()?.UniqueId,
        StairsLanding landing => landing.GetStairs()?.UniqueId,
        _ => null,
    };

    static double[] Vector(XYZ v) => [UnitConverter.Length(v.X), UnitConverter.Length(v.Y), UnitConverter.Length(v.Z)];
    static double[] Direction(XYZ v) => [v.X, v.Y, v.Z];

    static List<object> ReadLinks(Document doc)
    {
        var links = new List<object>();
        var instances = new FilteredElementCollector(doc).OfClass(typeof(RevitLinkInstance))
            .Cast<RevitLinkInstance>().OrderBy(instance => instance.Id.Value);
        foreach (var instance in instances)
        {
            var uid = instance.UniqueId;
            try
            {
                var type = doc.GetElement(instance.GetTypeId()) as RevitLinkType;
                var linkedDocument = instance.GetLinkDocument();
                var transform = instance.GetTotalTransform();
                var status = type?.GetLinkedFileStatus().ToString();
                links.Add(new
                {
                    revitUniqueId = uid,
                    typeUniqueId = type?.UniqueId,
                    documentTitle = linkedDocument?.Title,
                    linkedFileStatus = status,
                    isLoaded = linkedDocument != null,
                    transform = transform == null ? null : new
                    {
                        originM = Vector(transform.Origin),
                        basisX = Direction(transform.BasisX),
                        basisY = Direction(transform.BasisY),
                        basisZ = Direction(transform.BasisZ),
                    },
                });
            }
            catch (Exception)
            {
                links.Add(new { revitUniqueId = uid, linkedFileStatus = "extraction-failed", isLoaded = false });
            }
        }
        return links;
    }

    internal static void Write(Document doc, string root, string modelRevision, IEnumerable<ExportObject> objects,
        HashSet<string> enabled, int priorWarnings, IReadOnlyDictionary<string, ExportStats>? exportStats = null)
    {
        var entries = objects.ToList();
        var stats = exportStats ?? new Dictionary<string, ExportStats>();
        var dir = Directory.CreateDirectory(Path.Combine(root, "dataset_context")).FullName;
        var file = Path.Combine(dir, "objects.jsonl");
        int count = 0, failed = 0, native = 0, derived = 0;
        var statuses = new Dictionary<string, int>();
        var byDerivation = new SortedDictionary<string, int>(StringComparer.Ordinal);
        using (var writer = new StreamWriter(file))
        {
            foreach (var entry in entries)
            {
                string line;
                var derivation = entry.Row.GetValueOrDefault("_derived_kind");
                var parent = entry.Row.GetValueOrDefault("_derived_from");
                if (derivation != null && parent != null)
                {
                    derived++;
                    byDerivation[derivation] = byDerivation.GetValueOrDefault(derivation) + 1;
                    line = JsonSerializer.Serialize(new
                    {
                        entry.Object, entry.RevitUniqueId, status = "observed", origin = "derived", derivation, derivedFrom = parent,
                    }, Json);
                }
                else
                {
                    try
                    {
                        var instance = doc.GetElement(entry.RevitUniqueId)
                            ?? throw new InvalidDataException();
                        var type = doc.GetElement(instance.GetTypeId());
                        var parameters = Readings(instance, type, Profiles[entry.Object.Table]).ToArray();
                        line = JsonSerializer.Serialize(new {
                            entry.Object, entry.RevitUniqueId, status = "observed", origin = "element", parameters,
                            relations = new {
                                instanceOf = type?.UniqueId,
                                hostedBy = NativeHost(instance),
                                belongsToLevel = doc.GetElement(instance.LevelId)?.UniqueId
                            }
                        }, Json);
                        native++;
                        foreach (var raw in parameters)
                        {
                            var status = raw switch { Reading r => r.Status, Quantity q => q.Status, _ => "extraction-failed" };
                            statuses[status] = statuses.GetValueOrDefault(status) + 1;
                        }
                    }
                    catch (Exception)
                    {
                        failed++;
                        line = JsonSerializer.Serialize(new { entry.Object, entry.RevitUniqueId, status = "extraction-failed", origin = "element" }, Json);
                    }
                }
                writer.WriteLine(line);
                count++;
            }
        }
        var tables = entries.Select(entry => entry.Object.Table).Concat(stats.Keys.Where(Supports))
            .Distinct().Order(StringComparer.Ordinal).ToArray();
        var coverageTables = stats.Where(pair => Supports(pair.Key)).OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .ToDictionary(pair => pair.Key, pair => new {
                examined = pair.Value.Examined, emitted = pair.Value.Emitted,
                filtered = pair.Value.Filtered, failed = pair.Value.Failed,
            });
        var links = ReadLinks(doc);
        using var stream = File.OpenRead(file);
        var manifest = new {
            version = SchemaVersion, modelRevision, source = "revit-host", trainingPermission = "pending",
            tables,
            objectsSha256 = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(),
            count, failed, statuses, priorWarnings,
            coverage = new {
                basis = "host-document table exporters; native counts exclude derived rows; emitted is raw exporter output before derived expansion or unattached connector removal",
                nativeRows = native, derivedRows = derived, failedRows = failed,
                byDerivation = byDerivation.ToDictionary(pair => pair.Key, pair => pair.Value),
                tables = coverageTables,
                unprofiledTables = stats.Keys.Where(table => !Supports(table)).Order(StringComparer.Ordinal).ToArray(),
            },
            linkedInstances = links,
        };
        File.WriteAllText(Path.Combine(dir, "manifest.json"), JsonSerializer.Serialize(manifest, Json));
    }
}
