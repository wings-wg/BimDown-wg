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
    const int SchemaVersion = 23;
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
        "current" => "A",
        "frequency" => "Hz",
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
                case "current" when spec.Equals(SpecTypeId.Current):
                    return Converted(p, owner, key, kind, name, UnitTypeId.Amperes);
                case "frequency" when spec.Equals(SpecTypeId.ElectricalFrequency):
                    return Converted(p, owner, key, kind, name, UnitTypeId.Hertz);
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
    sealed class SharedSurvey
    {
        public int Recorded { get; set; }
        public int UnsupportedSpec { get; set; }
        public int UnsupportedStorage { get; set; }
        public int ClassificationFailed { get; set; }
        public int Examined => Recorded + UnsupportedSpec + UnsupportedStorage + ClassificationFailed;

        public void Add(SharedSurvey row)
        {
            Recorded += row.Recorded;
            UnsupportedSpec += row.UnsupportedSpec;
            UnsupportedStorage += row.UnsupportedStorage;
            ClassificationFailed += row.ClassificationFailed;
        }
    }

    static string? SharedKind(Parameter p, SharedSurvey survey)
    {
        try
        {
            var spec = p.Definition.GetDataType();
            if (p.StorageType == StorageType.Double)
            {
                if (spec.Equals(SpecTypeId.Current)) return "current";
                if (spec.Equals(SpecTypeId.ElectricalFrequency)) return "frequency";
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
            if (p.StorageType == StorageType.ElementId) return "reference";
            if (p.StorageType == StorageType.Integer) return spec.Equals(SpecTypeId.Boolean.YesNo) ? "boolean" : "integer";
            if (p.StorageType == StorageType.String && IsText(spec)) return "text";
            if (p.StorageType is StorageType.Double or StorageType.Integer or StorageType.String)
                survey.UnsupportedSpec++;
            else survey.UnsupportedStorage++;
        }
        catch (Exception) { survey.ClassificationFailed++; }
        return null;
    }

    record ReferenceReading(string Owner, string Key, string Status, string Reason,
        string? ElementId = null, string? Target = null, string? TargetKind = null, string Kind = "reference");

    static ReferenceReading ReadReference(Document doc, Parameter p, string owner, string key)
    {
        try
        {
            if (!p.HasValue) return new(owner, key, "unset", "no-value");
            var id = p.AsElementId();
            var raw = id.Value.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (id == ElementId.InvalidElementId) return new(owner, key, "unset", "invalid-id", raw);
            if (id.Value <= 0) return new(owner, key, "unsupported", "special-id", raw);
            var target = doc.GetElement(id);
            if (target == null) return new(owner, key, "extraction-failed", "unresolved", raw);
            var category = target switch
            {
                Material => "material", FamilySymbol => "family-type", ElementType => "element-type",
                Level => "level", _ => "element"
            };
            return new(owner, key, "present", "resolved", raw, target.UniqueId, category);
        }
        catch (Exception) { return new(owner, key, "extraction-failed", "read-error"); }
    }

    static object DescribeShared(Document doc, Parameter p, string? kind)
    {
        try
        {
            var definition = p.Definition;
            var binding = doc.ParameterBindings.get_Item(definition) as ElementBinding;
            return new
            {
                kind, name = definition.Name, storage = p.StorageType.ToString(),
                spec = definition.GetDataType().TypeId, group = definition.GetGroupTypeId().TypeId,
                binding = binding switch { InstanceBinding => "instance", TypeBinding => "type", _ => "unknown" },
                categories = binding?.Categories.Cast<Category>().Select(c => c.Id.Value).Order().ToArray()
            };
        }
        catch (Exception) { return new { kind, binding = "extraction-failed" }; }
    }

    /// <summary>
    /// Revit can surface an instance-bound shared parameter on ElementType.Parameters.
    /// It is not a type parameter in that position; reject the mismatched reading so
    /// owner and document parameter binding stay consistent in the exported evidence.
    /// </summary>
    static bool SharedOwnerMatchesBinding(Document doc, Parameter p, string owner)
    {
        try
        {
            return doc.ParameterBindings.get_Item(p.Definition) switch
            {
                InstanceBinding => owner == "instance",
                TypeBinding => owner == "type",
                _ => true,
            };
        }
        catch (Exception) { return true; }
    }

    static IEnumerable<object> Readings(Element instance, Element? type, Profile profile, SharedSurvey survey,
        Dictionary<string, object> definitions)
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
                if (!SharedOwnerMatchesBinding(element.Document, p, owner)) continue;
                var kind = SharedKind(p, survey);
                var key = "shared:" + p.GUID.ToString("D");
                if (!definitions.ContainsKey(key)) definitions[key] = DescribeShared(element.Document, p, kind);
                if (kind == null) continue;
                survey.Recorded++;
                if (kind == "reference")
                {
                    yield return ReadReference(element.Document, p, owner, key);
                    continue;
                }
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

    static List<object> ReadLinks(
        Document doc,
        DatasetLinkExport? documents,
        int depth,
        DatasetLinkedSpaces? sites,
        string hostRevision,
        bool verticalSegments,
        bool solidOverlaps,
        string[] placementPath)
    {
        var links = new List<object>();
        var instances = new FilteredElementCollector(doc).OfClass(typeof(RevitLinkInstance))
            .Cast<RevitLinkInstance>().OrderBy(instance => instance.Id.Value);
        foreach (var instance in instances)
        {
            var uid = instance.UniqueId;
            string? typeUniqueId = null, documentTitle = null;
            string linkedFileStatus = "extraction-failed";
            Document? linkedDocument = null;
            bool? isLoaded = null;
            object? transform = null;
            string transformStatus;
            Transform? placement = null;
            try
            {
                if (doc.GetElement(instance.GetTypeId()) is RevitLinkType type)
                {
                    typeUniqueId = type.UniqueId;
                    linkedFileStatus = type.GetLinkedFileStatus().ToString();
                }
            }
            catch (Exception) { linkedFileStatus = "extraction-failed"; }
            try
            {
                linkedDocument = instance.GetLinkDocument();
                isLoaded = linkedDocument != null;
                documentTitle = linkedDocument?.Title;
            }
            catch (Exception) { documentTitle = null; }
            try
            {
                var t = placement = instance.GetTotalTransform();
                transform = t == null ? null : new
                {
                    originM = Vector(t.Origin), basisX = Direction(t.BasisX),
                    basisY = Direction(t.BasisY), basisZ = Direction(t.BasisZ)
                };
                transformStatus = t == null ? "unavailable" : "observed";
            }
            catch (Exception) { transformStatus = "extraction-failed"; }
            var descriptor = new Dictionary<string, object?>
            {
                ["revitUniqueId"] = uid, ["typeUniqueId"] = typeUniqueId, ["documentTitle"] = documentTitle,
                ["linkedFileStatus"] = linkedFileStatus, ["isLoaded"] = isLoaded,
                ["transformStatus"] = transformStatus, ["transform"] = transform
            };
            var linkPath = (string[])[.. placementPath, uid];
            if (documents != null)
                descriptor["content"] = linkedDocument == null
                    ? new { state = isLoaded == false ? "unloaded" : "unknown" }
                    : documents.Export(linkedDocument, depth + 1, linkPath);
            if (sites != null && linkedDocument != null)
            {
                DatasetVerticalSegments.Options? verticalOptions = null;
                if (verticalSegments && documents != null)
                {
                    verticalOptions = documents.TryGetMetadata(linkedDocument, out var linkedDocId, out var linkedRevision)
                        ? new DatasetVerticalSegments.Options(
                            Enabled: true,
                            HostRevision: hostRevision,
                            LinkedDocumentId: linkedDocId,
                            LinkedRevision: linkedRevision,
                            PlacementPath: linkPath)
                        : new DatasetVerticalSegments.Options(
                            Enabled: false,
                            HostRevision: hostRevision,
                            LinkedDocumentId: "",
                            LinkedRevision: "",
                            PlacementPath: linkPath);
                }
                DatasetSolidOverlaps.Options? solidOptions = null;
                if (solidOverlaps && documents != null)
                {
                    solidOptions = documents.TryGetMetadata(linkedDocument, out var solidDocId, out var solidRevision)
                        ? new DatasetSolidOverlaps.Options(
                            Enabled: true,
                            HostRevision: hostRevision,
                            LinkedDocumentId: solidDocId,
                            LinkedRevision: solidRevision,
                            PlacementPath: linkPath)
                        : new DatasetSolidOverlaps.Options(
                            Enabled: false,
                            HostRevision: hostRevision,
                            LinkedDocumentId: "",
                            LinkedRevision: "",
                            PlacementPath: linkPath);
                }
                descriptor["spatialCheck"] = sites.Check(instance, linkedDocument, placement, verticalOptions, solidOptions);
            }
            links.Add(descriptor);
        }
        return links;
    }

    static object ReadPhase(Document doc, Func<ElementId> read)
    {
        try
        {
            var id = read();
            if (id == null || id == ElementId.InvalidElementId) return new { status = "none" };
            if (doc.GetElement(id) is not Phase phase) return new { status = "extraction-failed" };
            return new { status = "observed", revitUniqueId = phase.UniqueId, name = phase.Name };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    static object ReadLifecycle(Document doc, Element instance)
    {
        object designOption;
        try
        {
            var option = instance.DesignOption;
            designOption = option == null ? new { status = "none" }
                : new { status = "observed", revitUniqueId = option.UniqueId, name = option.Name };
        }
        catch (Exception) { designOption = new { status = "extraction-failed" }; }
        object workset;
        try
        {
            if (!doc.IsWorkshared) workset = new { status = "not-workshared" };
            else
            {
                var id = instance.WorksetId;
                if (id == null || id.IntegerValue < 0) workset = new { status = "none" };
                else
                {
                    var item = doc.GetWorksetTable().GetWorkset(id);
                    workset = item == null ? new { status = "extraction-failed" }
                        : new { status = "observed", id = id.IntegerValue, name = item.Name, kind = item.Kind.ToString(),
                            isOpen = item.IsOpen, isEditable = item.IsEditable };
                }
            }
        }
        catch (Exception) { workset = new { status = "extraction-failed" }; }
        return new
        {
            phaseCreated = ReadPhase(doc, () => instance.CreatedPhaseId),
            phaseDemolished = ReadPhase(doc, () => instance.DemolishedPhaseId),
            designOption, workset
        };
    }

    static object ReadMembership(Document doc, Element instance, Dictionary<string, string[]> members)
    {
        int Register(Element owner, Func<ICollection<ElementId>> read)
        {
            if (!members.TryGetValue(owner.UniqueId, out var ids))
            {
                ids = read().Select(id => doc.GetElement(id)?.UniqueId ?? throw new InvalidDataException())
                    .Order(StringComparer.Ordinal).ToArray();
                members.Add(owner.UniqueId, ids);
            }
            return ids.Length;
        }
        object group;
        try
        {
            var id = instance.GroupId;
            if (id == null || id == ElementId.InvalidElementId) group = new { status = "none" };
            else if (doc.GetElement(id) is Group item)
                group = new { status = "observed", revitUniqueId = item.UniqueId, name = item.Name, memberCount = Register(item, item.GetMemberIds) };
            else group = new { status = "extraction-failed" };
        }
        catch (Exception) { group = new { status = "extraction-failed" }; }
        object assembly;
        try
        {
            var id = instance.AssemblyInstanceId;
            if (id == null || id == ElementId.InvalidElementId) assembly = new { status = "none" };
            else if (doc.GetElement(id) is AssemblyInstance item)
                assembly = new { status = "observed", revitUniqueId = item.UniqueId, name = item.Name, memberCount = Register(item, item.GetMemberIds) };
            else assembly = new { status = "extraction-failed" };
        }
        catch (Exception) { assembly = new { status = "extraction-failed" }; }
        return new { group, assembly };
    }

    static object ReadTypeIdentity(Element? type)
    {
        if (type is not ElementType elementType) return new { status = "unavailable" };
        try
        {
            object family;
            if (type is FamilySymbol symbol && symbol.Family != null)
                family = new { status = "observed", revitUniqueId = symbol.Family.UniqueId, name = symbol.Family.Name };
            else
            {
                var familyName = elementType.FamilyName;
                family = string.IsNullOrWhiteSpace(familyName)
                    ? new { status = "none" }
                    : new { status = "name-only", name = familyName };
            }
            return new { status = "observed", revitUniqueId = elementType.UniqueId, name = elementType.Name, family };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    // Paired points are tested together. Their list order is not evidence of a particular side.
    static object CheckSpatialPoints(FamilyInstance family, Element target, bool side)
    {
        try
        {
            string source;
            IList<XYZ> points;
            if (family.HasSpatialElementFromToCalculationPoints)
            {
                source = "paired";
                points = family.GetSpatialElementFromToCalculationPoints();
                if (points.Count != 2) return new { status = "extraction-failed" };
            }
            else if (!side && family.HasSpatialElementCalculationPoint)
            {
                source = "calculation";
                points = [family.GetSpatialElementCalculationPoint()];
            }
            else if ((side || family.Category?.Id.Value == (long)BuiltInCategory.OST_Doors ||
                      family.Category?.Id.Value == (long)BuiltInCategory.OST_Windows) &&
                     family.Host is Wall wall && wall.CrossSection == WallCrossSection.Vertical &&
                     wall.Location is LocationCurve { Curve: Line } && wall.Width > 0 &&
                     family.Location is LocationPoint anchor && family.get_BoundingBox(null) is { } box)
            {
                // Diagnostic only: insertion XY may not coincide with the wall centreline.
                var centre = new XYZ(anchor.Point.X, anchor.Point.Y, (box.Min.Z + box.Max.Z) / 2);
                var offset = wall.Orientation.Normalize() * (wall.Width / 2 + 0.1 / 0.3048);
                source = "wallOffset";
                points = [centre + offset, centre - offset];
            }
            else if (!side && family.Category?.Id.Value != (long)BuiltInCategory.OST_Doors &&
                     family.Category?.Id.Value != (long)BuiltInCategory.OST_Windows &&
                     family.Location is LocationPoint location)
            {
                source = "insertion";
                points = [location.Point];
            }
            else return new { status = "unavailable" };

            var samples = points.Select(point => new
            {
                xyzFeet = new[] { point.X, point.Y, point.Z },
                inside = target switch
                {
                    Room room => room.IsPointInRoom(point),
                    Autodesk.Revit.DB.Mechanical.Space space => space.IsPointInSpace(point),
                    _ => throw new InvalidOperationException("Unexpected spatial target")
                }
            }).ToArray();
            return new { status = "observed", source, samples };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    static object ReadContainment(Document doc, Element instance, Phase[] phases, Dictionary<string, object> spatialTargets)
    {
        if (instance is not FamilyInstance family) return new { status = "not-applicable" };
        object ReadContainmentRef(Func<Element?> read, bool side = false)
        {
            try
            {
                var element = read();
                if (element == null) return new { status = "none" };
                var uid = element.UniqueId;
                var name = element.Name;
                if (!spatialTargets.ContainsKey(uid))
                {
                    // Resolve the target independently in this document, even outside selected tables.
                    var target = doc.GetElement(uid);
                    var kind = target switch
                    {
                        Room => "room",
                        Autodesk.Revit.DB.Mechanical.Space => "mep-space",
                        _ => throw new InvalidOperationException("Unexpected spatial target")
                    };
                    spatialTargets.Add(uid, new { kind, name = target.Name });
                }
                return new { status = "observed", revitUniqueId = uid, name, pointCheck = CheckSpatialPoints(family, element, side) };
            }
            catch (Exception) { return new { status = "extraction-failed" }; }
        }

        Phase? phase = null;
        try { phase = doc.GetElement(family.CreatedPhaseId) as Phase; }
        catch (Exception) { }
        (object room, object fromRoom, object toRoom, object space) ReadAt(Phase p) => (
            ReadContainmentRef(() => family.get_Room(p)), ReadContainmentRef(() => family.get_FromRoom(p), true),
            ReadContainmentRef(() => family.get_ToRoom(p), true), ReadContainmentRef(() => family.get_Space(p)));

        object failed = new { status = "extraction-failed" };
        var initial = phase == null ? (room: failed, fromRoom: failed, toRoom: failed, space: failed) : ReadAt(phase);
        object Sample(Phase p)
        {
            var phaseId = p.UniqueId;
            ElementOnPhaseStatus state;
            try { state = family.GetPhaseStatus(p.Id); }
            catch (Exception) { return new { phaseId, status = "extraction-failed" }; }
            if (state is not (ElementOnPhaseStatus.New or ElementOnPhaseStatus.Existing or ElementOnPhaseStatus.Temporary))
                return new { phaseId, status = "not-applicable" };
            var refs = p.Id == phase?.Id ? initial : ReadAt(p);
            return new { phaseId, status = state.ToString(), refs.room, refs.fromRoom, refs.toRoom, refs.space };
        }
        return new
        {
            status = "evaluated",
            phase = phase == null ? (object)new { status = "unavailable" }
                : new { status = "observed", revitUniqueId = phase.UniqueId },
            initial.room, initial.fromRoom, initial.toRoom, initial.space,
            phases = phases.Select(Sample).ToArray()
        };
    }

    internal static void Write(Document doc, string root, string modelRevision, IEnumerable<ExportObject> objects,
        HashSet<string> enabled, int priorWarnings, IReadOnlyDictionary<string, ExportStats> stats,
        IReadOnlyDictionary<string, int?> results, DatasetLinkExport? documents, int depth,
        bool verticalSegments = false, bool solidOverlaps = false, string[]? placementPath = null)
    {
        var entries = objects.ToList();
        var members = new Dictionary<string, string[]>();
        var spatialTargets = new Dictionary<string, object>();
        var phases = doc.Phases.Cast<Phase>().ToArray();
        var phaseOrder = phases.Select(phase => phase.UniqueId).ToArray();
        var materials = new DatasetMaterials(doc);
        var sharedParameters = new SharedSurvey();
        var sharedDefinitions = new Dictionary<string, object>();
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
                        var survey = new SharedSurvey();
                        var parameters = Readings(instance, type, Profiles[entry.Object.Table], survey, sharedDefinitions).ToArray();
                        line = JsonSerializer.Serialize(new {
                            entry.Object, entry.RevitUniqueId, status = "observed", origin = "element", parameters, materialUse = materials.Observe(instance, type),
                            lifecycle = ReadLifecycle(doc, instance),
                            membership = ReadMembership(doc, instance, members),
                            typeIdentity = ReadTypeIdentity(type),
                            containment = ReadContainment(doc, instance, phases, spatialTargets),
                            mep = DatasetConnections.Read(instance, entry.Object.Table),
                            relations = new {
                                instanceOf = type?.UniqueId,
                                hostedBy = NativeHost(instance),
                                belongsToLevel = doc.GetElement(instance.LevelId)?.UniqueId
                            }
                        }, Json);
                        sharedParameters.Add(survey);
                        native++;
                        foreach (var raw in parameters)
                        {
                            var status = raw switch { Reading r => r.Status, Quantity q => q.Status, ReferenceReading reference => reference.Status, _ => "extraction-failed" };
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
        var contextRows = entries.GroupBy(e => e.Object.Table).ToDictionary(g => g.Key, g => g.Count());
        var execution = enabled.Union(results.Keys).Union(contextRows.Keys).Order(StringComparer.Ordinal)
            .ToDictionary(table => table, table => new
            {
                requested = enabled.Contains(table), profiled = Supports(table),
                state = !results.TryGetValue(table, out var emitted) ? "not-run" :
                    emitted == null ? "failed" : emitted == 0 ? "empty" : "completed",
                rawRows = emitted, contextRows = contextRows.GetValueOrDefault(table)
            });
        var useVertical = verticalSegments && documents != null;
        var useSolid = solidOverlaps && documents != null;
        var sites = documents != null && enabled.Contains("space") ? new DatasetLinkedSpaces(doc) : null;
        var links = ReadLinks(doc, documents, depth, sites, modelRevision, useVertical, useSolid, placementPath ?? []);
        using var stream = File.OpenRead(file);
        var manifest = new {
            materialsSha256 = materials.Write(dir, Json),
            version = useSolid ? 25 : useVertical ? 24 : SchemaVersion, spatialSites = sites?.Sites, phaseOrder, members, spatialTargets, linksEnabled = documents != null, sharedDefinitions, modelRevision, source = "revit-host", trainingPermission = "pending",
            tables,
            objectsSha256 = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(),
            count, failed, statuses, priorWarnings,
            coverage = new {
                basis = "host-document table exporters; native counts exclude derived rows; emitted is raw exporter output before derived expansion or unattached connector removal",
                nativeRows = native, derivedRows = derived, failedRows = failed,
                byDerivation = byDerivation.ToDictionary(pair => pair.Key, pair => pair.Value),
                tables = coverageTables, execution, sharedParameters,
                requestedTables = enabled.Order(StringComparer.Ordinal).ToArray(),
                unprofiledTables = stats.Keys.Where(table => !Supports(table)).Order(StringComparer.Ordinal).ToArray(),
            },
            linkedInstances = links,
        };
        File.WriteAllText(Path.Combine(dir, "manifest.json"), JsonSerializer.Serialize(manifest, Json));
    }
}
