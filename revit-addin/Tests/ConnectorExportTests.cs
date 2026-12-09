using System.IO.Compression;
using Autodesk.Revit.DB;
using BimDown.RevitAddin;
using Nice3point.TUnit.Revit;

namespace BimDown.RevitTests;

public class ConnectorExportTests : RevitApiTest
{
    [Test]
    [Explicit]
    public async Task Export_WithConnectorsKeepsPortsWithTheirHosts()
    {
        var model = Environment.GetEnvironmentVariable("BIMDOWN_EXPORT_TEST_MODEL") ??
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
                $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Electrical.rvt");
        var package = Environment.GetEnvironmentVariable("BIMDOWN_CONNECTOR_TEST_PACKAGE");
        var doc = Application.OpenDocumentFile(model);
        var directory = Directory.CreateTempSubdirectory("bimdown-connectors-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "grid", "wall", "column", "slab", "space", "door", "window", "stair",
                    "curtain_wall", "roof", "ceiling", "opening", "ramp", "railing", "room_separator",
                    "structure_wall", "structure_column", "structure_slab", "beam", "brace", "foundation",
                    "duct", "pipe", "cable_tray", "conduit", "mep_node", "equipment", "terminal", "connector"],
                ExportMesh = package is not null,
                WriteIdsToModel = true
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));

            var connectorCount = 0;
            foreach (var file in directory.EnumerateFiles("connector.csv", SearchOption.AllDirectories))
            {
                var hosts = new[] { "mep_node", "equipment", "terminal" }
                    .Select(table => Path.Combine(file.DirectoryName!, $"{table}.csv"))
                    .Where(File.Exists).SelectMany(path => CsvReader.Read(path).Rows)
                    .Select(row => row["id"]).ToHashSet();
                var rows = CsvReader.Read(file.FullName).Rows;
                await Assert.That(rows.All(row => row["id"]?.StartsWith("cn-", StringComparison.Ordinal) == true &&
                    hosts.Contains(row["host_id"]))).IsTrue();
                await Assert.That(rows.Select(row => row["id"]).Distinct().Count()).IsEqualTo(rows.Count);
                connectorCount += rows.Count;
            }
            await Assert.That(connectorCount).IsGreaterThanOrEqualTo(1);
            if (package is not null)
                ZipFile.CreateFromDirectory(directory.FullName, package);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }
}
