using System.Text.Json;
using System.IO.Compression;
using Autodesk.Revit.DB;
using BimDown.RevitAddin;
using Nice3point.TUnit.Revit;

namespace BimDown.RevitTests;

public class DatasetSolidOverlapsTests : RevitApiTest
{
    [Test]
    [Explicit]
    public async Task V25_Snowdon_Architectural_NativeSolidOverlaps()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(input);
        var results = new List<object>();
        try
        {
            var hostSites = new DatasetLinkedSpaces(doc);
            var links = new FilteredElementCollector(doc).OfClass(typeof(RevitLinkInstance))
                .Cast<RevitLinkInstance>().Where(l => l.GetLinkDocument() != null)
                .OrderBy(l => l.Id.Value).ToArray();
            await Assert.That(links.Length).IsGreaterThan(0);
            for (int i = 0; i < links.Length; i++)
            {
                var link = links[i];
                var linked = link.GetLinkDocument()!;
                var options = new DatasetSolidOverlaps.Options(true, "host-rev", $"D{i + 1}", "linked-rev", [link.UniqueId]);
                var raw = hostSites.Check(link, linked, link.GetTotalTransform(), null, options);
                using var parsed = JsonDocument.Parse(JsonSerializer.Serialize(raw));
                var solid = parsed.RootElement.GetProperty("solid");
                await Assert.That(solid.GetProperty("status").GetString()).IsEqualTo("completed");
                await Assert.That(solid.GetProperty("algorithmVersion").GetString())
                    .IsEqualTo(DatasetSolidOverlaps.AlgorithmVersion);
                await Assert.That(solid.GetProperty("boundaryOption").GetString()).IsEqualTo("finish");
                await Assert.That(solid.GetProperty("sourceUnit").GetString()).IsEqualTo("ft3");
                await Assert.That(solid.GetProperty("canonicalUnit").GetString()).IsEqualTo("m3");
                await Assert.That(solid.GetProperty("records").GetArrayLength())
                    .IsEqualTo(solid.GetProperty("budget").GetProperty("processedPairs").GetInt32());
                foreach (var rec in solid.GetProperty("records").EnumerateArray())
                {
                    var status = rec.GetProperty("status").GetString();
                    if (status != "completed")
                    {
                        await Assert.That(rec.GetProperty("reason").GetString()).IsNotNull();
                        continue;
                    }
                    var source = rec.GetProperty("sourceVolumeM3").GetDouble();
                    var target = rec.GetProperty("targetVolumeM3").GetDouble();
                    var overlap = rec.GetProperty("overlapVolumeM3").GetDouble();
                    await Assert.That(source >= 0 && target >= 0 && overlap >= 0).IsTrue();
                    await Assert.That(overlap).IsLessThanOrEqualTo(Math.Min(source, target) + 1e-6);
                    var relation = rec.GetProperty("relationClass").GetString();
                    if (relation == "positive-overlap") await Assert.That(overlap).IsGreaterThan(1e-6);
                    else if (relation == "sub-tolerance-indeterminate") await Assert.That(overlap).IsLessThanOrEqualTo(1e-6);
                    else await Assert.That(overlap).IsLessThanOrEqualTo(1e-6);
                }
                results.Add(new { name = link.Name, raw });
            }
        }
        finally { doc.Close(false); }
        if (Environment.GetEnvironmentVariable("BIMDOWN_SOLID_PROBE") is { Length: > 0 } output)
            File.WriteAllText(output, JsonSerializer.Serialize(results));
        await Assert.That(results.Count).IsGreaterThan(0);
    }

    [Test]
    [Explicit]
    public async Task V25_ExportPipeline_EmitsV25LinkedSolidEvidence()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-v25-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["space"],
                DatasetContext = true,
                DatasetLinks = true,
                DatasetVerticalSegments = true,
                DatasetSolidOverlaps = true,
                ExportMesh = false,
                WriteIdsToModel = false,
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(25);
            var completedLinks = 0;
            var completedRecords = 0;
            var positiveRecords = 0;
            foreach (var link in manifest.RootElement.GetProperty("linkedInstances").EnumerateArray())
            {
                if (link.TryGetProperty("isLoaded", out var loaded) && loaded.ValueKind == JsonValueKind.True &&
                    link.TryGetProperty("spatialCheck", out var check) && check.TryGetProperty("solid", out var solid))
                {
                    await Assert.That(solid.GetProperty("status").GetString()).IsEqualTo("completed");
                    completedLinks++;
                    foreach (var rec in solid.GetProperty("records").EnumerateArray())
                    {
                        if (rec.GetProperty("status").GetString() != "completed") continue;
                        completedRecords++;
                        if (rec.GetProperty("relationClass").GetString() == "positive-overlap") positiveRecords++;
                    }
                }
            }
            await Assert.That(completedLinks).IsGreaterThan(0);
            await Assert.That(completedRecords).IsGreaterThan(0);
            await Assert.That(positiveRecords).IsGreaterThan(0);
            if (Environment.GetEnvironmentVariable("BIMDOWN_V25_EXPORT_ZIP") is { Length: > 0 } zip)
            {
                if (File.Exists(zip)) File.Delete(zip);
                ZipFile.CreateFromDirectory(directory.FullName, zip);
            }
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }
}
