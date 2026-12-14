using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace BimDown.RevitAddin;

/// <summary>Merge a clean host export with an existing, independently edited project.</summary>
internal sealed class SupplementExport
{
    const string Baseline = "_RevitBase.zip";
    const string Map = "_IdMap.csv";
    const string Placements = "_PlacementMap.csv";
    const string Metadata = "project_metadata.json";
    readonly string root;
    readonly Dictionary<string, string> snapshot;
    readonly Dictionary<(string Scope, string Id), string> owners = new();
    readonly HashSet<(string Scope, string Id)> reserved = new();
    readonly HashSet<string> levels = new();
    internal HashSet<string> ExistingTables { get; } = new();
    internal bool HasMesh => snapshot.Keys.Any(path => path.EndsWith(".glb", StringComparison.OrdinalIgnoreCase));

    static string Required(Dictionary<string, string?> row, string key) =>
        row.GetValueOrDefault(key) is { Length: > 0 } value ? value : throw new InvalidDataException($"缺少字段 {key}");
    static JsonObject ReadJson(string path) => JsonNode.Parse(File.ReadAllText(path))?.AsObject()
        ?? throw new InvalidDataException($"无效的 JSON 文件 {path}");

    internal SupplementExport(string directory)
    {
        if (!Directory.Exists(directory)) throw new InvalidDataException("请选择已有 BIMDown 项目文件夹。");
        root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        if (Directory.GetParent(root) == null || !File.Exists(Path.Combine(root, Map)) ||
            !File.Exists(Path.Combine(root, "global", "level.csv")) || !File.Exists(Path.Combine(root, Metadata)))
            throw new InvalidDataException("请选择包含 _IdMap.csv、project_metadata.json 和 global/level.csv 的原 Revit 导出目录。");
        snapshot = Snapshot(root);
        var metadata = ReadJson(Path.Combine(root, Metadata));
        if (metadata["source"]?.ToString().StartsWith("Revit", StringComparison.OrdinalIgnoreCase) != true ||
            metadata["units"]?.ToString() != "m") throw new InvalidDataException("目标目录不是米制 Revit 导出项目。");
        var seen = new HashSet<string>();
        foreach (var row in new[] { Map, Placements }.Where(snapshot.ContainsKey)
            .SelectMany(file => CsvReader.Read(Path.Combine(root, file)).Rows))
        {
            var scope = Required(row, "directory");
            var id = Required(row, "id");
            var uid = Required(row, "uuid");
            if (!Regex.IsMatch(id, @"^[a-zA-Z0-9_-]+$") || !seen.Add(uid) || !owners.TryAdd((scope, id), uid))
                throw new InvalidDataException($"原项目映射冲突或编号无效：{scope}/{id}");
        }
        foreach (var row in CsvReader.Read(Path.Combine(root, "global", "level.csv")).Rows)
        {
            var id = Required(row, "id");
            if (owners.TryGetValue(("global", id), out var uid)) levels.Add(uid);
        }
        if (levels.Count == 0) throw new InvalidDataException("无法定位原 Revit 楼层，请检查 _IdMap.csv。");
        foreach (var relative in snapshot.Keys.Where(IsLayer))
        {
            var scope = Path.GetDirectoryName(relative)!;
            var table = Path.GetFileNameWithoutExtension(relative);
            ExistingTables.Add(table);
            if (!relative.EndsWith(".csv")) continue;
            foreach (var row in CsvReader.Read(Path.Combine(root, relative)).Rows)
            {
                var id = Required(row, "id");
                if (!owners.ContainsKey((scope, id))) reserved.Add((scope, id));
            }
        }
        if (ExistingTables.Contains("stair_run") || ExistingTables.Contains("stair_landing")) ExistingTables.Add("stair");
    }

    internal void Seed(ShortIdGenerator generator)
    {
        foreach (var (key, uid) in owners) generator.Reserve(key.Scope, key.Id, uid);
        foreach (var (scope, id) in reserved) generator.Reserve(scope, id, null);
    }

    static bool IsLayer(string relative) =>
        ShortIdGenerator.KnowsTable(Path.GetFileNameWithoutExtension(relative)) &&
        Regex.IsMatch(relative, @"^(global|lv-[\w-]+)[\\/][a-z_]+\.(csv|geojson)$");

    static Dictionary<string, string> Snapshot(string directory)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        Visit(directory);
        return result;

        void Visit(string path)
        {
            var attributes = File.GetAttributes(path);
            if (attributes.HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidDataException($"项目中存在链接，请先核对：{path}");
            if (attributes.HasFlag(FileAttributes.Directory))
            {
                foreach (var item in Directory.EnumerateFileSystemEntries(path)) Visit(item);
                return;
            }
            using var stream = File.OpenRead(path);
            result.Add(Path.GetRelativePath(directory, path), Convert.ToHexString(SHA256.HashData(stream)));
        }
    }

    internal static void SaveBaseline(string directory)
    {
        using var archive = ZipFile.Open(Path.Combine(directory, Baseline), ZipArchiveMode.Create);
        foreach (var path in Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories))
        {
            var relative = Path.GetRelativePath(directory, path);
            if (IsLayer(relative)) archive.CreateEntryFromFile(path, relative.Replace('\\', '/'), CompressionLevel.Fastest);
        }
    }

    internal string Publish(string fresh)
    {
        var previous = ReadJson(Path.Combine(root, Metadata));
        var next = ReadJson(Path.Combine(fresh, Metadata));
        var ids = CsvReader.Read(Path.Combine(fresh, Map)).Rows.ToDictionary(row => Required(row, "uuid"));
        // Separate buildings copied from a common template can share level and element UUIDs.
        if (previous["project_name"]?.ToString() != next["project_name"]?.ToString() ||
            previous["revit_project_uid"] is { } uid && uid.ToString() != next["revit_project_uid"]?.ToString() ||
            !levels.Any(ids.ContainsKey) || !owners.Values.Any(id => !levels.Contains(id) && ids.ContainsKey(id)) && owners.Count > levels.Count)
            throw new InvalidDataException("项目身份与当前 Revit 模型不匹配。请选择同一模型的原导出目录。");
        foreach (var (key, owner) in owners)
        {
            if (ids.TryGetValue(owner, out var row) && row["directory"] == key.Scope && row["id"] == key.Id) continue;
            if (levels.Contains(owner) || key.Id.StartsWith("sp-") || key.Id.StartsWith("d-"))
                throw new InvalidDataException($"楼层、房间或门已删除或移层：{key.Scope}/{key.Id}。请先核对归户引用，原项目未修改。");
        }
        foreach (var (key, value) in previous)
            if (!next.ContainsKey(key)) next[key] = value?.DeepClone();
        File.WriteAllText(Path.Combine(fresh, Metadata), next.ToJsonString());
        SaveBaseline(fresh);

        var suffix = $"{DateTime.Now:yyyyMMdd-HHmmss}-{Guid.NewGuid():N}";
        var backup = root + ".backup-" + suffix;
        var stage = root + ".updating-" + suffix;
        Directory.CreateDirectory(stage);
        try
        {
            Merge(fresh, stage);
            CheckSnapshot(root);
            Directory.Move(root, backup);
            try
            {
                CheckSnapshot(backup);
                Directory.Move(stage, root);
            }
            catch
            {
                if (!Directory.Exists(root)) Directory.Move(backup, root);
                throw;
            }
            return backup;
        }
        finally
        {
            if (Directory.Exists(stage) && Path.GetFullPath(stage) == root + ".updating-" + suffix &&
                !File.GetAttributes(stage).HasFlag(FileAttributes.ReparsePoint)) Directory.Delete(stage, true);
        }
    }

    void CheckSnapshot(string directory)
    {
        var current = Snapshot(directory);
        if (snapshot.Count != current.Count || snapshot.Any(pair => current.GetValueOrDefault(pair.Key) != pair.Value))
            throw new IOException("导出期间项目发生变化，请保存并关闭 Web 项目后重试。");
    }

    void Merge(string fresh, string stage)
    {
        ArchiveReviews(stage);
        var files = Directory.GetFiles(fresh, "*", SearchOption.AllDirectories)
            .Select(path => Path.GetRelativePath(fresh, path)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        using var baseline = snapshot.ContainsKey(Baseline) ? ZipFile.OpenRead(Path.Combine(root, Baseline)) : null;
        foreach (var relative in files.Union(snapshot.Keys, StringComparer.OrdinalIgnoreCase))
        {
            var old = Path.Combine(root, relative);
            var updated = Path.Combine(fresh, relative);
            var target = Path.Combine(stage, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            if (!files.Contains(relative) && relative == Placements) continue;
            if (!snapshot.ContainsKey(relative) || !IsLayer(relative))
            {
                File.Copy(files.Contains(relative) ? updated : old, target);
                continue;
            }
            var entry = baseline?.GetEntry(relative.Replace('\\', '/'));
            using var stream = entry?.Open();
            var scope = Path.GetDirectoryName(relative)!;
            if (relative.EndsWith(".csv")) MergeRows(scope, old, updated, target, stream);
            else MergeGeometry(scope, old, updated, target, stream);
        }
    }

    // Retain manual evidence under the revision on which it was reviewed. Never attach
    // its confirmations to an updated model automatically.
    void ArchiveReviews(string stage)
    {
        const string evidence = "engineering_evidence.json";
        if (!snapshot.ContainsKey(evidence)) return;
        using var input = File.OpenRead(Path.Combine(root, evidence));
        using var document = JsonDocument.Parse(input);
        var fields = document.RootElement.EnumerateObject().Where(field =>
            field.Name is not ("observations" or "roomExport" or "planarFrame" or "sourceRevision" or "version" or "modelRevision")
            && (field.Value.ValueKind != JsonValueKind.Array || field.Value.GetArrayLength() != 0)).ToList();
        if (fields.Count == 0) return;
        var history = Directory.CreateDirectory(Path.Combine(stage, "review-history"));
        using var output = File.Create(Path.Combine(history.FullName, $"{Guid.NewGuid():N}.json"));
        using var writer = new Utf8JsonWriter(output, new JsonWriterOptions { Indented = true });
        writer.WriteStartObject();
        writer.WriteString("sourceFileSha256", snapshot[evidence]);
        foreach (var field in document.RootElement.EnumerateObject())
            if (field.Name is "version" or "modelRevision" or "sourceRevision" or "planarFrame") field.WriteTo(writer);
        foreach (var field in fields) field.WriteTo(writer);
        writer.WriteEndObject();
    }

    void MergeRows(string scope, string old, string updated, string target, Stream? baseline)
    {
        var (columns, rows) = CsvReader.Read(old);
        var fresh = File.Exists(updated) ? CsvReader.Read(updated) : (Columns: columns, Rows: new List<Dictionary<string, string?>>());
        if (!File.Exists(updated) && baseline == null && rows.All(row => !owners.ContainsKey((scope, Required(row, "id")))))
        {
            File.Copy(old, target);
            return;
        }
        var byId = fresh.Rows.ToDictionary(row => Required(row, "id"));
        var original = baseline == null ? null : CsvReader.Read(baseline).Rows.ToDictionary(row => Required(row, "id"));
        var existing = rows.ToDictionary(row => Required(row, "id"));
        foreach (var (id, row) in existing)
        {
            if (!owners.ContainsKey((scope, id)) && original?.ContainsKey(id) != true)
            {
                if (byId.ContainsKey(id)) throw new InvalidDataException($"Web 编号冲突：{scope}/{id}");
                fresh.Rows.Add(row);
                continue;
            }
            if (!byId.TryGetValue(id, out var next)) continue;
            var before = original?.GetValueOrDefault(id);
            foreach (var key in columns)
                if (!fresh.Columns.Contains(key) || key == "is_unit_entrance" ||
                    before != null && before.GetValueOrDefault(key) != row[key])
                    next[key] = row[key];
        }
        if (original != null)
            fresh.Rows.RemoveAll(row => original.ContainsKey(row["id"]!) && !existing.ContainsKey(row["id"]!));
        if (fresh.Rows.Count > 0 || File.Exists(updated))
            CsvWriter.Write(target, fresh.Columns.Union(columns).ToArray(), fresh.Rows);
    }

    void MergeGeometry(string scope, string old, string updated, string target, Stream? baseline)
    {
        static string Id(JsonNode? feature) => feature?["properties"]?["id"]?.ToString()
            ?? throw new InvalidDataException("轮廓缺少 properties.id。");
        var previous = ReadJson(old);
        var result = File.Exists(updated) ? ReadJson(updated) : new JsonObject { ["type"] = "FeatureCollection", ["features"] = new JsonArray() };
        var features = result["features"]!.AsArray();
        var original = baseline == null ? null : JsonNode.Parse(baseline)!["features"]!.AsArray().ToDictionary(Id);
        var incoming = features.Select((feature, index) => (feature, index)).ToDictionary(item => Id(item.feature));
        var existing = previous["features"]!.AsArray().ToDictionary(Id);
        if (!File.Exists(updated) && baseline == null && existing.Keys.All(id => !owners.ContainsKey((scope, id))))
        {
            File.Copy(old, target);
            return;
        }
        foreach (var (id, feature) in existing)
        {
            var before = original?.GetValueOrDefault(id);
            var web = before != null ? !JsonNode.DeepEquals(before, feature)
                : !owners.ContainsKey((scope, id)) || Path.GetFileName(old) == "space.geojson" &&
                    feature!["properties"]?["boundary_basis"]?.ToString() != "revit-room-finish";
            if (!web) continue;
            if (incoming.TryGetValue(id, out var match)) features[match.index] = feature!.DeepClone();
            else features.Add(feature!.DeepClone());
        }
        if (original != null)
            for (var i = features.Count - 1; i >= 0; i--)
            {
                var id = Id(features[i]);
                if (original.ContainsKey(id) && !existing.ContainsKey(id)) features.RemoveAt(i);
            }
        foreach (var (key, value) in previous)
            if (!result.ContainsKey(key)) result[key] = value?.DeepClone();
        if (features.Count > 0 || File.Exists(updated)) File.WriteAllText(target, result.ToJsonString());
    }
}
