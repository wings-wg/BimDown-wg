using System.Security.Cryptography;
using System.Text.Json;
using Autodesk.Revit.DB;
using BimDown.RevitAddin.Engineering;

namespace BimDown.RevitAddin;

internal static class DatasetContextExporter
{
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    record Reading(string Owner, string Key, string Status, string? Name = null, double? Feet = null, double? Metres = null);

    record Profile(string[] Instance, string[] Type);
    static readonly Dictionary<string, Profile> Profiles = LoadProfiles();

    static Dictionary<string, Profile> LoadProfiles()
    {
        using var stream = typeof(DatasetContextExporter).Assembly.GetManifestResourceStream("revit-profile.json")!;
        return JsonSerializer.Deserialize<Dictionary<string, Profile>>(stream, Json)!;
    }

    internal static bool Supports(string table) => Profiles.ContainsKey(table);
    internal static IEnumerable<string> ParameterKeys => Profiles.Values.SelectMany(p => p.Instance.Concat(p.Type));

    // Revit stores these linear quantities in feet, even with discipline-specific display units.
    static bool IsLength(ForgeTypeId spec) =>
        spec.Equals(SpecTypeId.Length) || spec.Equals(SpecTypeId.DuctSize) ||
        spec.Equals(SpecTypeId.PipeSize) || spec.Equals(SpecTypeId.CableTraySize) ||
        spec.Equals(SpecTypeId.ConduitSize);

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
            return new(owner, key, "present", name, feet, UnitUtils.ConvertFromInternalUnits(feet, UnitTypeId.Meters));
        }
        catch (Exception) { return new(owner, key, "extraction-failed"); }
    }

    static IEnumerable<Reading> Readings(Element instance, Element? type, Profile profile)
    {
        foreach (var (owner, element, keys) in new[] {
            ("instance", instance, profile.Instance), ("type", type, profile.Type) })
        {
            foreach (var key in keys) yield return ReadLength(element, owner, key);
            if (element == null) continue;
            foreach (var p in element.Parameters.Cast<Parameter>()
                .Where(p => p.IsShared && p.StorageType == StorageType.Double &&
                    IsLength(p.Definition.GetDataType())).OrderBy(p => p.GUID))
                yield return ReadLength(element, owner, "shared:" + p.GUID.ToString("D"), p);
        }
    }

    internal static void Write(Document doc, string root, string modelRevision, IEnumerable<ExportObject> objects,
        HashSet<string> enabled, int priorWarnings)
    {
        var dir = Directory.CreateDirectory(Path.Combine(root, "dataset_context")).FullName;
        var file = Path.Combine(dir, "objects.jsonl");
        int count = 0, failed = 0;
        var statuses = new Dictionary<string, int>();
        using (var writer = new StreamWriter(file))
        {
            foreach (var entry in objects)
            {
                string line;
                try
                {
                    var instance = doc.GetElement(entry.RevitUniqueId)
                        ?? throw new InvalidDataException();
                    var type = doc.GetElement(instance.GetTypeId());
                    var parameters = Readings(instance, type, Profiles[entry.Object.Table]).ToArray();
                    line = JsonSerializer.Serialize(new {
                        entry.Object, entry.RevitUniqueId, status = "observed", parameters,
                        relations = new {
                            instanceOf = type?.UniqueId,
                            hostedBy = (instance as FamilyInstance)?.Host?.UniqueId,
                            belongsToLevel = doc.GetElement(instance.LevelId)?.UniqueId
                        }
                    }, Json);
                    foreach (var p in parameters) statuses[p.Status] = statuses.GetValueOrDefault(p.Status) + 1;
                }
                catch (Exception)
                {
                    failed++;
                    line = JsonSerializer.Serialize(new { entry.Object, entry.RevitUniqueId, status = "extraction-failed" }, Json);
                }
                writer.WriteLine(line);
                count++;
            }
        }
        using var stream = File.OpenRead(file);
        var manifest = new {
            version = 2, modelRevision, source = "revit-host", trainingPermission = "pending",
            tables = enabled.Where(Supports).Order().ToArray(),
            objectsSha256 = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(),
            count, failed, statuses, priorWarnings
        };
        File.WriteAllText(Path.Combine(dir, "manifest.json"), JsonSerializer.Serialize(manifest, Json));
    }
}
