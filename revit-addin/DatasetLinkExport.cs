using System.Security.Cryptography;
using System.Text.Json;
using Autodesk.Revit.DB;
using BimDown.RevitAddin.Engineering;

namespace BimDown.RevitAddin;

/// <summary>One private snapshot per open linked document. Never open files or start link transactions.</summary>
internal sealed class DatasetLinkExport(Document host, string root, HashSet<string> enabled, bool verticalSegments = false, bool solidOverlaps = false)
{
    readonly Dictionary<Document, object> snapshots = new();
    readonly Dictionary<Document, (string DocumentId, string ModelRevision)> metadata = new();
    readonly HashSet<Document> ancestors = [host];

    internal bool VerticalSegments => verticalSegments;
    internal bool SolidOverlaps => solidOverlaps;

    internal bool TryGetMetadata(Document doc, out string documentId, out string modelRevision)
    {
        if (metadata.TryGetValue(doc, out var entry))
        {
            documentId = entry.DocumentId;
            modelRevision = entry.ModelRevision;
            return true;
        }
        documentId = "";
        modelRevision = "";
        return false;
    }

    internal object Export(Document doc, int depth, string[]? placementPath = null)
    {
        if (ancestors.Contains(doc)) return new { state = "cycle" };
        if (depth > 4) return new { state = "depth-limit" };
        if (snapshots.TryGetValue(doc, out var existing)) return existing;
        var id = "D" + (snapshots.Count + 1);
        snapshots[doc] = new { state = "extraction-failed" };
        ancestors.Add(doc);
        try
        {
            var folder = Path.Combine(root, "dataset_context", "documents", id);
            Directory.CreateDirectory(folder);
            var sourceRevision = EngineeringEvidenceExporter.ReadSourceRevision(doc);
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                DatasetContext = true,
                DatasetVerticalSegments = verticalSegments,
                DatasetSolidOverlaps = solidOverlaps,
                EnabledTables = enabled,
                WriteIdsToModel = false,
                ExportMesh = false,
            }, folder, this, depth, placementPath);
            var bytes = File.ReadAllBytes(Path.Combine(folder, "dataset_context", "manifest.json"));
            using var manifest = JsonDocument.Parse(bytes);
            if (!File.Exists(Path.Combine(folder, "project_metadata.json"))) throw new InvalidDataException();
            var modelRevision = manifest.RootElement.GetProperty("modelRevision").GetString() ?? "";
            metadata[doc] = (id, modelRevision);
            snapshots[doc] = new
            {
                state = manifest.RootElement.GetProperty("count").GetInt32() == 0 ? "no-rows" : "exported",
                documentId = id, sourceRevision, warnings = errors.Count,
                manifestSha256 = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()
            };
        }
        catch (Exception) { /* Retain the failure descriptor and continue with independent links. */ }
        finally { ancestors.Remove(doc); }
        return snapshots[doc];
    }
}
