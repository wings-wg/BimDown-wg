using System.Text.Json;
using Autodesk.Revit.DB;
using BimDown.RevitAddin;
using Nice3point.TUnit.Revit;

namespace BimDown.RevitTests;

/// <summary>
/// V24.5 draft skeleton for Windows / Revit 2026 verification.
///
/// NOTE: Drafted on macOS without dotnet/Revit compiler. Execute on Windows with Revit 2026:
///   dotnet build revit-addin/Tests/BimDown.RevitTests.csproj -p:RevitVersion=2026
///   dotnet run --no-build --project revit-addin/Tests/BimDown.RevitTests.csproj -- --treenode-filter "/*/*/DatasetVerticalSegmentsTests/*"
/// </summary>
public class DatasetVerticalSegmentsTests : RevitApiTest
{
    [Test]
    [Explicit]
    public async Task ParallelToHostZ_DetectsAlignedMirroredAndTiltedPlacements()
    {
        var aligned = Transform.CreateTranslation(new XYZ(10, 20, 5));
        await Assert.That(DatasetVerticalSegments.IsParallelToHostZ(aligned)).IsTrue();

        var rotated = Transform.CreateRotation(XYZ.BasisZ, Math.PI / 2);
        await Assert.That(DatasetVerticalSegments.IsParallelToHostZ(rotated)).IsTrue();

        var mirrored = Transform.Identity;
        mirrored.BasisX = XYZ.BasisY;
        mirrored.BasisY = XYZ.BasisX;
        mirrored.BasisZ = -XYZ.BasisZ;
        await Assert.That(DatasetVerticalSegments.IsParallelToHostZ(mirrored)).IsTrue();

        var tilted = Transform.CreateRotation(XYZ.BasisX, Math.PI / 4);
        await Assert.That(DatasetVerticalSegments.IsParallelToHostZ(tilted)).IsFalse();
    }

    [Test]
    [Explicit]
    public Task V24_Snowdon_Architectural_VerticalSegments_CrossCheck() =>
        VerifySnowdonVerticalSegments("Architectural");

    [Test]
    [Explicit]
    public Task V24_Snowdon_Hvac_VerticalSegments_CrossCheck() =>
        VerifySnowdonVerticalSegments("HVAC");

    [Test]
    [Explicit]
    public Task V24_Snowdon_Architectural_ExportPipeline_EmitsV24Package() =>
        VerifySnowdonV24Pipeline("Architectural");

    [Test]
    [Explicit]
    public Task V24_Snowdon_Hvac_ExportPipeline_EmitsV24Package() =>
        VerifySnowdonV24Pipeline("HVAC");

    async Task VerifySnowdonV24Pipeline(string model)
    {
        var input = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Autodesk",
            $"Revit {Application.VersionNumber}",
            "Samples",
            $"Snowdon Towers Sample {model}.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-v24-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space", "wall", "beam", "duct"],
                DatasetContext = true,
                DatasetLinks = true,
                DatasetVerticalSegments = true,
                ExportMesh = false,
                WriteIdsToModel = false,
            }, directory.FullName);

            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));

            var contextDir = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(contextDir, "manifest.json")));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(24);

            int completedLinks = 0;
            foreach (var link in manifest.RootElement.GetProperty("linkedInstances").EnumerateArray())
            {
                if (link.GetProperty("isLoaded").ValueKind != JsonValueKind.True) continue;
                var check = link.GetProperty("spatialCheck");
                await Assert.That(check.GetProperty("status").GetString()).IsEqualTo("observed");
                var vertical = check.GetProperty("vertical");
                var status = vertical.GetProperty("status").GetString();
                if (status == "completed")
                {
                    completedLinks++;
                    await Assert.That(vertical.GetProperty("algorithmVersion").GetString())
                        .IsEqualTo(DatasetVerticalSegments.AlgorithmVersion);
                    var docId = vertical.GetProperty("linkedDocumentId").GetString()!;
                    var childManifestPath = Path.Combine(contextDir, "documents", docId, "dataset_context", "manifest.json");
                    using var childManifest = JsonDocument.Parse(File.ReadAllText(childManifestPath));
                    await Assert.That(childManifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(24);
                }
            }
            await Assert.That(completedLinks).IsGreaterThan(0);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    async Task VerifySnowdonVerticalSegments(string model)
    {
        var input = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Autodesk",
            $"Revit {Application.VersionNumber}",
            "Samples",
            $"Snowdon Towers Sample {model}.rvt");
        var doc = Application.OpenDocumentFile(input);
        try
        {
            var hostSites = new DatasetLinkedSpaces(doc);
            var links = new FilteredElementCollector(doc)
                .OfClass(typeof(RevitLinkInstance))
                .Cast<RevitLinkInstance>()
                .Where(l => l.GetLinkDocument() != null)
                .OrderBy(l => l.Id.Value)
                .ToArray();

            await Assert.That(links.Length).IsGreaterThan(0);

            int completed = 0;
            int interiorChecks = 0;
            int conflicts = 0;

            for (int idx = 0; idx < links.Length; idx++)
            {
                var link = links[idx];
                var linkedDoc = link.GetLinkDocument()!;
                var placement = link.GetTotalTransform();
                if (placement == null) continue;

                var options = new DatasetVerticalSegments.Options(
                    Enabled: true,
                    HostRevision: Document.GetDocumentVersion(doc)?.VersionGUID.ToString() ?? "host-rev",
                    LinkedDocumentId: $"D{idx + 1}",
                    LinkedRevision: Document.GetDocumentVersion(linkedDoc)?.VersionGUID.ToString() ?? "linked-rev",
                    PlacementPath: [link.UniqueId]);

                var rawResult = hostSites.Check(link, linkedDoc, placement, options);
                var json = JsonSerializer.Serialize(rawResult);
                using var parsed = JsonDocument.Parse(json);
                var vertical = parsed.RootElement.GetProperty("vertical");
                await Assert.That(vertical.GetProperty("status").GetString()).IsEqualTo("completed");
                await Assert.That(vertical.GetProperty("algorithmVersion").GetString())
                    .IsEqualTo(DatasetVerticalSegments.AlgorithmVersion);

                foreach (var rec in vertical.GetProperty("records").EnumerateArray())
                {
                    if (rec.GetProperty("status").GetString() != "completed") continue;
                    completed++;

                    var sourceEl = doc.GetElement(rec.GetProperty("sourceId").GetString());
                    var targetEl = linkedDoc.GetElement(rec.GetProperty("targetId").GetString());
                    var lineStart = rec.GetProperty("line").GetProperty("linkedStartM");
                    var xFt = UnitConverter.LengthToFeet(lineStart[0].GetDouble());
                    var yFt = UnitConverter.LengthToFeet(lineStart[1].GetDouble());

                    // Cross-check midpoint of each extracted target segment against native IsPointInRoom/IsPointInSpace.
                    foreach (var seg in rec.GetProperty("targetSegmentsM").EnumerateArray())
                    {
                        var sFt = seg.GetProperty("startFt").GetDouble();
                        var eFt = seg.GetProperty("endFt").GetDouble();
                        if (eFt - sFt <= UnitConverter.LengthToFeet(0.02)) continue;
                        var midLocal = new XYZ(xFt, yFt, (sFt + eFt) / 2.0);
                        bool insideTarget = targetEl is Autodesk.Revit.DB.Architecture.Room rm
                            ? rm.IsPointInRoom(midLocal)
                            : ((Autodesk.Revit.DB.Mechanical.Space)targetEl).IsPointInSpace(midLocal);
                        interiorChecks++;
                        if (!insideTarget) conflicts++;
                    }

                    // Cross-check midpoint of each extracted source segment against native IsPointInRoom/IsPointInSpace.
                    foreach (var seg in rec.GetProperty("sourceSegmentsM").EnumerateArray())
                    {
                        var sFt = seg.GetProperty("startFt").GetDouble();
                        var eFt = seg.GetProperty("endFt").GetDouble();
                        if (eFt - sFt <= UnitConverter.LengthToFeet(0.02)) continue;
                        var midHost = placement.OfPoint(new XYZ(xFt, yFt, (sFt + eFt) / 2.0));
                        bool insideSource = sourceEl is Autodesk.Revit.DB.Architecture.Room rm
                            ? rm.IsPointInRoom(midHost)
                            : ((Autodesk.Revit.DB.Mechanical.Space)sourceEl).IsPointInSpace(midHost);
                        interiorChecks++;
                        if (!insideSource) conflicts++;
                    }
                }
            }

            await Assert.That(completed).IsGreaterThan(0);
            await Assert.That(interiorChecks).IsGreaterThan(0);
            // TODO (V24.5): If any conflict occurs on Snowdon, save minimal repro fixture and block definite conclusion.
            await Assert.That(conflicts).IsEqualTo(0);
        }
        finally
        {
            doc.Close(false);
        }
    }
}
