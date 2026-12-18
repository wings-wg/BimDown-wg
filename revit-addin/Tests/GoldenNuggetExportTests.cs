using System.IO.Compression;
using System.Text.Json;
using Autodesk.Revit.DB;
using BimDown.RevitAddin;
using Nice3point.TUnit.Revit;

namespace BimDown.RevitTests;

public class GoldenNuggetExportTests : RevitApiTest
{
    const string SampleName = "BIM_Projekt_Golden_Nugget-Architektur_und_Ingenieurbau.rvt";

    [Test]
    [Explicit]
    public async Task Export_AllDatasetTables_WithLinkedDocuments()
    {
        var input = Environment.GetEnvironmentVariable("BIMDOWN_GOLDEN_NUGGET_MODEL") ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", SampleName);
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-golden-nugget-");
        try
        {
            var settings = new ExportSettings
            {
                EnabledTables =
                [
                    "level", "grid", "wall", "column", "slab", "space", "door", "window", "stair",
                    "curtain_wall", "roof", "ceiling", "opening", "ramp", "railing", "room_separator",
                    "structure_wall", "structure_column", "structure_slab", "beam", "brace", "foundation",
                    "duct", "pipe", "cable_tray", "conduit", "mep_node", "equipment", "terminal", "connector",
                ],
                DatasetContext = true,
                DatasetLinks = Environment.GetEnvironmentVariable("BIMDOWN_GOLDEN_NUGGET_LINKS") != "0",
                ExportMesh = false,
                WriteIdsToModel = false,
            };
            var (_, errors, _) = ExportPipeline.RunExport(doc, settings, directory.FullName);
            if (Environment.GetEnvironmentVariable("BIMDOWN_GOLDEN_NUGGET_ERRORS") is { Length: > 0 } errorPath)
                File.WriteAllLines(errorPath, errors);
            var manifestPath = Path.Combine(directory.FullName, "dataset_context", "manifest.json");
            await Assert.That(File.Exists(manifestPath)).IsTrue();
            await Assert.That(errors.All(error => error.StartsWith("Area room ", StringComparison.Ordinal))).IsTrue();
            using var area = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "area_features.json")));
            await Assert.That(area.RootElement.GetProperty("version").GetInt32()).IsEqualTo(2);
            var areaSummary = area.RootElement.GetProperty("summary");
            var areaRooms = area.RootElement.GetProperty("rooms").EnumerateArray().ToArray();
            await Assert.That(areaSummary.GetProperty("total").GetInt32()).IsEqualTo(areaRooms.Length);
            await Assert.That(areaSummary.GetProperty("observed").GetInt32()).IsGreaterThan(0);
            await Assert.That(areaSummary.GetProperty("extractionFailed").GetInt32())
                .IsEqualTo(errors.Count(error => error.StartsWith("Area room ", StringComparison.Ordinal)));
            await Assert.That(areaSummary.GetProperty("unavailable").GetInt32()).IsGreaterThanOrEqualTo(0);
            await Assert.That(areaSummary.GetProperty("coverGeometryWarnings").GetInt32())
                .IsEqualTo(errors.Count(error => error.StartsWith("Area cover geometry ", StringComparison.Ordinal)));
            await Assert.That(areaRooms.Count(room => room.GetProperty("status").GetString() == "extraction-failed"))
                .IsEqualTo(areaSummary.GetProperty("extractionFailed").GetInt32());
            foreach (var room in areaRooms.Where(room => room.GetProperty("status").GetString() != "observed"))
            {
                await Assert.That(room.GetProperty("status").GetString()).IsEqualTo("extraction-failed");
                await Assert.That(room.GetProperty("reason").GetString()).IsEqualTo("geometry-extraction-failed");
                await Assert.That(room.GetProperty("detail").GetString()).Contains("not a closed geometric volume");
                foreach (var flag in new[] { "isCommon", "covered", "enclosed", "connectedToIndoor" })
                    await Assert.That(room.GetProperty(flag).ValueKind).IsEqualTo(JsonValueKind.Null);
                var cover = room.GetProperty("coverEvidence");
                await Assert.That(cover.GetProperty("status").GetString()).IsEqualTo("unavailable");
                await Assert.That(cover.GetProperty("sampledCoverageRatio").ValueKind).IsEqualTo(JsonValueKind.Null);
                await Assert.That(cover.GetProperty("coverUuids").GetArrayLength()).IsEqualTo(0);
                await Assert.That(cover.GetProperty("samples").ValueKind).IsEqualTo(JsonValueKind.Null);
                var enclosure = room.GetProperty("enclosureEvidence");
                await Assert.That(enclosure.GetProperty("status").GetString()).IsEqualTo("unavailable");
                await Assert.That(enclosure.GetProperty("allBoundariesAreWalls").ValueKind).IsEqualTo(JsonValueKind.Null);
                await Assert.That(enclosure.GetProperty("boundaryUuids").GetArrayLength()).IsEqualTo(0);
                await Assert.That(room.GetProperty("connections").GetArrayLength()).IsEqualTo(0);
            }
            foreach (var room in areaRooms.Where(room => room.GetProperty("status").GetString() == "observed"))
                await Assert.That(room.GetProperty("coverEvidence").GetProperty("status").GetString()).IsEqualTo("observed");
            using var manifest = JsonDocument.Parse(File.ReadAllText(manifestPath));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(23);
            await Assert.That(manifest.RootElement.GetProperty("count").GetInt32()).IsGreaterThan(0);
            if (Environment.GetEnvironmentVariable("BIMDOWN_GOLDEN_NUGGET_ZIP") is { Length: > 0 } zip)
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
