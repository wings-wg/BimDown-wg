using System.IO.Compression;
using System.Text.Json;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Architecture;
using Autodesk.Revit.DB.Structure;
using BimDown.RevitAddin;
using Nice3point.TUnit.Revit;

namespace BimDown.RevitTests;

public class EngineeringExportTests : RevitApiTest
{
    [Test]
    [Explicit]
    public async Task DatasetContext_ExportsHostWindows()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Facades.rvt");
        var directory = Directory.CreateTempSubdirectory("bimdown-context-");
        var doc = Application.OpenDocumentFile(input);
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "window", "wall", "curtain_wall", "unsupported_probe"], DatasetContext = true, ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var dir = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(dir, "manifest.json")));
            var rows = File.ReadAllLines(Path.Combine(dir, "objects.jsonl"));
            await Assert.That(rows.Length).IsGreaterThan(0);
            await Assert.That(manifest.RootElement.GetProperty("count").GetInt32()).IsEqualTo(rows.Length);
            await Assert.That(manifest.RootElement.GetProperty("failed").GetInt32()).IsEqualTo(0);
            var execution = manifest.RootElement.GetProperty("coverage").GetProperty("execution");
            await Assert.That(execution.GetProperty("unsupported_probe").GetProperty("state").GetString()).IsEqualTo("not-run");
            await Assert.That(execution.GetProperty("window").GetProperty("state").GetString()).IsEqualTo("completed");
            await Assert.That(execution.EnumerateObject().Sum(t => t.Value.GetProperty("contextRows").GetInt32())).IsEqualTo(rows.Length);
            foreach (var key in DatasetContextExporter.ParameterKeys)
                _ = Enum.Parse<BuiltInParameter>(key);
            using var first = JsonDocument.Parse(rows.First(line => line.Contains("\"table\":\"window\"")));
            var row = first.RootElement;
            var window = (FamilyInstance)doc.GetElement(row.GetProperty("revitUniqueId").GetString()!);
            await Assert.That(row.GetProperty("relations").GetProperty("instanceOf").GetString()).IsEqualTo(window.Symbol.UniqueId);
            await Assert.That(row.GetProperty("parameters").GetArrayLength()).IsGreaterThanOrEqualTo(5);
            // Optional handoff for the CLI smoke test. Never overwrite an existing archive.
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, zip);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_ExportsDisciplines()
    {
        foreach (var (model, required, tables) in new (string, string, string[])[]
        {
            ("Structural", "beam", ["level", "beam", "structure_slab", "structure_column", "foundation", "brace"]),
            ("HVAC", "duct", ["level", "duct", "equipment", "terminal", "mep_node"]),
            ("Architectural", "door", ["level", "wall", "door", "window", "space", "slab", "ceiling"])
        })
        {
            var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
                $"Revit {Application.VersionNumber}", "Samples", $"Snowdon Towers Sample {model}.rvt");
            var doc = Application.OpenDocumentFile(input);
            var directory = Directory.CreateTempSubdirectory("bimdown-discipline-");
            try
            {
                var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
                {
                    EnabledTables = [.. tables], DatasetContext = true, ExportMesh = false, WriteIdsToModel = false
                }, directory.FullName);
                if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
                var file = Path.Combine(directory.FullName, "dataset_context", "objects.jsonl");
                var rows = File.ReadLines(file).Select(line => JsonSerializer.Deserialize<JsonElement>(line))
                    .Where(r => r.GetProperty("object").GetProperty("table").GetString() == required).ToArray();
                await Assert.That(rows.Length).IsGreaterThan(0);
                await Assert.That(rows.Any(r => r.GetProperty("parameters").EnumerateArray()
                    .Any(p => p.GetProperty("status").GetString() == "present"))).IsTrue();
                if (required == "duct")
                    await Assert.That(rows.Any(r => r.GetProperty("parameters").EnumerateArray()
                        .Any(p => p.GetProperty("key").GetString() == "RBS_CURVE_DIAMETER_PARAM" &&
                            p.GetProperty("status").GetString() == "present"))).IsTrue();
                if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                    ZipFile.CreateFromDirectory(directory.FullName, Path.ChangeExtension(zip, model + ".zip"));
            }
            finally
            {
                doc.Close(false);
                directory.Delete(true);
            }
        }
    }

    [Test]
    [Explicit]
    public Task DatasetContext_ExportsPhysicalPorts() => CheckPorts("HVAC", "duct");

    [Test]
    [Explicit]
    public Task DatasetContext_ExportsPipePorts() => CheckPorts("Plumbing", "pipe");

    [Test]
    [Explicit]
    public Task DatasetContext_ExportsElectricalPorts() => CheckPorts("Electrical", "conduit");

    async Task CheckPorts(string model, string table)
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", $"Snowdon Towers Sample {model}.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-ports-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", table, "mep_node", "terminal", "equipment", "cable_tray"],
                DatasetContext = true, ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var rows = File.ReadLines(Path.Combine(directory.FullName, "dataset_context", "objects.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line));
            int checkedPorts = 0, connected = 0, families = 0;
            foreach (var row in rows)
            {
                if (!row.TryGetProperty("mep", out var mep) || mep.ValueKind != JsonValueKind.Object ||
                    mep.GetProperty("status").GetString() != "observed") continue;
                var owner = doc.GetElement(row.GetProperty("revitUniqueId").GetString()!);
                var manager = owner is MEPCurve curve ? curve.ConnectorManager : ((FamilyInstance)owner).MEPModel.ConnectorManager;
                var ports = mep.GetProperty("ports");
                if (manager.Connectors.Size != ports.GetArrayLength() + mep.GetProperty("excluded").GetInt32())
                    throw new InvalidDataException("Connector inventory mismatch");
                if (owner is FamilyInstance) families++;
                foreach (var port in ports.EnumerateArray())
                {
                    var native = manager.Lookup(port.GetProperty("id").GetInt32());
                    if (port.GetProperty("domain").GetString() != native.Domain.ToString())
                        throw new InvalidDataException("Port domain mismatch");
                    if (owner is MEPCurve) checkedPorts++;
                    var connection = port.GetProperty("connection");
                    if (connection.GetProperty("status").GetString() != "connected") continue;
                    foreach (var peer in connection.GetProperty("peers").EnumerateArray())
                    {
                        if (!native.AllRefs.Cast<Connector>().Any(r => r.Owner.UniqueId == peer.GetProperty("owner").GetString()
                            && r.Id == peer.GetProperty("port").GetInt32() && native.IsConnectedTo(r)))
                            throw new InvalidDataException("Port peer mismatch");
                        if (owner is MEPCurve) connected++;
                    }
                }
            }
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "dataset_context", "manifest.json")));
            var coverage = manifest.RootElement.GetProperty("coverage").GetProperty("tables").GetProperty(table);
            Console.WriteLine($"Port validation {model} {coverage} checked={checkedPorts} connected={connected}");
            await Assert.That(families).IsGreaterThan(0);
            await Assert.That(checkedPorts).IsGreaterThan(0);
            await Assert.That(connected).IsGreaterThan(0);
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, model == "HVAC" ? zip : Path.ChangeExtension(zip, model + ".zip"));
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_ReadsTypedBuiltInsAndSharedValues()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Facades.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-context-shared-");
        var previous = Application.SharedParametersFilename;
        try
        {
            var window = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Windows)
                .OfClass(typeof(FamilyInstance)).Cast<FamilyInstance>().First();
            var parameterFile = Path.Combine(directory.FullName, "shared-parameters.txt");
            File.WriteAllText(parameterFile, "");
            Application.SharedParametersFilename = parameterFile;
            var group = Application.OpenSharedParameterFile().Groups.Create("Dataset typed values");
            var fields = new (string Name, ForgeTypeId Spec, double Raw)[]
            {
                ("ProbeCurrent", SpecTypeId.Current, 6d),
                ("ProbeFrequency", SpecTypeId.ElectricalFrequency, 50d),
                ("ProbeArea", SpecTypeId.Area, 10d),
                ("ProbeVolume", SpecTypeId.Volume, 10d),
                ("ProbeAngle", SpecTypeId.Angle, 0.5d),
                ("ProbeNumber", SpecTypeId.Number, 0.25d),
                ("ProbeFlow", SpecTypeId.AirFlow, 1.5d),
                ("ProbeVelocity", SpecTypeId.HvacVelocity, 2d),
                ("ProbePressure", SpecTypeId.HvacPressure, 0.5d),
                ("ProbeFriction", SpecTypeId.HvacFriction, 0.1d),
                ("ProbeRoughness", SpecTypeId.PipingRoughness, 0.00015d),
                ("ProbePower", SpecTypeId.ElectricalPower, 100d),
                ("ProbePowerDensity", SpecTypeId.ElectricalPowerDensity, 12.5d),
                ("ProbeThermalResistance", SpecTypeId.ThermalResistance, 7.3435d),
                ("ProbeHeatTransferCoefficient", SpecTypeId.HeatTransferCoefficient, 0.136d),
                ("ProbeThermalMass", SpecTypeId.HeatCapacityPerArea, 482573.5d),
                ("ProbeCoolingLoadDensity", SpecTypeId.CoolingLoadDividedByArea, 45d),
                ("ProbeHeatingLoadDensity", SpecTypeId.HeatingLoadDividedByArea, 30d),
                ("ProbeAirflowDensity", SpecTypeId.AirFlowDensity, 0.5d),
                ("ProbeFactor", SpecTypeId.Factor, 0.2d),
            };
            var definitions = new Dictionary<string, ExternalDefinition>();
            using (var tx = new Transaction(doc, "Add typed shared parameters"))
            {
                tx.Start();
                foreach (var field in fields)
                {
                    using var options = new ExternalDefinitionCreationOptions(field.Name, field.Spec);
                    var definition = (ExternalDefinition)group.Definitions.Create(options);
                    var categories = Application.Create.NewCategorySet();
                    categories.Insert(doc.Settings.Categories.get_Item(BuiltInCategory.OST_Windows));
                    if (!doc.ParameterBindings.Insert(definition,
                        Application.Create.NewInstanceBinding(categories), GroupTypeId.IdentityData))
                        throw new InvalidOperationException("Could not bind a typed shared parameter.");
                    definitions[field.Name] = definition;
                }
                using (var options = new ExternalDefinitionCreationOptions("ProbeMaterial", SpecTypeId.Reference.Material))
                {
                    var definition = (ExternalDefinition)group.Definitions.Create(options);
                    var categories = Application.Create.NewCategorySet();
                    categories.Insert(doc.Settings.Categories.get_Item(BuiltInCategory.OST_Windows));
                    if (!doc.ParameterBindings.Insert(definition, Application.Create.NewInstanceBinding(categories), GroupTypeId.IdentityData))
                        throw new InvalidOperationException("Material binding failed");
                    definitions["ProbeMaterial"] = definition;
                }
                using (var textOptions = new ExternalDefinitionCreationOptions("ProbeText", SpecTypeId.String.Text))
                {
                    var definition = (ExternalDefinition)group.Definitions.Create(textOptions);
                    var categories = Application.Create.NewCategorySet();
                    categories.Insert(doc.Settings.Categories.get_Item(BuiltInCategory.OST_Windows));
                    if (!doc.ParameterBindings.Insert(definition,
                        Application.Create.NewInstanceBinding(categories), GroupTypeId.IdentityData))
                        throw new InvalidOperationException("Could not bind a typed shared text parameter.");
                    definitions["ProbeText"] = definition;
                }
                doc.Regenerate();
                foreach (var field in fields)
                    if (!window.get_Parameter(definitions[field.Name].GUID).Set(field.Raw))
                        throw new InvalidOperationException("Could not set a typed shared parameter.");
                var material = new FilteredElementCollector(doc).OfClass(typeof(Material)).FirstElement();
                if (!window.get_Parameter(definitions["ProbeMaterial"].GUID).Set(material.Id))
                    throw new InvalidOperationException("Material assignment failed");
                if (!window.get_Parameter(definitions["ProbeText"].GUID).Set("Controlled   Text"))
                    throw new InvalidOperationException("Could not set a typed shared text parameter.");
                tx.Commit();
            }
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "window"], DatasetContext = true, ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(23);
            await Assert.That(manifest.RootElement.GetProperty("coverage").GetProperty("byDerivation").EnumerateObject().Count()).IsEqualTo(0);
            var rows = File.ReadLines(Path.Combine(context, "objects.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            var survey = manifest.RootElement.GetProperty("coverage").GetProperty("sharedParameters");
            var recorded = rows.Sum(r => r.GetProperty("parameters").EnumerateArray()
                .Count(param => param.GetProperty("key").GetString()!.StartsWith("shared:", StringComparison.Ordinal)));
            await Assert.That(recorded).IsGreaterThan(0);
            await Assert.That(survey.GetProperty("recorded").GetInt32()).IsEqualTo(recorded);
            var row = rows.Single(item => item.GetProperty("revitUniqueId").GetString() == window.UniqueId);
            await Assert.That(row.GetProperty("origin").GetString()).IsEqualTo("element");
            var parameters = row.GetProperty("parameters").EnumerateArray().ToArray();
            var materialKey = "shared:" + definitions["ProbeMaterial"].GUID.ToString("D");
            var reference = parameters.Single(param => param.GetProperty("key").GetString() == materialKey);
            await Assert.That(reference.GetProperty("targetKind").GetString()).IsEqualTo("material");
            await Assert.That(reference.GetProperty("target").GetString()).IsEqualTo(
                doc.GetElement(window.get_Parameter(definitions["ProbeMaterial"].GUID).AsElementId()).UniqueId);
            var definitionInfo = manifest.RootElement.GetProperty("sharedDefinitions").GetProperty(materialKey);
            await Assert.That(definitionInfo.GetProperty("binding").GetString()).IsEqualTo("instance");
            var area = parameters.Single(p => p.GetProperty("key").GetString() == "HOST_AREA_COMPUTED");
            await Assert.That(area.GetProperty("kind").GetString()).IsEqualTo("area");
            await Assert.That(area.GetProperty("unit").GetString()).IsEqualTo("m2");
            RevitTestHelper.AssertClose(area.GetProperty("raw").GetDouble() * 0.09290304, area.GetProperty("value").GetDouble(), 1e-9);
            var volume = parameters.Single(p => p.GetProperty("key").GetString() == "HOST_VOLUME_COMPUTED");
            await Assert.That(volume.GetProperty("kind").GetString()).IsEqualTo("volume");
            RevitTestHelper.AssertClose(volume.GetProperty("raw").GetDouble() * 0.028316846592, volume.GetProperty("value").GetDouble(), 1e-9);
            foreach (var field in fields)
            {
                var expected = field.Name switch
                {
                    "ProbeCurrent" => "current", "ProbeFrequency" => "frequency",
                    "ProbeArea" => "area", "ProbeVolume" => "volume", "ProbeAngle" => "angle", "ProbeNumber" => "number",
                    "ProbeFlow" => "flow", "ProbeVelocity" => "velocity", "ProbePressure" => "pressure",
                    "ProbeFriction" => "friction", "ProbeRoughness" => "roughness", "ProbePower" => "power",
                    "ProbePowerDensity" => "powerDensity", "ProbeThermalResistance" => "thermalResistance",
                    "ProbeHeatTransferCoefficient" => "heatTransferCoefficient", "ProbeThermalMass" => "thermalMass",
                    "ProbeCoolingLoadDensity" => "coolingLoadDensity", "ProbeHeatingLoadDensity" => "heatingLoadDensity",
                    "ProbeAirflowDensity" => "airflowDensity", _ => "number",
                };
                var expectedUnit = expected switch
                {
                    "current" => "A", "frequency" => "Hz",
                    "area" => "m2", "volume" => "m3", "angle" => "rad", "number" => "1", "flow" => "m3/s",
                    "velocity" => "m/s", "pressure" => "Pa", "friction" => "Pa/m", "roughness" => "m", "power" => "W",
                    "powerDensity" => "W/m2", "thermalResistance" => "m2K/W", "heatTransferCoefficient" => "W/m2K",
                    "thermalMass" => "J/m2K", "coolingLoadDensity" => "W/m2", "heatingLoadDensity" => "W/m2", _ => "m3/s/m2",
                };
                var expectedValue = expected switch
                {
                    "area" => field.Raw * 0.09290304, "volume" => field.Raw * 0.028316846592,
                    "flow" => field.Raw * 0.028316846592, "velocity" => field.Raw * 0.3048,
                    "pressure" => field.Raw / 0.3048, "friction" => field.Raw / 0.09290304,
                    "roughness" => field.Raw * 0.3048, "power" => field.Raw * 0.09290304,
                    "airflowDensity" => field.Raw * 0.3048, _ => field.Raw,
                };
                var key = "shared:" + definitions[field.Name].GUID.ToString("D");
                var shared = parameters.Single(p => p.GetProperty("key").GetString() == key);
                await Assert.That(shared.GetProperty("owner").GetString()).IsEqualTo("instance");
                await Assert.That(shared.GetProperty("status").GetString()).IsEqualTo("present");
                await Assert.That(shared.GetProperty("kind").GetString()).IsEqualTo(expected);
                await Assert.That(shared.GetProperty("unit").GetString()).IsEqualTo(expectedUnit);
                RevitTestHelper.AssertClose(expectedValue, shared.GetProperty("value").GetDouble(), 1e-9);
            }
            var sharedText = parameters.Single(p => p.GetProperty("key").GetString() ==
                "shared:" + definitions["ProbeText"].GUID.ToString("D"));
            await Assert.That(sharedText.GetProperty("status").GetString()).IsEqualTo("present");
            await Assert.That(sharedText.GetProperty("kind").GetString()).IsEqualTo("text");
            await Assert.That(sharedText.GetProperty("unit").GetString()).IsEqualTo("text");
            await Assert.That(sharedText.GetProperty("raw").ValueKind).IsEqualTo(JsonValueKind.Null);
            await Assert.That(sharedText.GetProperty("value").GetString()).IsEqualTo("Controlled   Text");
        }
        finally
        {
            Application.SharedParametersFilename = previous;
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_ExpandsDerivedRowsAndReportsCoverage()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-context-v3-derived-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space", "slab", "opening", "stair", "door"], DatasetContext = true,
                ExportMesh = false, WriteIdsToModel = false,
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            var root = manifest.RootElement;
            var rows = File.ReadLines(Path.Combine(context, "objects.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            var coverage = root.GetProperty("coverage");
            await Assert.That(root.GetProperty("version").GetInt32()).IsEqualTo(23);
            await Assert.That(root.GetProperty("count").GetInt32()).IsEqualTo(rows.Length);
            await Assert.That(coverage.GetProperty("nativeRows").GetInt32() +
                coverage.GetProperty("derivedRows").GetInt32() + coverage.GetProperty("failedRows").GetInt32()).IsEqualTo(rows.Length);
            var expectedTables = new[] { "door", "level", "opening", "slab", "space", "stair", "stair_landing", "stair_run" };
            await Assert.That(root.GetProperty("tables").EnumerateArray().Select(t => t.GetString()).SequenceEqual(expectedTables)).IsTrue();
            var derived = rows.Where(r => r.GetProperty("origin").GetString() == "derived").ToArray();
            await Assert.That(derived.Length).IsEqualTo(coverage.GetProperty("derivedRows").GetInt32());
            var groups = derived.GroupBy(r => r.GetProperty("derivation").GetString()!).ToDictionary(g => g.Key, g => g.Count());
            var declared = coverage.GetProperty("byDerivation").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetInt32());
            await Assert.That(groups.Count).IsEqualTo(declared.Count);
            foreach (var (kind, count) in groups) await Assert.That(declared[kind]).IsEqualTo(count);
            await Assert.That(groups.GetValueOrDefault("slab-opening")).IsGreaterThan(0);
            await Assert.That(groups.GetValueOrDefault("stair-placement")).IsGreaterThan(0);
            var expectedDerivation = new Dictionary<string, string> {
                ["stair"] = "stair-placement", ["stair_run"] = "stair-placement", ["stair_landing"] = "stair-placement",
                ["opening"] = "slab-opening" };
            foreach (var row in derived)
            {
                var table = row.GetProperty("object").GetProperty("table").GetString()!;
                var uid = row.GetProperty("revitUniqueId").GetString()!;
                var parent = row.GetProperty("derivedFrom").GetString()!;
                await Assert.That(row.GetProperty("status").GetString()).IsEqualTo("observed");
                await Assert.That(row.GetProperty("derivation").GetString()).IsEqualTo(expectedDerivation[table]);
                await Assert.That(parent == uid).IsFalse();
                await Assert.That(row.TryGetProperty("parameters", out _)).IsFalse();
            }
            var stairIds = rows.Where(r => r.GetProperty("object").GetProperty("table").GetString() is "stair" or "stair_run" or "stair_landing")
                .Select(r => r.GetProperty("revitUniqueId").GetString()!).ToHashSet();
            await Assert.That(derived.All(r => stairIds.Contains(r.GetProperty("derivedFrom").GetString()!) ||
                r.GetProperty("object").GetProperty("table").GetString() == "opening")).IsTrue();
            var slabIds = rows.Where(r => r.GetProperty("object").GetProperty("table").GetString() == "slab")
                .Select(r => r.GetProperty("revitUniqueId").GetString()!).ToHashSet();
            await Assert.That(derived.Where(r => r.GetProperty("object").GetProperty("table").GetString() == "opening")
                .All(r => slabIds.Contains(r.GetProperty("derivedFrom").GetString()!))).IsTrue();
            var nativeRuns = rows.Where(r => r.GetProperty("origin").GetString() == "element" &&
                r.GetProperty("object").GetProperty("table").GetString() == "stair_run").ToArray();
            await Assert.That(nativeRuns.Length).IsGreaterThan(0);
            await Assert.That(nativeRuns.Any(r => r.GetProperty("relations").GetProperty("hostedBy").ValueKind == JsonValueKind.String)).IsTrue();
            var typedAreas = rows.Where(r => r.GetProperty("object").GetProperty("table").GetString() == "space" &&
                    r.GetProperty("origin").GetString() == "element")
                .SelectMany(r => r.GetProperty("parameters").EnumerateArray())
                .Where(p => p.GetProperty("key").GetString() == "ROOM_AREA" && p.GetProperty("status").GetString() == "present").ToArray();
            await Assert.That(typedAreas.Length).IsGreaterThan(0);
            foreach (var area in typedAreas)
            {
                await Assert.That(area.GetProperty("kind").GetString()).IsEqualTo("area");
                RevitTestHelper.AssertClose(area.GetProperty("raw").GetDouble() * 0.09290304, area.GetProperty("value").GetDouble(), 1e-9);
            }
            var spaceText = rows.Where(r => r.GetProperty("object").GetProperty("table").GetString() == "space" &&
                    r.GetProperty("origin").GetString() == "element")
                .SelectMany(r => r.GetProperty("parameters").EnumerateArray())
                .Where(p => p.TryGetProperty("kind", out var kind) && kind.GetString() == "text" && p.GetProperty("status").GetString() == "present").ToArray();
            await Assert.That(spaceText.Length).IsGreaterThan(0);
            await Assert.That(spaceText.Any(p => p.GetProperty("key").GetString() is "ROOM_FINISH_FLOOR" or "ROOM_FINISH_CEILING")).IsTrue();
            var doorText = rows.Where(r => r.GetProperty("object").GetProperty("table").GetString() == "door" &&
                    r.GetProperty("origin").GetString() == "element")
                .SelectMany(r => r.GetProperty("parameters").EnumerateArray())
                .Where(p => p.GetProperty("key").GetString() == "DOOR_FIRE_RATING" && p.GetProperty("owner").GetString() == "type").ToArray();
            await Assert.That(doorText.Any(p => p.GetProperty("status").GetString() == "present" &&
                p.GetProperty("kind").GetString() == "text" && p.GetProperty("unit").GetString() == "text" &&
                p.GetProperty("raw").ValueKind == JsonValueKind.Null && !string.IsNullOrWhiteSpace(p.GetProperty("value").GetString()))).IsTrue();
            var openingStats = coverage.GetProperty("tables").GetProperty("opening");
            await Assert.That(openingStats.GetProperty("examined").GetInt32()).IsGreaterThan(0);
            await Assert.That(openingStats.GetProperty("emitted").GetInt32()).IsGreaterThan(0);
            await Assert.That(openingStats.GetProperty("filtered").GetInt32() + openingStats.GetProperty("failed").GetInt32()).IsGreaterThan(0);
            var links = root.GetProperty("linkedInstances").EnumerateArray().ToArray();
            await Assert.That(links.Length).IsGreaterThan(0);
            await Assert.That(links.Any(link => link.GetProperty("isLoaded").GetBoolean())).IsTrue();
            foreach (var link in links.Where(link => link.TryGetProperty("transform", out _)))
                await Assert.That(link.GetProperty("transform").GetProperty("originM").GetArrayLength()).IsEqualTo(3);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_ReadsEngineeringQuantities()
    {
        var samples = new (string Model, string[] Tables, string Table, string[] Kinds)[]
        {
            ("HVAC", ["level", "duct", "mep_node", "terminal"], "duct", ["flow", "velocity", "pressure", "friction", "roughness"]),
            ("Plumbing", ["level", "pipe"], "pipe", ["flow", "velocity", "roughness"]),
        };
        var expectedUnits = new Dictionary<string, string> {
            ["flow"] = "m3/s", ["velocity"] = "m/s", ["pressure"] = "Pa", ["friction"] = "Pa/m", ["roughness"] = "m",
        };
        foreach (var (model, tables, table, kinds) in samples)
        {
            var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
                $"Revit {Application.VersionNumber}", "Samples", $"Snowdon Towers Sample {model}.rvt");
            var doc = Application.OpenDocumentFile(input);
            var directory = Directory.CreateTempSubdirectory("bimdown-context-quantities-");
            try
            {
                var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
                {
                    EnabledTables = [.. tables], DatasetContext = true, ExportMesh = false, WriteIdsToModel = false,
                }, directory.FullName);
                if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
                var context = Path.Combine(directory.FullName, "dataset_context");
                using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
                await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(23);
                var rows = File.ReadLines(Path.Combine(context, "objects.jsonl"))
                    .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
                var typed = rows.Where(row => row.GetProperty("object").GetProperty("table").GetString() == table &&
                        row.GetProperty("origin").GetString() == "element")
                    .SelectMany(row => row.GetProperty("parameters").EnumerateArray())
                    .Where(p => p.TryGetProperty("kind", out var kind) && expectedUnits.ContainsKey(kind.GetString()!)).ToArray();
                var nonzeroKinds = new HashSet<string>();
                foreach (var p in typed)
                {
                    var kind = p.GetProperty("kind").GetString()!;
                    await Assert.That(p.GetProperty("unit").GetString()).IsEqualTo(expectedUnits[kind]);
                    if (p.GetProperty("status").GetString() != "present") continue;
                    var raw = p.GetProperty("raw").GetDouble();
                    var value = p.GetProperty("value").GetDouble();
                    var expected = kind switch
                    {
                        "flow" => raw * 0.028316846592,
                        "velocity" or "roughness" => raw * 0.3048,
                        "pressure" => raw / 0.3048,
                        _ => raw / 0.09290304,
                    };
                    RevitTestHelper.AssertClose(expected, value, 1e-9 * Math.Max(1, Math.Abs(expected)), kind);
                    if (Math.Abs(raw) > 1e-12) nonzeroKinds.Add(kind);
                }
                await Assert.That(nonzeroKinds.SetEquals(kinds)).IsTrue();
                // Optional handoff for the CLI smoke test. Never overwrite an existing archive.
                if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                    ZipFile.CreateFromDirectory(directory.FullName, Path.ChangeExtension(zip, model + ".zip"));
            }
            finally
            {
                doc.Close(false);
                directory.Delete(true);
            }
        }
    }

    [Test]
    [Explicit]
    public Task DatasetContext_ExportsLinkedDocuments() => CheckLinkedDocuments("Architectural");

    [Test]
    [Explicit]
    public Task DatasetContext_ExportsLinkedRooms() => CheckLinkedDocuments("HVAC");

    async Task CheckLinkedDocuments(string model)
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", $"Snowdon Towers Sample {model}.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-linked-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space", "wall", "beam", "duct"], DatasetContext = true, DatasetLinks = true,
                ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(23);
            var loaded = manifest.RootElement.GetProperty("linkedInstances").EnumerateArray()
                .Where(l => l.GetProperty("isLoaded").ValueKind == JsonValueKind.True).ToArray();
            await Assert.That(loaded.Length).IsGreaterThan(0);
            var matched = 0;
            var gridHits = 0;
            var sliceHits = 0;
            foreach (var link in loaded)
            {
                var check = link.GetProperty("spatialCheck");
                await Assert.That(check.GetProperty("status").GetString()).IsEqualTo("observed");
                var placement = (RevitLinkInstance)doc.GetElement(link.GetProperty("revitUniqueId").GetString());
                var child = placement.GetLinkDocument();
                foreach (var grid in check.GetProperty("grids").EnumerateObject())
                {
                    var site = manifest.RootElement.GetProperty("spatialSites").GetProperty(grid.Name);
                    var samples = site.GetProperty("grid").GetProperty("samples");
                    if (grid.Value.GetArrayLength() != 9) throw new InvalidDataException("Grid size");
                    var sourceElement = doc.GetElement(grid.Name);
                    var inverse = placement.GetTotalTransform().Inverse;
                    for (int i = 0; i < 9; i++)
                    {
                        var xyz = samples[i].GetProperty("pointM");
                        var p = new XYZ(xyz[0].GetDouble(), xyz[1].GetDouble(), xyz[2].GetDouble()) / 0.3048;
                        var inside = sourceElement is Autodesk.Revit.DB.Architecture.Room r
                            ? r.IsPointInRoom(p) : ((Autodesk.Revit.DB.Mechanical.Space)sourceElement).IsPointInSpace(p);
                        if (inside != (grid.Value[i].ValueKind != JsonValueKind.Null))
                            throw new InvalidDataException("Source containment mismatch");
                        if (!inside || grid.Value[i].GetProperty("status").GetString() != "hit") continue;
                        var target = child.GetElement(grid.Value[i].GetProperty("targetId").GetString());
                        var q = inverse.OfPoint(p);
                        var hit = target is Autodesk.Revit.DB.Architecture.Room room
                            ? room.IsPointInRoom(q) : ((Autodesk.Revit.DB.Mechanical.Space)target).IsPointInSpace(q);
                        if (!hit) throw new InvalidDataException("Target containment mismatch");
                        gridHits++;
                        var slices = grid.Value[i].GetProperty("slices");
                        var z = ((LocationPoint)target.Location).Point.Z + 1 / 0.3048;
                        if (Math.Abs(q.Z - z) * 0.3048 <= 1e-6)
                        {
                            if (slices.GetProperty("status").GetString() != "same-height")
                                throw new InvalidDataException("Unexpected slice offset");
                            continue;
                        }
                        foreach (var (key, height) in new[] { ("midpoint", (q.Z + z) / 2), ("reference", z) })
                        {
                            var slice = slices.GetProperty(key);
                            var local = new XYZ(q.X, q.Y, height);
                            var parent = placement.GetTotalTransform().OfPoint(local);
                            bool Contains(Element e, XYZ point) => e is Autodesk.Revit.DB.Architecture.Room rm
                                ? rm.IsPointInRoom(point) : ((Autodesk.Revit.DB.Mechanical.Space)e).IsPointInSpace(point);
                            if (slice.GetProperty("sourceInside").GetBoolean() != Contains(sourceElement, parent) ||
                                slice.GetProperty("targetInside").GetBoolean() != Contains(target, local))
                                throw new InvalidDataException("Slice containment mismatch");
                            sliceHits++;
                        }
                    }
                }
                foreach (var probe in check.GetProperty("probes").EnumerateObject())
                {
                    if (probe.Value.GetProperty("status").GetString() != "hit") continue;
                    var source = manifest.RootElement.GetProperty("spatialSites").GetProperty(probe.Name);
                    var xyz = source.GetProperty("pointM");
                    var point = placement.GetTotalTransform().Inverse.OfPoint(
                        new XYZ(xyz[0].GetDouble(), xyz[1].GetDouble(), xyz[2].GetDouble()) / 0.3048);
                    var target = child.GetElement(probe.Value.GetProperty("targetId").GetString());
                    var inside = target is Autodesk.Revit.DB.Architecture.Room room
                        ? room.IsPointInRoom(point) : ((Autodesk.Revit.DB.Mechanical.Space)target).IsPointInSpace(point);
                    await Assert.That(inside).IsTrue();
                    var sourcePhase = doc.GetElement(source.GetProperty("phaseId").GetString());
                    var phaseMap = ((RevitLinkType)doc.GetElement(placement.GetTypeId())).GetPhaseMap();
                    await Assert.That(target.get_Parameter(BuiltInParameter.ROOM_PHASE).AsElementId().Value)
                        .IsEqualTo(phaseMap[sourcePhase.Id].Value);
                    if (model == "HVAC" ? target is Autodesk.Revit.DB.Architecture.Room
                        : target is Autodesk.Revit.DB.Mechanical.Space) matched++;
                }
                var content = link.GetProperty("content");
                await Assert.That(content.GetProperty("state").GetString()).IsEqualTo("exported");
                var folder = Path.Combine(context, "documents", content.GetProperty("documentId").GetString()!);
                var bytes = File.ReadAllBytes(Path.Combine(folder, "dataset_context", "manifest.json"));
                await Assert.That(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant())
                    .IsEqualTo(content.GetProperty("manifestSha256").GetString());
            }
            await Assert.That(matched).IsGreaterThan(0);
            await Assert.That(gridHits).IsGreaterThan(0);
            await Assert.That(sliceHits).IsGreaterThan(0);
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, zip);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_V7_ReadsThermalAndLoadDensities()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-context-v7-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space", "wall", "window", "door", "roof", "ceiling", "slab"],
                DatasetContext = true, ExportMesh = false, WriteIdsToModel = false,
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(23);
            var rows = File.ReadLines(Path.Combine(context, "objects.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            var bytes = File.ReadAllBytes(Path.Combine(context, "materials.json"));
            await Assert.That(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant())
                .IsEqualTo(manifest.RootElement.GetProperty("materialsSha256").GetString());
            using var catalog = JsonDocument.Parse(bytes);
            var assemblies = catalog.RootElement.GetProperty("assemblies").EnumerateObject()
                .Where(a => a.Value.GetProperty("status").GetString() == "observed").ToArray();
            await Assert.That(assemblies.Length).IsGreaterThan(0);
            foreach (var assembly in assemblies)
                foreach (var layer in assembly.Value.GetProperty("layers").EnumerateArray())
                    RevitTestHelper.AssertClose(layer.GetProperty("widthFeet").GetDouble() * 0.3048,
                        layer.GetProperty("widthM").GetDouble(), 1e-9);
            await Assert.That(catalog.RootElement.GetProperty("materials").EnumerateObject().Count()).IsGreaterThan(0);
            var expectedUnits = new Dictionary<string, string> {
                ["thermalResistance"] = "m2K/W", ["heatTransferCoefficient"] = "W/m2K", ["thermalMass"] = "J/m2K",
                ["coolingLoadDensity"] = "W/m2", ["heatingLoadDensity"] = "W/m2", ["airflowDensity"] = "m3/s/m2", ["number"] = "1",
            };
            var native = rows.Where(row => row.GetProperty("origin").GetString() == "element")
                .SelectMany(row => row.GetProperty("parameters").EnumerateArray())
                .Where(p => p.TryGetProperty("kind", out var kind) && expectedUnits.ContainsKey(kind.GetString()!)).ToArray();
            var nonzeroKinds = new HashSet<string>();
            var roomLoads = new HashSet<string>();
            foreach (var p in native)
            {
                var kind = p.GetProperty("kind").GetString()!;
                var key = p.GetProperty("key").GetString()!;
                if (kind == "number" && !key.StartsWith("ANALYTICAL_", StringComparison.Ordinal) && key != "ROOM_PLENUM_LIGHTING_PARAM" &&
                    !key.StartsWith("ROOM_", StringComparison.Ordinal)) continue;
                await Assert.That(p.GetProperty("unit").GetString()).IsEqualTo(expectedUnits[kind]);
                if (kind is "coolingLoadDensity" or "heatingLoadDensity" or "airflowDensity") roomLoads.Add(kind);
                var status = p.GetProperty("status").GetString()!;
                if (status is not ("present" or "unset" or "absent"))
                {
                    Console.WriteLine($"v7 non-observed value state: {kind} {key} -> {status}");
                    continue;
                }
                if (status != "present") continue;
                var raw = p.GetProperty("raw").GetDouble();
                var value = p.GetProperty("value").GetDouble();
                var expected = kind == "airflowDensity" ? raw * 0.3048 : raw;
                RevitTestHelper.AssertClose(expected, value, 1e-9 * Math.Max(1, Math.Abs(expected)), kind + ":" + key);
                if (Math.Abs(raw) > 1e-12) nonzeroKinds.Add(kind);
            }
            foreach (var kind in new[] { "thermalResistance", "heatTransferCoefficient", "thermalMass", "number" })
                await Assert.That(nonzeroKinds.Contains(kind)).IsTrue();
            // The sample may leave calculated room loads unset or zero, but every whitelisted entry must be exported with its kind.
            await Assert.That(roomLoads.SetEquals(["coolingLoadDensity", "heatingLoadDensity", "airflowDensity"])).IsTrue();
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, zip);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_ReadsNativeMetadata()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-context-v12-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space", "wall", "window", "door", "roof", "slab", "stair"],
                DatasetContext = true, ExportMesh = false, WriteIdsToModel = false,
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            await Assert.That(manifest.RootElement.GetProperty("version").GetInt32()).IsEqualTo(23);
            var rows = File.ReadLines(Path.Combine(context, "objects.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            var native = rows.Where(row => row.GetProperty("origin").GetString() == "element").ToArray();
            var derived = rows.Where(row => row.GetProperty("origin").GetString() == "derived").ToArray();
            await Assert.That(native.Length).IsGreaterThan(0);
            await Assert.That(derived.Length).IsGreaterThan(0);
            foreach (var row in derived) await Assert.That(row.TryGetProperty("lifecycle", out _)).IsFalse();
            foreach (var row in derived) await Assert.That(row.TryGetProperty("membership", out _)).IsFalse();
            int phases = 0, demolished = 0, options = 0, worksets = 0;
            var groupIds = new HashSet<string>();
            var assemblyIds = new HashSet<string>();
            var typeIds = new HashSet<string>();
            var familyKeys = new HashSet<string>();
            var roomIds = new HashSet<string>();
            var spaceIds = new HashSet<string>();
            foreach (var row in native.Where(row => row.GetProperty("status").GetString() == "observed"))
            {
                var instance = doc.GetElement(row.GetProperty("revitUniqueId").GetString()!)!;
                var lifecycle = row.GetProperty("lifecycle");
                foreach (var (field, expected) in new[] {
                    ("phaseCreated", instance.CreatedPhaseId), ("phaseDemolished", instance.DemolishedPhaseId) })
                {
                    var entry = lifecycle.GetProperty(field);
                    var status = entry.GetProperty("status").GetString()!;
                    if (status == "observed")
                    {
                        var phase = (Phase)doc.GetElement(entry.GetProperty("revitUniqueId").GetString()!)!;
                        await Assert.That(phase.Id.Value).IsEqualTo(expected.Value);
                        await Assert.That(phase.Name).IsEqualTo(entry.GetProperty("name").GetString());
                        if (field == "phaseCreated") phases++; else demolished++;
                    }
                    else
                    {
                        await Assert.That(status).IsEqualTo("none");
                        await Assert.That(expected == ElementId.InvalidElementId || expected == null).IsTrue();
                    }
                }
                var optionEntry = lifecycle.GetProperty("designOption");
                var optionStatus = optionEntry.GetProperty("status").GetString()!;
                if (optionStatus == "observed")
                {
                    var option = instance.DesignOption!;
                    await Assert.That(option.UniqueId).IsEqualTo(optionEntry.GetProperty("revitUniqueId").GetString());
                    await Assert.That(option.Name).IsEqualTo(optionEntry.GetProperty("name").GetString());
                    options++;
                }
                else await Assert.That(optionStatus is "none").IsTrue();
                var worksetEntry = lifecycle.GetProperty("workset");
                var worksetStatus = worksetEntry.GetProperty("status").GetString()!;
                if (!doc.IsWorkshared)
                    await Assert.That(worksetStatus).IsEqualTo("not-workshared");
                else if (worksetStatus == "observed")
                {
                    var id = instance.WorksetId;
                    await Assert.That(id.IntegerValue).IsEqualTo(worksetEntry.GetProperty("id").GetInt32());
                    var workset = doc.GetWorksetTable().GetWorkset(id)!;
                    await Assert.That(workset.Name).IsEqualTo(worksetEntry.GetProperty("name").GetString());
                    await Assert.That(workset.Kind.ToString()).IsEqualTo(worksetEntry.GetProperty("kind").GetString());
                    await Assert.That(workset.IsOpen).IsEqualTo(worksetEntry.GetProperty("isOpen").GetBoolean());
                    await Assert.That(workset.IsEditable).IsEqualTo(worksetEntry.GetProperty("isEditable").GetBoolean());
                    worksets++;
                }
                else await Assert.That(worksetStatus is "none").IsTrue();
                var membership = row.GetProperty("membership");
                var groupEntry = membership.GetProperty("group");
                var groupStatus = groupEntry.GetProperty("status").GetString()!;
                if (groupStatus == "observed")
                {
                    var group = (Group)doc.GetElement(groupEntry.GetProperty("revitUniqueId").GetString()!)!;
                    await Assert.That(group.UniqueId).IsEqualTo(groupEntry.GetProperty("revitUniqueId").GetString());
                    await Assert.That(group.Name).IsEqualTo(groupEntry.GetProperty("name").GetString());
                    await Assert.That(instance.GroupId.Value).IsEqualTo(group.Id.Value);
                    var members = manifest.RootElement.GetProperty("members").GetProperty(group.UniqueId);
                    await Assert.That(members.GetArrayLength()).IsEqualTo(group.GetMemberIds().Count);
                    await Assert.That(members.EnumerateArray().Any(m => m.GetString() == instance.UniqueId)).IsTrue();
                    groupIds.Add(group.UniqueId);
                }
                else await Assert.That(groupStatus is "none").IsTrue();
                var assemblyEntry = membership.GetProperty("assembly");
                var assemblyStatus = assemblyEntry.GetProperty("status").GetString()!;
                if (assemblyStatus == "observed")
                {
                    var assembly = (AssemblyInstance)doc.GetElement(assemblyEntry.GetProperty("revitUniqueId").GetString()!)!;
                    await Assert.That(assembly.Name).IsEqualTo(assemblyEntry.GetProperty("name").GetString());
                    await Assert.That(assembly.GetMemberIds().Count).IsEqualTo(assemblyEntry.GetProperty("memberCount").GetInt32());
                    await Assert.That(instance.AssemblyInstanceId.Value).IsEqualTo(assembly.Id.Value);
                    await Assert.That(manifest.RootElement.GetProperty("members").GetProperty(assembly.UniqueId)
                        .EnumerateArray().Any(m => m.GetString() == instance.UniqueId)).IsTrue();
                    assemblyIds.Add(assembly.UniqueId);
                }
                else await Assert.That(assemblyStatus is "none").IsTrue();
                var identity = row.GetProperty("typeIdentity");
                var identityStatus = identity.GetProperty("status").GetString()!;
                if (identityStatus == "observed")
                {
                    var typeUid = identity.GetProperty("revitUniqueId").GetString()!;
                    await Assert.That(typeUid).IsEqualTo(row.GetProperty("relations").GetProperty("instanceOf").GetString());
                    var elementType = (ElementType)doc.GetElement(typeUid)!;
                    await Assert.That(elementType.Name).IsEqualTo(identity.GetProperty("name").GetString());
                    typeIds.Add(typeUid);
                    var family = identity.GetProperty("family");
                    var familyStatus = family.GetProperty("status").GetString()!;
                    if (familyStatus == "observed")
                    {
                        var elementFamily = (Family)doc.GetElement(family.GetProperty("revitUniqueId").GetString()!)!;
                        await Assert.That(elementFamily.Name).IsEqualTo(family.GetProperty("name").GetString());
                        if (elementType is FamilySymbol symbol)
                            await Assert.That(symbol.Family.UniqueId).IsEqualTo(elementFamily.UniqueId);
                        familyKeys.Add("uid:" + elementFamily.UniqueId);
                    }
                    else if (familyStatus == "name-only")
                    {
                        await Assert.That(family.GetProperty("name").GetString()).IsEqualTo(elementType.FamilyName);
                        familyKeys.Add("name:" + elementType.FamilyName);
                    }
                    else await Assert.That(familyStatus is "none" or "extraction-failed").IsTrue();
                }
                else await Assert.That(identityStatus is "unavailable" or "extraction-failed").IsTrue();
                var containment = row.GetProperty("containment");
                if (containment.GetProperty("status").GetString() == "not-applicable")
                    await Assert.That(instance is FamilyInstance).IsFalse();
                else
                {
                    await Assert.That(containment.GetProperty("status").GetString()).IsEqualTo("evaluated");
                    var family = (FamilyInstance)instance;
                    var phase = doc.GetElement(family.CreatedPhaseId) as Phase;
                    var samples = containment.GetProperty("phases");
                    var ordered = doc.Phases.Cast<Phase>().ToArray();
                    await Assert.That(samples.GetArrayLength()).IsEqualTo(ordered.Length);
                    for (int i = 0; i < ordered.Length; i++)
                    {
                        var p = ordered[i];
                        var sample = samples[i];
                        await Assert.That(sample.GetProperty("phaseId").GetString()).IsEqualTo(p.UniqueId);
                        var state = family.GetPhaseStatus(p.Id);
                        if (state is ElementOnPhaseStatus.New or ElementOnPhaseStatus.Existing or ElementOnPhaseStatus.Temporary)
                        {
                            await Assert.That(sample.GetProperty("status").GetString()).IsEqualTo(state.ToString());
                            foreach (var (field, expectedTarget) in new (string, Element?)[] {
                                ("room", family.get_Room(p)), ("space", family.get_Space(p)),
                                ("fromRoom", family.get_FromRoom(p)), ("toRoom", family.get_ToRoom(p)) })
                            {
                                var actual = sample.GetProperty(field);
                                if (expectedTarget == null) await Assert.That(actual.GetProperty("status").GetString()).IsEqualTo("none");
                                else await Assert.That(actual.GetProperty("revitUniqueId").GetString()).IsEqualTo(expectedTarget.UniqueId);
                            }
                        }
                        else await Assert.That(sample.GetProperty("status").GetString()).IsEqualTo("not-applicable");
                    }
                    var phaseEntry = containment.GetProperty("phase");
                    if (phase == null)
                        await Assert.That(phaseEntry.GetProperty("status").GetString()).IsEqualTo("unavailable");
                    else
                    {
                        await Assert.That(phaseEntry.GetProperty("status").GetString()).IsEqualTo("observed");
                        await Assert.That(phaseEntry.GetProperty("revitUniqueId").GetString()).IsEqualTo(phase.UniqueId);
                        foreach (var (field, getter, isSpace) in new (string, Func<Element?>, bool)[] {
                            ("room", () => family.get_Room(phase), false), ("fromRoom", () => family.get_FromRoom(phase), false),
                            ("toRoom", () => family.get_ToRoom(phase), false), ("space", () => family.get_Space(phase), true) })
                        {
                            var entry = containment.GetProperty(field);
                            var status = entry.GetProperty("status").GetString()!;
                            Element? expected;
                            try { expected = getter(); } catch (Exception) { expected = null; }
                            if (status == "observed")
                            {
                                await Assert.That(expected).IsNotNull();
                                await Assert.That(expected!.UniqueId).IsEqualTo(entry.GetProperty("revitUniqueId").GetString());
                                await Assert.That(expected.Name).IsEqualTo(entry.GetProperty("name").GetString());
                                var check = entry.GetProperty("pointCheck");
                                if (check.GetProperty("status").GetString() == "observed")
                                {
                                    XYZ[] OffsetPoints()
                                    {
                                        var wall = (Wall)family.Host;
                                        var anchor = ((LocationPoint)family.Location).Point;
                                        var box = family.get_BoundingBox(null);
                                        var centre = new XYZ(anchor.X, anchor.Y, (box.Min.Z + box.Max.Z) / 2);
                                        var offset = wall.Orientation.Normalize() * (wall.Width / 2 +
                                            UnitUtils.ConvertToInternalUnits(100, UnitTypeId.Millimeters));
                                        return [centre + offset, centre - offset];
                                    }
                                    var points = check.GetProperty("source").GetString() switch
                                    {
                                        "wallOffset" => OffsetPoints(),
                                        "paired" => family.GetSpatialElementFromToCalculationPoints().ToArray(),
                                        "calculation" => new[] { family.GetSpatialElementCalculationPoint() },
                                        "insertion" => new[] { ((LocationPoint)family.Location).Point },
                                        _ => throw new InvalidDataException()
                                    };
                                    var samplesAtTarget = check.GetProperty("samples");
                                    await Assert.That(samplesAtTarget.GetArrayLength()).IsEqualTo(points.Length);
                                    for (int j = 0; j < points.Length; j++)
                                    {
                                        var xyz = samplesAtTarget[j].GetProperty("xyzFeet");
                                        var point = new XYZ(xyz[0].GetDouble(), xyz[1].GetDouble(), xyz[2].GetDouble());
                                        await Assert.That(point.IsAlmostEqualTo(points[j])).IsTrue();
                                        var inside = isSpace
                                            ? ((Autodesk.Revit.DB.Mechanical.Space)expected).IsPointInSpace(point)
                                            : ((Autodesk.Revit.DB.Architecture.Room)expected).IsPointInRoom(point);
                                        await Assert.That(samplesAtTarget[j].GetProperty("inside").GetBoolean()).IsEqualTo(inside);
                                    }
                                }
                                else await Assert.That(check.GetProperty("status").GetString()).IsEqualTo("unavailable");
                                var target = manifest.RootElement.GetProperty("spatialTargets").GetProperty(expected.UniqueId);
                                await Assert.That(target.GetProperty("kind").GetString()).IsEqualTo(isSpace ? "mep-space" : "room");
                                await Assert.That(target.GetProperty("name").GetString()).IsEqualTo(expected.Name);
                                (isSpace ? spaceIds : roomIds).Add(expected.UniqueId);
                            }
                            else if (status == "none") await Assert.That(expected).IsNull();
                            else await Assert.That(status).IsEqualTo("extraction-failed");
                        }
                    }
                }
            }
            Console.WriteLine($"v20 metadata: phases={phases}, demolished={demolished}, designOptions={options}, worksets={worksets}, groups={groupIds.Count}, assemblies={assemblyIds.Count}, types={typeIds.Count}, families={familyKeys.Count}, rooms={roomIds.Count}, spaces={spaceIds.Count}");
            await Assert.That(phases).IsGreaterThan(0);
            await Assert.That(typeIds.Count).IsGreaterThan(0);
            await Assert.That(familyKeys.Count).IsGreaterThan(0);
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, zip);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_VerifiesDoorPhases()
    {
        var input = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-door-phases-");
        try
        {
            var phases = doc.Phases.Cast<Phase>().ToArray();
            var symbol = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Doors)
                .OfClass(typeof(FamilyInstance)).Cast<FamilyInstance>().First(d => d.Host is Wall).Symbol;
            var level = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>().First();
            var origin = new XYZ(5000, 5000, level.ProjectElevation);
            var ids = new List<string>();
            using (var tx = new Transaction(doc, "Temporary phase fixtures"))
            {
                tx.Start();
                var wall = Wall.Create(doc, Line.CreateBound(origin, origin + XYZ.BasisX * 60), level.Id, false);
                wall.CreatedPhaseId = phases[0].Id;
                foreach (var x in new[] { 15, 45 })
                {
                    var door = doc.Create.NewFamilyInstance(origin + XYZ.BasisX * x, symbol, wall, level,
                        Autodesk.Revit.DB.Structure.StructuralType.NonStructural);
                    door.CreatedPhaseId = phases[0].Id;
                    door.DemolishedPhaseId = phases[x == 15 ? 2 : 0].Id;
                    ids.Add(door.UniqueId);
                }
                if (tx.Commit() != TransactionStatus.Committed) throw new InvalidOperationException("Door fixtures failed");
            }
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "wall", "door"], DatasetContext = true, ExportMesh = false, WriteIdsToModel = false,
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var rows = File.ReadLines(Path.Combine(directory.FullName, "dataset_context", "objects.jsonl"))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
            foreach (var uid in ids)
            {
                var row = rows.Single(r => r.GetProperty("revitUniqueId").GetString() == uid);
                var samples = row.GetProperty("containment").GetProperty("phases");
                var states = string.Join(",", samples.EnumerateArray().Select(p => p.GetProperty("status").GetString()));
                await Assert.That(states).IsEqualTo(uid == ids[0] ? "New,Existing,not-applicable" : "Temporary,not-applicable,not-applicable");
            }
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, zip);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task DatasetContext_VerifiesAssemblyAndWorkset()
    {
        var doc = RevitTestHelper.CreateTempDocument(Application);
        var directory = Directory.CreateTempSubdirectory("bimdown-assembly-");
        try
        {
            doc.EnableWorksharing("Test levels", "Test objects");
            Wall wall;
            AssemblyInstance assembly;
            using (var tx = new Transaction(doc, "Synthetic assembly"))
            {
                tx.Start();
                var level = Level.Create(doc, 10);
                wall = Wall.Create(doc, Line.CreateBound(new XYZ(0, 0, 10), new XYZ(12, 0, 10)), level.Id, false);
                doc.Regenerate();
                assembly = AssemblyInstance.Create(doc, new List<ElementId> { wall.Id }, wall.Category.Id);
                tx.Commit();
            }
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "wall", "structure_wall"], DatasetContext = true,
                ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var context = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(context, "manifest.json")));
            var row = File.ReadLines(Path.Combine(context, "objects.jsonl")).Select(line => JsonSerializer.Deserialize<JsonElement>(line))
                .Single(item => item.GetProperty("revitUniqueId").GetString() == wall.UniqueId);
            var workset = row.GetProperty("lifecycle").GetProperty("workset");
            await Assert.That(workset.GetProperty("status").GetString()).IsEqualTo("observed");
            await Assert.That(workset.GetProperty("id").GetInt32()).IsEqualTo(wall.WorksetId.IntegerValue);
            var owner = row.GetProperty("membership").GetProperty("assembly");
            await Assert.That(owner.GetProperty("revitUniqueId").GetString()).IsEqualTo(assembly.UniqueId);
            var members = manifest.RootElement.GetProperty("members").GetProperty(assembly.UniqueId);
            await Assert.That(members.EnumerateArray().Single().GetString()).IsEqualTo(wall.UniqueId);
            if (Environment.GetEnvironmentVariable("BIMDOWN_SAMPLE_CONTEXT_ZIP") is { Length: > 0 } zip)
                ZipFile.CreateFromDirectory(directory.FullName, zip);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    public async Task Supplement_PreservesWebRoomsAcrossRepeatedExports()
    {
        var doc = RevitTestHelper.CreateTempDocument(Application);
        var directory = Directory.CreateTempSubdirectory("bimdown-update-");
        try
        {
            var root = directory.CreateSubdirectory("project").FullName;
            var level = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>().OrderBy(l => l.Elevation).First();
            var settings = new ExportSettings { EnabledTables = ["level", "space"], WriteIdsToModel = false, ExportMesh = false };
            var (_, errors, _) = ExportPipeline.RunExport(doc, settings, root);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var scope = CsvReader.Read(Path.Combine(root, "_IdMap.csv")).Rows.Single(r => r["uuid"] == level.UniqueId)["id"]!;
            var floor = Directory.CreateDirectory(Path.Combine(root, scope)).FullName;
            var config = Path.Combine(root, "project-config.json");
            var assignments = $$"""{"version":1,"ruleSource":"test","nodes":[{"id":"101"}],"groups":[],"selections":[{"id":"r1","level":"{{scope}}","table":"space","elementId":"sp-1","owner":"101"}]}""";
            File.WriteAllText(config, assignments);
            File.WriteAllText(Path.Combine(floor, "space.csv"), "id,name,x,y,unit_id\nsp-1,\"F1,room1\",1,2,101\n");
            File.WriteAllText(Path.Combine(floor, "space.geojson"),
                """{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"id":"sp-1","boundary_basis":"wall-centerline"},"geometry":{"type":"Polygon","coordinates":[[[0,0],[1,0],[0,1],[0,0]]]}}]}""");
            using (var tx = new Transaction(doc, "New Revit room"))
            {
                tx.Start();
                var planType = new FilteredElementCollector(doc).OfClass(typeof(ViewFamilyType)).Cast<ViewFamilyType>()
                    .First(type => type.ViewFamily == ViewFamily.FloorPlan);
                var view = ViewPlan.Create(doc, planType.Id, level.Id);
                var sketch = SketchPlane.Create(doc, Plane.CreateByNormalAndOrigin(XYZ.BasisZ, new XYZ(0, 0, level.Elevation)));
                doc.Create.NewRoomBoundaryLines(sketch, Rectangle(0, 0, 10, 10, level.Elevation), view);
                doc.Regenerate();
                doc.Create.NewRoom(level, new UV(1, 1));
                tx.Commit();
            }
            for (var i = 0; i < 2; i++)
            {
                var update = new SupplementExport(root);
                settings.Supplement = update;
                var fresh = directory.CreateSubdirectory($"fresh-{i}").FullName;
                var (_, warnings, _) = ExportPipeline.RunExport(doc, settings, fresh);
                if (warnings.Count > 0) throw new InvalidOperationException(string.Join("\n", warnings));
                var spaces = Path.Combine(fresh, scope, "space.csv");
                if (!File.Exists(spaces) || !File.ReadAllText(spaces).Contains("sp-2"))
                    throw new InvalidDataException($"Round {i}, {scope}: " + File.ReadAllText(Path.Combine(fresh, "_IdMap.csv")));
                var backup = update.Publish(fresh);
                await Assert.That(File.ReadAllText(Path.Combine(backup, "project-config.json"))).IsEqualTo(assignments);
                await Assert.That(File.ReadAllText(config)).IsEqualTo(assignments);
                var rows = CsvReader.Read(Path.Combine(floor, "space.csv")).Rows;
                await Assert.That(rows.Count).IsEqualTo(2);
                await Assert.That(rows.Single(row => row["id"] == "sp-1")["unit_id"]).IsEqualTo("101");
                await Assert.That(rows.Single(row => row["id"] == "sp-1")["name"]).IsEqualTo("F1,room1");
                await Assert.That(rows.Single(row => row["id"] == "sp-2")["unit_id"]).IsNull();
                await Assert.That(File.ReadAllText(Path.Combine(floor, "space.geojson"))).Contains("wall-centerline");
            }
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    public async Task Supplement_ProtectsEntranceAndDetectsConcurrentSave()
    {
        var directory = Directory.CreateTempSubdirectory("bimdown-merge-");
        try
        {
            string Project(string folder, string width)
            {
                var path = directory.CreateSubdirectory(folder).FullName;
                Directory.CreateDirectory(Path.Combine(path, "global"));
                Directory.CreateDirectory(Path.Combine(path, "lv-1"));
                File.WriteAllText(Path.Combine(path, "project_metadata.json"), """{"source":"Revit 2026","units":"m"}""");
                File.WriteAllText(Path.Combine(path, "_IdMap.csv"), "id,uuid,directory\nlv-1,L,global\nd-1,D,lv-1\n");
                File.WriteAllText(Path.Combine(path, "global", "level.csv"), "id,name\nlv-1,F1\n");
                File.WriteAllText(Path.Combine(path, "lv-1", "door.csv"), $"id,width\nd-1,{width}\n");
                return path;
            }
            var root = Project("root", "1");
            SupplementExport.SaveBaseline(root);
            var door = Path.Combine(root, "lv-1", "door.csv");
            File.WriteAllText(Path.Combine(root, "engineering_evidence.json"),
                """{"modelRevision":"old","measurements":[{"confirmed":true}]}""");
            File.WriteAllText(door, "id,width,is_unit_entrance\nd-1,1,true\n");
            var fresh = Project("fresh", "1.2");
            File.WriteAllText(Path.Combine(fresh, "engineering_evidence.json"),
                """{"modelRevision":"new","measurements":[]}""");
            new SupplementExport(root).Publish(fresh);
            var archive = Directory.GetFiles(Path.Combine(root, "review-history")).Single();
            await Assert.That(File.ReadAllText(archive)).Contains("confirmed");
            await Assert.That(File.ReadAllText(Path.Combine(root, "engineering_evidence.json"))).DoesNotContain("confirmed");
            var row = CsvReader.Read(door).Rows.Single();
            await Assert.That(row["width"]).IsEqualTo("1.2");
            await Assert.That(row["is_unit_entrance"]).IsEqualTo("true");
            var pending = new SupplementExport(root);
            File.WriteAllText(door, "id,width,is_unit_entrance\nd-1,1.2,false\n");
            var blocked = false;
            try { pending.Publish(Project("next", "1.3")); }
            catch (IOException) { blocked = true; }
            await Assert.That(blocked).IsTrue();
            await Assert.That(CsvReader.Read(door).Rows.Single()["is_unit_entrance"]).IsEqualTo("false");
        }
        finally { directory.Delete(true); }
    }

    [Test]
    public async Task Supplement_ChecksProjectAndScopesAndPreservesEdits()
    {
        var directory = Directory.CreateTempSubdirectory("bimdown-scopes-");
        try
        {
            string Project(string name, string title)
            {
                var folder = directory.CreateSubdirectory(name);
                File.WriteAllText(Path.Combine(folder.FullName, "project_metadata.json"),
                    $$"""{"project_name":"{{title}}","source":"Revit 2026","units":"m"}""");
                File.WriteAllText(Path.Combine(folder.FullName, "_IdMap.csv"),
                    "id,uuid,directory\nlv-1,L1,global\nlv-2,L2,global\nsp-1,A,lv-1\nsp-1,B,lv-2\n");
                File.WriteAllText(Path.Combine(folder.CreateSubdirectory("global").FullName, "level.csv"),
                    "id,name\nlv-1,F1\nlv-2,F2\n");
                foreach (var level in new[] { "lv-1", "lv-2" })
                    File.WriteAllText(Path.Combine(folder.CreateSubdirectory(level).FullName, "space.csv"),
                        $"id,name,x\nsp-1,{name},1\n");
                return folder.FullName;
            }
            var root = Project("original", "12");
            SupplementExport.SaveBaseline(root);
            var first = Path.Combine(root, "lv-1", "space.csv");
            File.WriteAllText(first, "id,name,x\nsp-1,\"Web, room\n101\",1\n");
            var update = new SupplementExport(root);
            var refused = false;
            try { update.Publish(Project("wrong", "34")); }
            catch (InvalidDataException) { refused = true; }
            await Assert.That(refused).IsTrue();
            var generator = new ShortIdGenerator();
            update.Seed(generator);
            await Assert.That(generator.Resolve("A")).IsNull();
            await Assert.That(generator.GetOrAssign("space", "A", "lv-1")).IsEqualTo("sp-1");
            await Assert.That(generator.GetOrAssign("space", "B", "lv-2")).IsEqualTo("sp-1");
            foreach (var phase in new[] { "update1", "update2" })
            {
                new SupplementExport(root).Publish(Project(phase, "12"));
                await Assert.That(CsvReader.Read(first).Rows.Single()["name"]).IsEqualTo("Web, room\n101");
                await Assert.That(CsvReader.Read(Path.Combine(root, "lv-2", "space.csv")).Rows.Single()["name"]).IsEqualTo(phase);
            }
        }
        finally { directory.Delete(true); }
    }

    [Test]
    [Explicit]
    public async Task Export_WindowSillSampleKeepsZeroAndWalkableSurfaceBasis()
    {
        var input = Environment.GetEnvironmentVariable("BIMDOWN_EXPORT_TEST_MODEL") ??
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
                $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Facades.rvt");
        var doc = Application.OpenDocumentFile(input);
        var directory = Directory.CreateTempSubdirectory("bimdown-window-sill-");
        var previousParameters = Application.SharedParametersFilename;
        try
        {
            var windows = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Windows)
                .OfClass(typeof(FamilyInstance)).Cast<FamilyInstance>().Take(2).ToArray();
            var parameterFile = Path.Combine(directory.FullName, "shared-parameters.txt");
            File.WriteAllText(parameterFile, "");
            Application.SharedParametersFilename = parameterFile;
            var group = Application.OpenSharedParameterFile().Groups.Create("Window sill test");
            using (var tx = new Transaction(doc, "Set unsaved window sill evidence"))
            {
                tx.Start();
                var definitions = new[]
                {
                    ("BIMDown_WindowSillClearHeight", SpecTypeId.Length),
                    ("BIMDown_WindowSillBasis", SpecTypeId.String.Text),
                    ("BIMDown_WindowSillLocation", SpecTypeId.String.Text),
                    ("BIMDown_WindowSillSource", SpecTypeId.String.Text)
                }.Select(field =>
                {
                    using var options = new ExternalDefinitionCreationOptions(field.Item1, field.Item2);
                    var definition = (ExternalDefinition)group.Definitions.Create(options);
                    var categories = Application.Create.NewCategorySet();
                    categories.Insert(doc.Settings.Categories.get_Item(BuiltInCategory.OST_Windows));
                    if (!doc.ParameterBindings.Insert(definition, Application.Create.NewInstanceBinding(categories), GroupTypeId.IdentityData))
                        throw new InvalidOperationException("Could not bind a test shared parameter.");
                    return definition;
                }).ToArray();
                doc.Regenerate();
                var window = windows[0];
                if (!window.get_Parameter(definitions[0].GUID).Set(0d) ||
                    !window.get_Parameter(definitions[1].GUID).Set("walkable-surface") ||
                    !window.get_Parameter(definitions[2].GUID).Set("W-A01") ||
                    !window.get_Parameter(definitions[3].GUID).Set("Unsaved test measurement"))
                    throw new InvalidOperationException("Could not set the test sill parameters.");
                tx.Commit();
            }
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "window"], ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "engineering_evidence.json")));
            var root = evidence.RootElement;
            JsonElement Sample(FamilyInstance window) => root.GetProperty("observations").EnumerateArray()
                .Single(row => row.GetProperty("revitUniqueId").GetString() == window.UniqueId)
                .GetProperty("modelFacts").GetProperty("windowSillClearanceSample");
            var sample = Sample(windows[0]);
            await Assert.That(sample.GetProperty("status").GetString()).IsEqualTo("unreviewed");
            await Assert.That(sample.GetProperty("heightM").GetDouble()).IsEqualTo(0d);
            await Assert.That(sample.GetProperty("measurementBasis").GetString()).IsEqualTo("walkable-surface");
            await Assert.That(sample.GetProperty("measurementLocation").GetString()).IsEqualTo("W-A01");
            await Assert.That(sample.GetProperty("sourceReference").GetString()).IsEqualTo("Unsaved test measurement");
            await Assert.That(Sample(windows[1]).GetProperty("status").GetString()).IsEqualTo("missing-or-unusable-parameters");
            await Assert.That(root.GetProperty("measurements").GetArrayLength()).IsEqualTo(0);
        }
        finally
        {
            Application.SharedParametersFilename = previousParameters;
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task Export_StructuralSlabSamplesShareARevitMeasurementPoint()
    {
        var workspace = Environment.GetEnvironmentVariable("BIMDOWN_SLAB_SAMPLE_WORKSPACE");
        var temporary = workspace is null ? Directory.CreateTempSubdirectory("bimdown-slab-samples-") : null;
        var inputs = workspace is null
            ? new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
                $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Structural.rvt") }
            : Directory.GetFiles(workspace, "source-*.rvt");
        await Assert.That(inputs.Length).IsGreaterThanOrEqualTo(1);
        try
        {
            foreach (var input in inputs)
            {
                var output = Path.Combine(workspace ?? temporary!.FullName, Path.GetFileNameWithoutExtension(input));
                Directory.CreateDirectory(output);
                var doc = Application.OpenDocumentFile(input);
                try
                {
                    var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
                    {
                        EnabledTables = ["level", "structure_slab"], ExportMesh = false, WriteIdsToModel = false
                    }, output);
                    if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
                    using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, "engineering_evidence.json")));
                    var root = evidence.RootElement;
                    await Assert.That(root.GetProperty("measurements").GetArrayLength()).IsEqualTo(0);
                    await Assert.That(root.GetProperty("applicability").GetArrayLength()).IsEqualTo(0);
                    var samples = 0;
                    foreach (var observation in root.GetProperty("observations").EnumerateArray())
                    {
                        if (observation.GetProperty("object").GetProperty("table").GetString() != "structure_slab") continue;
                        var quantities = observation.GetProperty("qto");
                        var native = doc.GetElement(observation.GetProperty("revitUniqueId").GetString());
                        RevitTestHelper.AssertClose(UnitConverter.Volume(native.get_Parameter(BuiltInParameter.HOST_VOLUME_COMPUTED).AsDouble()),
                            quantities.GetProperty("volume").GetProperty("value").GetDouble());
                        RevitTestHelper.AssertClose(UnitConverter.Area(native.get_Parameter(BuiltInParameter.HOST_AREA_COMPUTED).AsDouble()),
                            quantities.GetProperty("area").GetProperty("value").GetDouble());
                        var sample = observation.GetProperty("modelFacts").GetProperty("structuralThicknessSample");
                        if (sample.GetProperty("status").GetString() != "unreviewed") continue;
                        var floor = (Floor)doc.GetElement(observation.GetProperty("revitUniqueId").GetString());
                        using var top = (PlanarFace)floor.GetGeometryObjectFromReference(HostObjectUtils.GetTopFaces(floor).Single());
                        using var bottom = (PlanarFace)floor.GetGeometryObjectFromReference(HostObjectUtils.GetBottomFaces(floor).Single());
                        var xy = sample.GetProperty("pointXYM");
                        var x = UnitConverter.LengthToFeet(xy[0].GetDouble());
                        var y = UnitConverter.LengthToFeet(xy[1].GetDouble());
                        CheckPoint(top, "upperM");
                        CheckPoint(bottom, "lowerM");
                        samples++;

                        void CheckPoint(PlanarFace face, string field)
                        {
                            var point = new XYZ(x, y, UnitConverter.LengthToFeet(sample.GetProperty(field).GetDouble()));
                            using var projected = face.Project(point) ?? throw new InvalidOperationException("Sample is outside its Revit face.");
                            RevitTestHelper.AssertClose(0, projected.XYZPoint.DistanceTo(point));
                            if (!face.IsInside(projected.UVPoint))
                                throw new InvalidOperationException("Sample is outside the trimmed Revit face.");
                        }
                    }
                    await Assert.That(samples).IsGreaterThanOrEqualTo(1);
                    Console.WriteLine($"{Path.GetFileName(input)}: {samples} matching same-point structural slab samples.");
                }
                finally
                {
                    doc.Close(false);
                }
            }
        }
        finally
        {
            temporary?.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task Export_DoorFireProtectionAndScopedRoomsMatchRevit()
    {
        var model = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt");
        var doc = Application.OpenDocumentFile(model);
        var directory = Directory.CreateTempSubdirectory("bimdown-door-evidence-");
        var savedSharedParameters = Application.SharedParametersFilename;
        try
        {
            var doors = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Doors)
                .OfClass(typeof(FamilyInstance)).Cast<FamilyInstance>().ToArray();
            var rated = doors.First(door => door.Symbol.get_Parameter(BuiltInParameter.FIRE_RATING) is
                { IsReadOnly: false, StorageType: StorageType.String });
            var other = doors.First(door => door.Id != rated.Id);
            const string rating = "Test rating designation";
            const string closingName = "BIMDown_DoorSelfClosing";
            var sharedFile = Path.Combine(directory.FullName, "shared-parameters.txt");
            File.WriteAllText(sharedFile, "");
            Application.SharedParametersFilename = sharedFile;
            var group = Application.OpenSharedParameterFile().Groups.Create("BIMDown test");
            using var options = new ExternalDefinitionCreationOptions(closingName, SpecTypeId.Boolean.YesNo);
            var definition = (ExternalDefinition)group.Definitions.Create(options);
            var measuredWidth = AddDefinition("BIMDown_DoorEffectiveClearWidth", SpecTypeId.Length);
            var openingAngle = AddDefinition("BIMDown_DoorMeasuredOpeningAngle", SpecTypeId.Angle);
            var measurementLine = AddDefinition("BIMDown_DoorClearWidthLine", SpecTypeId.String.Text);
            var measurementSource = AddDefinition("BIMDown_DoorClearWidthSource", SpecTypeId.String.Text);
            ExternalDefinition AddDefinition(string name, ForgeTypeId spec)
            {
                using var definitionOptions = new ExternalDefinitionCreationOptions(name, spec);
                return (ExternalDefinition)group.Definitions.Create(definitionOptions);
            }
            using (var tx = new Transaction(doc, "Set unsaved door evidence for export testing"))
            {
                tx.Start();
                var categories = Application.Create.NewCategorySet();
                categories.Insert(doc.Settings.Categories.get_Item(BuiltInCategory.OST_Doors));
                foreach (var field in new[] { definition, measuredWidth, openingAngle, measurementLine, measurementSource })
                    if (!doc.ParameterBindings.Insert(field, Application.Create.NewInstanceBinding(categories), GroupTypeId.IdentityData))
                        throw new InvalidOperationException("Could not bind the test shared parameter.");
                doc.Regenerate();
                if (!rated.Symbol.get_Parameter(BuiltInParameter.FIRE_RATING).Set(rating) ||
                    !rated.get_Parameter(definition.GUID).Set(1) || !other.get_Parameter(definition.GUID).Set(0) ||
                    !rated.get_Parameter(measuredWidth.GUID).Set(UnitUtils.ConvertToInternalUnits(0.865, UnitTypeId.Meters)) ||
                    !rated.get_Parameter(openingAngle.GUID).Set(UnitUtils.ConvertToInternalUnits(90, UnitTypeId.Degrees)) ||
                    !rated.get_Parameter(measurementLine.GUID).Set("A-01") ||
                    !rated.get_Parameter(measurementSource.GUID).Set("Unsaved test measurement"))
                    throw new InvalidOperationException("Could not set the door test values.");
                tx.Commit();
            }

            var observations = Export(["level", "space", "door"], "with-rooms");
            var exportedRooms = observations.Where(item => item.GetProperty("object").GetProperty("table").GetString() == "space")
                .ToLookup(item => item.GetProperty("revitUniqueId").GetString(), item => item.GetProperty("object"));
            var exportedDoors = observations.Where(item => item.GetProperty("object").GetProperty("table").GetString() == "door")
                .ToDictionary(item => item.GetProperty("revitUniqueId").GetString()!, item => item.GetProperty("modelFacts"));
            var protection = exportedDoors[rated.UniqueId].GetProperty("doorFireProtection");
            var typeRating = protection.GetProperty("fireRating").GetProperty("type");
            await Assert.That(typeRating.GetProperty("value").GetString()).IsEqualTo(rating);
            await Assert.That(typeRating.GetProperty("ownerRevitUniqueId").GetString()).IsEqualTo(rated.Symbol.UniqueId);
            await Assert.That(protection.GetProperty("selfClosing").GetProperty("instance").GetProperty("value").GetBoolean()).IsTrue();
            await Assert.That(protection.GetProperty("selfClosing").GetProperty("type").GetProperty("status").GetString()).IsEqualTo("missing");
            var explicitFalse = exportedDoors[other.UniqueId].GetProperty("doorFireProtection")
                .GetProperty("selfClosing").GetProperty("instance");
            await Assert.That(explicitFalse.GetProperty("status").GetString()).IsEqualTo("observed");
            await Assert.That(explicitFalse.GetProperty("value").GetBoolean()).IsFalse();
            var widthSample = exportedDoors[rated.UniqueId].GetProperty("doorClearWidthSample");
            await Assert.That(widthSample.GetProperty("status").GetString()).IsEqualTo("unreviewed");
            RevitTestHelper.AssertClose(0.865, widthSample.GetProperty("widthM").GetDouble());
            RevitTestHelper.AssertClose(90, widthSample.GetProperty("openingAngleDeg").GetDouble());
            await Assert.That(widthSample.GetProperty("measurementLine").GetString()).IsEqualTo("A-01");
            await Assert.That(widthSample.GetProperty("sourceReference").GetString()).IsEqualTo("Unsaved test measurement");
            await Assert.That(exportedDoors[other.UniqueId].GetProperty("doorClearWidthSample")
                .GetProperty("status").GetString()).IsEqualTo("missing-or-unusable-parameters");

            var boundSides = 0;
            foreach (var (uid, facts) in exportedDoors)
            {
                var door = (FamilyInstance)doc.GetElement(uid);
                var relations = facts.GetProperty("doorRoomRelation").GetProperty("phases");
                var expectedPhases = doc.Phases.Cast<Phase>().Where(phase => door.GetPhaseStatus(phase.Id)
                    is ElementOnPhaseStatus.New or ElementOnPhaseStatus.Existing or ElementOnPhaseStatus.Temporary).ToArray();
                await Assert.That(relations.GetArrayLength()).IsEqualTo(expectedPhases.Length);
                for (var index = 0; index < expectedPhases.Length; index++)
                {
                    var phase = expectedPhases[index];
                    var relation = relations[index];
                    await Assert.That(relation.GetProperty("phaseRevitUniqueId").GetString()).IsEqualTo(phase.UniqueId);
                    await AssertSide(relation.GetProperty("from"), door.get_FromRoom(phase));
                    await AssertSide(relation.GetProperty("to"), door.get_ToRoom(phase));
                }
            }
            await Assert.That(boundSides > 0).IsTrue();

            var withoutRooms = Export(["level", "door"], "without-rooms");
            var unboundSides = withoutRooms.Where(item => item.GetProperty("object").GetProperty("table").GetString() == "door")
                .SelectMany(item => item.GetProperty("modelFacts").GetProperty("doorRoomRelation").GetProperty("phases").EnumerateArray())
                .SelectMany(phase => new[] { phase.GetProperty("from"), phase.GetProperty("to") })
                .Where(side => side.GetProperty("status").GetString() == "not-exported").ToArray();
            await Assert.That(unboundSides.All(side => side.GetProperty("object").ValueKind == JsonValueKind.Null)).IsTrue();
            await Assert.That(unboundSides.Count(side => exportedRooms.Contains(
                side.GetProperty("revitUniqueId").GetString())) >= boundSides).IsTrue();

            JsonElement[] Export(HashSet<string> tables, string subdirectory)
            {
                var output = Directory.CreateDirectory(Path.Combine(directory.FullName, subdirectory)).FullName;
                var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
                {
                    EnabledTables = tables, ExportMesh = false, WriteIdsToModel = false
                }, output);
                if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
                using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, "engineering_evidence.json")));
                return evidence.RootElement.GetProperty("observations").EnumerateArray().Select(item => item.Clone()).ToArray();
            }

            async Task AssertSide(JsonElement side, Room? room)
            {
                if (room is null)
                {
                    await Assert.That(side.GetProperty("status").GetString()).IsEqualTo("no-room");
                    return;
                }
                await Assert.That(side.GetProperty("revitUniqueId").GetString()).IsEqualTo(room.UniqueId);
                var refs = exportedRooms[room.UniqueId].ToArray();
                if (refs.Length != 1 || refs[0].GetProperty("scope").GetString() == "global") return;
                await Assert.That(side.GetProperty("status").GetString()).IsEqualTo("bound");
                var reference = side.GetProperty("object");
                foreach (var key in new[] { "scope", "table", "id" })
                    await Assert.That(reference.GetProperty(key).GetString()).IsEqualTo(refs[0].GetProperty(key).GetString());
                boundSides++;
            }
        }
        finally
        {
            Application.SharedParametersFilename = savedSharedParameters;
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task Export_StructuralCoverMatchesRevitFaceSettings()
    {
        var model = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk",
            $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Structural.rvt");
        var doc = Application.OpenDocumentFile(model);
        var directory = Directory.CreateTempSubdirectory("bimdown-structural-cover-");
        try
        {
            using (var tx = new Transaction(doc, "Add a beam to the unsaved export test model"))
            {
                tx.Start();
                RevitTestHelper.EnsureFamilyLoaded(doc, Application, BuiltInCategory.OST_StructuralFraming);
                var symbol = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_StructuralFraming)
                    .OfClass(typeof(FamilySymbol)).Cast<FamilySymbol>().First();
                var level = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>()
                    .OrderBy(level => level.Elevation).First();
                if (!symbol.IsActive) symbol.Activate();
                var line = Line.CreateBound(new XYZ(1000, 0, level.Elevation), new XYZ(1012, 0, level.Elevation));
                doc.Create.NewFamilyInstance(line, symbol, level, StructuralType.Beam);
                tx.Commit();
            }
            var tables = new[] { "structure_slab", "structure_wall", "structure_column", "beam" };
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", .. tables], ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "engineering_evidence.json")));
            var observations = evidence.RootElement.GetProperty("observations").EnumerateArray().ToArray();
            var observedFaces = 0;
            foreach (var table in tables)
            {
                var rows = observations.Where(row => row.GetProperty("object").GetProperty("table").GetString() == table).ToArray();
                if (rows.Length == 0) throw new InvalidOperationException($"Test model produced no exported records for {table}.");
                var faces = table == "structure_wall"
                    ? new[] { ("exterior", BuiltInParameter.CLEAR_COVER_EXTERIOR), ("interior", BuiltInParameter.CLEAR_COVER_INTERIOR) }
                    : new[] { ("top", BuiltInParameter.CLEAR_COVER_TOP), ("bottom", BuiltInParameter.CLEAR_COVER_BOTTOM) };
                foreach (var row in rows)
                {
                    var host = doc.GetElement(row.GetProperty("revitUniqueId").GetString()!)!;
                    var cover = row.GetProperty("modelFacts").GetProperty("reinforcementCover");
                    await Assert.That(cover.EnumerateObject().Count()).IsEqualTo(3);
                    foreach (var (face, parameterId) in faces.Append(("other", BuiltInParameter.CLEAR_COVER_OTHER)))
                    {
                        var setting = cover.GetProperty(face);
                        await Assert.That(setting.GetProperty("source").GetString()).IsEqualTo(parameterId.ToString());
                        var parameter = host.get_Parameter(parameterId);
                        if (parameter is not { HasValue: true, StorageType: StorageType.ElementId } ||
                            parameter.AsElementId() == ElementId.InvalidElementId)
                        {
                            await Assert.That(setting.GetProperty("status").GetString()).IsEqualTo("missing");
                            continue;
                        }
                        if (doc.GetElement(parameter.AsElementId()) is not RebarCoverType type)
                        {
                            await Assert.That(setting.GetProperty("status").GetString()).IsEqualTo("unresolved");
                            continue;
                        }
                        await Assert.That(setting.GetProperty("status").GetString()).IsEqualTo("observed");
                        await Assert.That(setting.GetProperty("coverTypeUniqueId").GetString()).IsEqualTo(type.UniqueId);
                        RevitTestHelper.AssertClose(Math.Round(UnitConverter.Length(type.CoverDistance) * 1000, 6),
                            setting.GetProperty("distanceMm").GetDouble());
                        observedFaces++;
                    }
                }
            }
            await Assert.That(observedFaces).IsGreaterThan(0);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    [Arguments(true)]
    [Arguments(false)]
    public async Task Export_BindsNativeStairRunsAndLandings(bool installedSample)
    {
        var input = installedSample ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Autodesk", $"Revit {Application.VersionNumber}", "Samples", "Snowdon Towers Sample Architectural.rvt")
            : Environment.GetEnvironmentVariable("BIMDOWN_EXPORT_TEST_MODEL")
                ?? throw new InvalidOperationException("Set BIMDOWN_EXPORT_TEST_MODEL to a local RVT copy.");
        var outputRoot = Environment.GetEnvironmentVariable("BIMDOWN_STAIR_EXPORT_TEST_ROOT")
            ?? throw new InvalidOperationException("Set BIMDOWN_STAIR_EXPORT_TEST_ROOT to a fresh directory.");
        var output = Path.Combine(outputRoot, installedSample ? "sample" : "project");
        if (Directory.Exists(output)) throw new InvalidOperationException("The output directory must be new.");
        Directory.CreateDirectory(output);
        var doc = Application.OpenDocumentFile(input);
        try
        {
            var stairs = new FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Stairs)
                .WhereElementIsNotElementType().OfType<Stairs>().ToArray();
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "stair"], ExportMesh = false, WriteIdsToModel = false,
            }, output);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, "engineering_evidence.json")));
            var root = evidence.RootElement;
            var allObservations = root.GetProperty("observations").EnumerateArray().ToArray();
            var derived = allObservations.Where(item => item.GetProperty("modelFacts") is { ValueKind: JsonValueKind.Object } facts &&
                facts.TryGetProperty("stairPlacementKind", out var placementKind) && placementKind.GetString() == "derived").ToArray();
            var observations = allObservations.Except(derived).ToDictionary(item => item.GetProperty("revitUniqueId").GetString()!);
            var csvRows = new Dictionary<(string Scope, string Table, string Id), Dictionary<string, string?>>();
            foreach (var table in new[] { "stair", "stair_run", "stair_landing" })
            foreach (var path in Directory.EnumerateFiles(output, $"{table}.csv", SearchOption.AllDirectories))
            foreach (var row in CsvReader.Read(path).Rows)
                csvRows.Add((Path.GetFileName(Path.GetDirectoryName(path))!, table, row["id"]!), row);

            foreach (var stair in stairs)
            {
                var parent = observations[stair.UniqueId];
                var scoped = parent.GetProperty("object");
                var scope = scoped.GetProperty("scope").GetString()!;
                var hostId = scoped.GetProperty("id").GetString();
                await Assert.That(parent.GetProperty("modelFacts").GetProperty("stairRole").GetString()).IsEqualTo("container");
                var parts = stair.GetStairsRuns().Select(id => (Id: id, Table: "stair_run", Role: "flight"))
                    .Concat(stair.GetStairsLandings().Select(id => (Id: id, Table: "stair_landing", Role: "landing")));
                foreach (var (id, table, role) in parts)
                {
                    var element = doc.GetElement(id);
                    var child = observations[element.UniqueId];
                    var childScope = child.GetProperty("object");
                    var shortId = childScope.GetProperty("id").GetString()!;
                    await Assert.That(childScope.GetProperty("scope").GetString()).IsEqualTo(scope);
                    await Assert.That(childScope.GetProperty("table").GetString()).IsEqualTo(table);
                    await Assert.That(csvRows[(scope, table, shortId)]["host_id"]).IsEqualTo(hostId);
                    var facts = child.GetProperty("modelFacts");
                    await Assert.That(facts.GetProperty("stairRole").GetString()).IsEqualTo(role);
                    await Assert.That(facts.GetProperty("hostRevitUniqueId").GetString()).IsEqualTo(stair.UniqueId);
                }
            }

            var nativeIdMap = CsvReader.Read(Path.Combine(output, "_IdMap.csv")).Rows
                .Select(row => (Scope: row["directory"], Id: row["id"])).ToHashSet();
            foreach (var placement in derived)
            {
                var original = observations[placement.GetProperty("revitUniqueId").GetString()!];
                var scope = placement.GetProperty("object").GetProperty("scope").GetString()!;
                var table = placement.GetProperty("object").GetProperty("table").GetString()!;
                var id = placement.GetProperty("object").GetProperty("id").GetString()!;
                var csvRow = csvRows[(scope, table, id)];
                var facts = placement.GetProperty("modelFacts");
                await Assert.That(scope == original.GetProperty("object").GetProperty("scope").GetString()).IsFalse();
                await Assert.That(nativeIdMap.Contains((scope, id))).IsFalse();
                if (table != "stair") await Assert.That(csvRows.ContainsKey((scope, "stair", csvRow["host_id"]!))).IsTrue();
                var level = (Level)doc.GetElement(facts.GetProperty("levelRevitUniqueId").GetString());
                var sourceLevel = (Level)doc.GetElement(facts.GetProperty("placementSourceLevelRevitUniqueId").GetString());
                RevitTestHelper.AssertClose(UnitConverter.Length(level.ProjectElevation - sourceLevel.ProjectElevation),
                    facts.GetProperty("verticalTranslationM").GetDouble());
            }

            var runFiles = Directory.GetFiles(output, "stair_run.geojson", SearchOption.AllDirectories);
            var landingFiles = Directory.GetFiles(output, "stair_landing.geojson", SearchOption.AllDirectories);
            if (installedSample)
            {
                await Assert.That(stairs.Length).IsGreaterThan(0);
                await Assert.That(runFiles.Length).IsGreaterThan(0);
                await Assert.That(landingFiles.Length).IsGreaterThan(0);
                await Assert.That(derived.Count(item => item.GetProperty("object").GetProperty("table").GetString() == "stair"))
                    .IsGreaterThan(0);
            }
            await Assert.That(root.GetProperty("measurements").GetArrayLength()).IsEqualTo(0);
            await Assert.That(root.GetProperty("applicability").GetArrayLength()).IsEqualTo(0);
            Console.WriteLine($"Native stairs: {stairs.Length}; run geometry layers: {runFiles.Length}; landing geometry layers: {landingFiles.Length}");
        }
        finally
        {
            doc.Close(false);
        }
    }

    [Test]
    public async Task Export_RecordsFloorTopBottomAndHoleInHostCoordinates()
    {
        var doc = RevitTestHelper.CreateTempDocument(Application);
        var directory = Directory.CreateTempSubdirectory("bimdown-surfaces-");
        try
        {
            var level = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>()
                .OrderBy(item => item.Elevation).First();
            string floorUid;
            using (var tx = new Transaction(doc, "Create offset floor with an opening"))
            {
                tx.Start();
                var floorType = new FilteredElementCollector(doc).OfClass(typeof(FloorType)).Cast<FloorType>()
                    .First(type => !type.IsFoundationSlab);
                var floor = Floor.Create(doc,
                    [CurveLoop.Create(Rectangle(0, 0, 12, 10, 0).Cast<Curve>().ToList()),
                        CurveLoop.Create(Rectangle(2, 2, 4, 4, 0).Cast<Curve>().ToList())],
                    floorType.Id, level.Id);
                floor.get_Parameter(BuiltInParameter.FLOOR_HEIGHTABOVELEVEL_PARAM).Set(2.0);
                floorUid = floor.UniqueId;
                tx.Commit();
            }
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "slab", "structure_slab"], ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "engineering_evidence.json")));
            var observation = evidence.RootElement.GetProperty("observations").EnumerateArray()
                .Single(item => item.GetProperty("revitUniqueId").GetString() == floorUid);
            var scoped = observation.GetProperty("object");
            var scope = scoped.GetProperty("scope").GetString();
            var table = scoped.GetProperty("table").GetString();
            await Assert.That(File.Exists(Path.Combine(directory.FullName, scope!, $"{table}.csv"))).IsTrue();
            var surfaces = observation.GetProperty("modelFacts").GetProperty("physicalSurfaces");
            await Assert.That(surfaces.GetProperty("status").GetString()).IsEqualTo("unreviewed");
            var top = surfaces.GetProperty("top").GetProperty("faces").EnumerateArray().Single();
            var bottom = surfaces.GetProperty("bottom").GetProperty("faces").EnumerateArray().Single();
            await Assert.That(top.GetProperty("kind").GetString()).IsEqualTo("horizontal");
            await Assert.That(top.GetProperty("loopsM").GetArrayLength()).IsEqualTo(2);
            RevitTestHelper.AssertClose(UnitConverter.Length(level.ProjectElevation + 2),
                top.GetProperty("horizontalElevationM").GetDouble());
            await Assert.That(bottom.GetProperty("horizontalElevationM").GetDouble())
                .IsLessThan(top.GetProperty("horizontalElevationM").GetDouble());
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    public async Task Export_RequestedLocalModel()
    {
        var input = Environment.GetEnvironmentVariable("BIMDOWN_EXPORT_TEST_MODEL")
            ?? throw new InvalidOperationException("Set BIMDOWN_EXPORT_TEST_MODEL to a local RVT copy.");
        var output = Environment.GetEnvironmentVariable("BIMDOWN_EXPORT_TEST_OUTPUT")
            ?? throw new InvalidOperationException("Set BIMDOWN_EXPORT_TEST_OUTPUT to a fresh directory.");
        if (Directory.Exists(output) || File.Exists(output))
            throw new InvalidOperationException("The output directory must be new.");
        Directory.CreateDirectory(output);
        var doc = Application.OpenDocumentFile(input);
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "wall", "structure_wall", "curtain_wall", "column", "structure_column", "room_separator", "space",
                    "slab", "structure_slab", "roof", "opening", "door", "window", "railing", "stair"],
                ExportMesh = false, WriteIdsToModel = false,
            }, output);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, "engineering_evidence.json")));
            var root = evidence.RootElement;
            var observations = root.GetProperty("observations").EnumerateArray().ToArray();
            await Assert.That(observations
                .Any(item => item.GetProperty("modelFacts").ValueKind == JsonValueKind.Object &&
                    item.GetProperty("modelFacts").TryGetProperty("physicalSurfaces", out var surfaces) &&
                    surfaces.GetProperty("top").GetProperty("faces").GetArrayLength() > 0)).IsTrue();
            var windows = observations.Where(item => item.GetProperty("object").GetProperty("table").GetString() == "window")
                .ToDictionary(item => (
                    Scope: item.GetProperty("object").GetProperty("scope").GetString(),
                    Id: item.GetProperty("object").GetProperty("id").GetString()));
            var csvWindows = Directory.EnumerateFiles(output, "window.csv", SearchOption.AllDirectories)
                .SelectMany(path => CsvReader.Read(path).Rows.Select(row => (Scope: Path.GetFileName(Path.GetDirectoryName(path)), Id: row["id"])))
                .ToArray();
            await Assert.That(csvWindows.Length).IsEqualTo(windows.Count);
            foreach (var key in csvWindows)
            {
                var observation = windows[key];
                var window = (FamilyInstance)doc.GetElement(observation.GetProperty("revitUniqueId").GetString());
                var facts = observation.GetProperty("modelFacts");
                await Assert.That(facts.GetProperty("hostRevitUniqueId").GetString()).IsEqualTo(window.Host?.UniqueId);
                await Assert.That(facts.GetProperty("levelRevitUniqueId").GetString())
                    .IsEqualTo((doc.GetElement(window.LevelId) as Level)?.UniqueId);
                var placement = facts.GetProperty("windowPlacement");
                await Assert.That(placement.GetProperty("status").GetString()).IsEqualTo("unreviewed");
                AssertPlacement(placement.GetProperty("sillParameterM"), window.get_Parameter(BuiltInParameter.INSTANCE_SILL_HEIGHT_PARAM));
                AssertPlacement(placement.GetProperty("headParameterM"), window.get_Parameter(BuiltInParameter.INSTANCE_HEAD_HEIGHT_PARAM));
            }
            var railings = observations.Where(item => item.GetProperty("object").GetProperty("table").GetString() == "railing")
                .ToDictionary(item => (Scope: item.GetProperty("object").GetProperty("scope").GetString(),
                    Id: item.GetProperty("object").GetProperty("id").GetString()));
            var csvRailings = Directory.EnumerateFiles(output, "railing.csv", SearchOption.AllDirectories)
                .SelectMany(path => CsvReader.Read(path).Rows.Select(row => (Scope: Path.GetFileName(Path.GetDirectoryName(path)), Id: row["id"])))
                .ToArray();
            await Assert.That(csvRailings.Length).IsEqualTo(railings.Count);
            foreach (var key in csvRailings)
            {
                var observation = railings[key];
                var railing = (Railing)doc.GetElement(observation.GetProperty("revitUniqueId").GetString());
                var facts = observation.GetProperty("modelFacts");
                await Assert.That(facts.GetProperty("hostRevitUniqueId").GetString())
                    .IsEqualTo(railing.HasHost ? doc.GetElement(railing.HostId)?.UniqueId : null);
                var path = facts.GetProperty("railingPath");
                await Assert.That(path.GetProperty("status").GetString()).IsEqualTo("unreviewed");
                if (path.GetProperty("availability").GetString() != "available") continue;
                var curves = railing.GetPath().Cast<Curve>().ToArray();
                var segments = path.GetProperty("segments").EnumerateArray().ToArray();
                await Assert.That(segments.Length).IsEqualTo(curves.Length);
                for (var i = 0; i < curves.Length; i++)
                {
                    var expected = curves[i].Tessellate();
                    var actual = segments[i].GetProperty("pointsM").EnumerateArray().ToArray();
                    await Assert.That(actual.Length).IsEqualTo(expected.Count);
                    for (var j = 0; j < expected.Count; j++)
                    {
                        RevitTestHelper.AssertClose(UnitConverter.Length(expected[j].X), actual[j][0].GetDouble());
                        RevitTestHelper.AssertClose(UnitConverter.Length(expected[j].Y), actual[j][1].GetDouble());
                        RevitTestHelper.AssertClose(UnitConverter.Length(expected[j].Z), actual[j][2].GetDouble());
                    }
                }
            }
            await AssertWallSides(doc, output, observations);
            await AssertColumnFaces(doc, output, observations);
            await Assert.That(root.GetProperty("measurements").GetArrayLength()).IsEqualTo(0);
            await Assert.That(root.GetProperty("applicability").GetArrayLength()).IsEqualTo(0);
        }
        finally
        {
            doc.Close(false);
        }
    }

    static async Task AssertWallSides(Document doc, string output, JsonElement[] observations)
    {
        var tables = new[] { "wall", "structure_wall", "curtain_wall" };
        var walls = observations.Where(item => tables.Contains(item.GetProperty("object").GetProperty("table").GetString()))
            .ToDictionary(item => (Table: item.GetProperty("object").GetProperty("table").GetString(),
                Scope: item.GetProperty("object").GetProperty("scope").GetString(),
                Id: item.GetProperty("object").GetProperty("id").GetString()));
        var csvWalls = tables.SelectMany(table => Directory.EnumerateFiles(output, $"{table}.csv", SearchOption.AllDirectories)
            .SelectMany(path => CsvReader.Read(path).Rows.Select(row =>
                (Table: table, Scope: Path.GetFileName(Path.GetDirectoryName(path)), Id: row["id"])))).ToArray();
        await Assert.That(csvWalls.Length).IsEqualTo(walls.Count);
        var available = 0;
        foreach (var key in csvWalls)
        {
            var item = walls[key];
            var wall = (Wall)doc.GetElement(item.GetProperty("revitUniqueId").GetString());
            var facts = item.GetProperty("modelFacts");
            await Assert.That(facts.GetProperty("wallTypeRevitUniqueId").GetString()).IsEqualTo(wall.WallType.UniqueId);
            var sides = facts.GetProperty("wallSides");
            await Assert.That(sides.GetProperty("status").GetString()).IsEqualTo("unreviewed");
            await Assert.That(sides.GetProperty("unit").GetString()).IsEqualTo("m");
            foreach (var (name, layer) in new[] { ("exterior", ShellLayerType.Exterior), ("interior", ShellLayerType.Interior) })
            {
                var side = sides.GetProperty(name);
                var faces = side.GetProperty("faces");
                var status = side.GetProperty("status").GetString();
                if (status == "available")
                {
                    available++;
                    await Assert.That(faces.GetArrayLength()).IsEqualTo(HostObjectUtils.GetSideFaces(wall, layer).Count);
                }
                else
                {
                    await Assert.That(side.GetProperty("diagnostics").GetArrayLength() > 0).IsTrue();
                }
                foreach (var face in faces.EnumerateArray())
                {
                    foreach (var loop in face.GetProperty("loopsM").EnumerateArray())
                    {
                        await Assert.That(loop.GetArrayLength() >= 4).IsTrue();
                        await Assert.That(loop[0].GetRawText()).IsEqualTo(loop[loop.GetArrayLength() - 1].GetRawText());
                    }
                }
            }
        }
        await Assert.That(csvWalls.Length == 0 || available > 0).IsTrue();
    }

    static async Task AssertColumnFaces(Document doc, string output, JsonElement[] observations)
    {
        var tables = new[] { "column", "structure_column" };
        var columns = observations.Where(item => tables.Contains(item.GetProperty("object").GetProperty("table").GetString()))
            .ToDictionary(item => (Table: item.GetProperty("object").GetProperty("table").GetString(),
                Scope: item.GetProperty("object").GetProperty("scope").GetString(),
                Id: item.GetProperty("object").GetProperty("id").GetString()));
        var csvColumns = tables.SelectMany(table => Directory.EnumerateFiles(output, $"{table}.csv", SearchOption.AllDirectories)
            .SelectMany(path => CsvReader.Read(path).Rows.Select(row =>
                (Table: table, Scope: Path.GetFileName(Path.GetDirectoryName(path)), Id: row["id"])))).ToArray();
        await Assert.That(csvColumns.Length).IsEqualTo(columns.Count);
        foreach (var key in csvColumns)
        {
            var observation = columns[key];
            var column = (FamilyInstance)doc.GetElement(observation.GetProperty("revitUniqueId").GetString());
            var facts = observation.GetProperty("modelFacts");
            await Assert.That(facts.GetProperty("columnTypeRevitUniqueId").GetString()).IsEqualTo(column.Symbol.UniqueId);
            var geometryEvidence = facts.GetProperty("horizontalFaces");
            await Assert.That(geometryEvidence.GetProperty("status").GetString()).IsEqualTo("unreviewed");
            await Assert.That(geometryEvidence.GetProperty("unit").GetString()).IsEqualTo("m");
            using var options = new Options { DetailLevel = ViewDetailLevel.Fine };
            using var geometry = column.get_Geometry(options);
            var nativeFaces = geometry is null ? [] : GeometryUtils.PositiveVolumeSolids(geometry)
                .SelectMany(solid => solid.Faces.OfType<PlanarFace>())
                .Where(face => Math.Abs(face.FaceNormal.X) <= 1e-8 && Math.Abs(face.FaceNormal.Y) <= 1e-8).ToArray();
            foreach (var (direction, sign) in new[] { ("upward", 1), ("downward", -1) })
            {
                var side = geometryEvidence.GetProperty(direction);
                var faces = side.GetProperty("faces").EnumerateArray().ToArray();
                var expected = nativeFaces.Where(face => Math.Sign(face.FaceNormal.Z) == sign).ToArray();
                if (side.GetProperty("status").GetString() != "available")
                {
                    await Assert.That(side.GetProperty("diagnostics").GetArrayLength() > 0).IsTrue();
                    continue;
                }
                await Assert.That(faces.Length).IsEqualTo(expected.Length);
                for (var i = 0; i < faces.Length; i++)
                {
                    var face = faces[i];
                    await Assert.That(face.GetProperty("kind").GetString()).IsEqualTo("horizontal");
                    RevitTestHelper.AssertClose(UnitConverter.Length(expected[i].Origin.Z), face.GetProperty("horizontalElevationM").GetDouble());
                    var actualLoops = face.GetProperty("loopsM");
                    var nativeLoops = expected[i].GetEdgesAsCurveLoops();
                    await Assert.That(actualLoops.GetArrayLength()).IsEqualTo(nativeLoops.Count);
                    for (var loopIndex = 0; loopIndex < nativeLoops.Count; loopIndex++)
                    {
                        var expectedStart = nativeLoops[loopIndex].First().GetEndPoint(0);
                        RevitTestHelper.AssertClose(UnitConverter.Length(expectedStart.X), actualLoops[loopIndex][0][0].GetDouble());
                        RevitTestHelper.AssertClose(UnitConverter.Length(expectedStart.Y), actualLoops[loopIndex][0][1].GetDouble());
                    }
                }
            }
        }
    }

    [Test]
    public async Task Export_RecordsGrossAreaPlanBoundaryAndLevel()
    {
        var doc = RevitTestHelper.CreateTempDocument(Application);
        var directory = Directory.CreateTempSubdirectory("bimdown-area-plan-");
        try
        {
            string areaUid, schemeUid, levelUid;
            using (var tx = new Transaction(doc, "Create gross area test plan"))
            {
                tx.Start();
                var z = UnitConverter.LengthToFeet(10);
                var level = Level.Create(doc, z);
                var scheme = new FilteredElementCollector(doc).OfClass(typeof(AreaScheme)).Cast<AreaScheme>()
                    .Single(item => item.IsGrossBuildingArea);
                var plan = ViewPlan.CreateAreaPlan(doc, scheme.Id, level.Id);
                var sketch = SketchPlane.Create(doc, Plane.CreateByNormalAndOrigin(XYZ.BasisZ, new XYZ(0, 0, z)));
                double Feet(double value) => UnitConverter.LengthToFeet(value);
                foreach (Curve curve in Rectangle(0, 0, Feet(20), Feet(14), z))
                    doc.Create.NewAreaBoundaryLine(sketch, curve, plan);
                foreach (Curve curve in Rectangle(Feet(3), Feet(3), Feet(7), Feet(8), z))
                    doc.Create.NewAreaBoundaryLine(sketch, curve, plan);
                doc.Regenerate();
                areaUid = doc.Create.NewArea(plan, new UV(Feet(1), Feet(1))).UniqueId;
                schemeUid = scheme.UniqueId;
                levelUid = level.UniqueId;
                tx.Commit();
            }
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level"], ExportMesh = false, WriteIdsToModel = false,
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "revit_area_plans.json")));
            using var metadata = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "project_metadata.json")));
            var root = evidence.RootElement;
            await Assert.That(root.GetProperty("modelRevision").GetString())
                .IsEqualTo(metadata.RootElement.GetProperty("engineering_revision").GetString());
            var area = root.GetProperty("areas").EnumerateArray().Single();
            await Assert.That(area.GetProperty("id").GetString()).IsEqualTo(areaUid);
            await Assert.That(area.GetProperty("levelRevitUniqueId").GetString()).IsEqualTo(levelUid);
            await Assert.That(area.GetProperty("schemeId").GetString()).IsEqualTo(schemeUid);
            await Assert.That(area.GetProperty("grossScheme").GetBoolean()).IsTrue();
            var levelId = area.GetProperty("levelId").GetString();
            var levels = CsvReader.Read(Path.Combine(directory.FullName, "global", "level.csv")).Rows;
            await Assert.That(levels.Count(row => row["id"] == levelId)).IsEqualTo(1);
            RevitTestHelper.AssertClose(260, area.GetProperty("modelAreaM2").GetDouble());
            await Assert.That(area.GetProperty("ringsM").GetArrayLength()).IsEqualTo(2);
            await Assert.That(area.GetProperty("boundaryRevitUniqueIds").GetArrayLength()).IsEqualTo(8);
            await Assert.That(area.GetProperty("diagnostics").GetArrayLength()).IsEqualTo(0);
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    static void AssertPlacement(JsonElement observed, Parameter? parameter)
    {
        if (parameter is { HasValue: true, StorageType: StorageType.Double } && double.IsFinite(parameter.AsDouble()))
        {
            RevitTestHelper.AssertClose(UnitUtils.ConvertFromInternalUnits(parameter.AsDouble(), UnitTypeId.Meters), observed.GetDouble());
            return;
        }
        if (observed.ValueKind != JsonValueKind.Null) throw new InvalidOperationException("Expected an unavailable window parameter.");
    }

    [Test]
    public async Task Export_ReportsNoHostRoomsWhenRoomCategoryIsEnabled()
    {
        var doc = RevitTestHelper.CreateTempDocument(Application);
        var directory = Directory.CreateTempSubdirectory("bimdown-no-rooms-");
        try
        {
            var (_, errors, rooms) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space"], ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            await Assert.That(errors.Count).IsEqualTo(0);
            await Assert.That(rooms!.RoomTableRequested).IsTrue();
            await Assert.That(rooms.Status).IsEqualTo("no-host-rooms");
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    public async Task Export_RecordsRoomFootprintWithHoleAndKeepsReviewPending()
    {
        var doc = RevitTestHelper.CreateTempDocument(Application);
        var directory = Directory.CreateTempSubdirectory("bimdown-engineering-");
        var archive = Path.Combine(directory.FullName, "export.bimdown");
        var model = directory.CreateSubdirectory("model");
        var previousParameters = Application.SharedParametersFilename;
        try
        {
            var parameterFile = Path.Combine(directory.FullName, "shared-parameters.txt");
            File.WriteAllText(parameterFile, "");
            Application.SharedParametersFilename = parameterFile;
            var group = Application.OpenSharedParameterFile().Groups.Create("Room clear height test");
            var level = new FilteredElementCollector(doc).OfClass(typeof(Level)).Cast<Level>()
                .OrderBy(item => item.Elevation).First();
            var planType = new FilteredElementCollector(doc).OfClass(typeof(ViewFamilyType)).Cast<ViewFamilyType>()
                .First(type => type.ViewFamily == ViewFamily.FloorPlan);
            string roomUid;
            using (var tx = new Transaction(doc, "Create bounded test room"))
            {
                tx.Start();
                var view = ViewPlan.Create(doc, planType.Id, level.Id);
                var sketch = SketchPlane.Create(doc, Plane.CreateByNormalAndOrigin(XYZ.BasisZ, new XYZ(0, 0, level.Elevation)));
                doc.Create.NewRoomBoundaryLines(sketch, Rectangle(0, 0, 10, 10, level.Elevation), view);
                doc.Create.NewRoomBoundaryLines(sketch, Rectangle(2, 2, 4, 4, level.Elevation), view);
                doc.Regenerate();
                var room = doc.Create.NewRoom(level, new UV(1, 1));
                roomUid = room.UniqueId;
                var fields = new (string Name, ForgeTypeId Spec, object Value)[]
                {
                    ("BIMDown_RoomMinimumFinishedClearHeight", SpecTypeId.Length, UnitConverter.LengthToFeet(2.6)),
                    ("BIMDown_RoomUsableArea", SpecTypeId.Area, UnitConverter.AreaToSqFeet(9.21)),
                    ("BIMDown_RoomLowClearanceArea", SpecTypeId.Area, 0d),
                    ("BIMDown_RoomLowClearanceThreshold", SpecTypeId.Length, UnitConverter.LengthToFeet(2.6)),
                    ("BIMDown_RoomClearHeightBoundary", SpecTypeId.String.Text, "CH-01"),
                    ("BIMDown_RoomClearHeightSource", SpecTypeId.String.Text, "Test analysis Q-01")
                };
                var categories = Application.Create.NewCategorySet();
                categories.Insert(doc.Settings.Categories.get_Item(BuiltInCategory.OST_Rooms));
                foreach (var field in fields)
                {
                    using var options = new ExternalDefinitionCreationOptions(field.Name, field.Spec);
                    var definition = (ExternalDefinition)group.Definitions.Create(options);
                    if (!doc.ParameterBindings.Insert(definition, Application.Create.NewInstanceBinding(categories), GroupTypeId.IdentityData))
                        throw new InvalidOperationException($"Could not bind {field.Name}.");
                    doc.Regenerate();
                    var parameter = room.get_Parameter(definition.GUID);
                    var set = field.Value is double number ? parameter.Set(number) : parameter.Set((string)field.Value);
                    if (!set) throw new InvalidOperationException($"Could not set {field.Name}.");
                }
                tx.Commit();
            }

            var (_, errors, roomExport) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space"], ExportMesh = false, WriteIdsToModel = false
            }, model.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var metadata = JsonDocument.Parse(File.ReadAllText(Path.Combine(model.FullName, "project_metadata.json")));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(model.FullName, "engineering_evidence.json")));
            var root = evidence.RootElement;
            await Assert.That(root.GetProperty("modelRevision").GetString())
                .IsEqualTo(metadata.RootElement.GetProperty("engineering_revision").GetString());
            await Assert.That(root.GetProperty("measurements").GetArrayLength()).IsEqualTo(0);
            await Assert.That(root.GetProperty("applicability").GetArrayLength()).IsEqualTo(0);
            await Assert.That(roomExport!.Status).IsEqualTo("complete");
            await Assert.That(root.GetProperty("roomExport").GetProperty("footprints").GetInt32()).IsEqualTo(1);
            var observation = root.GetProperty("observations").EnumerateArray()
                .Single(item => item.GetProperty("revitUniqueId").GetString() == roomUid);
            var sample = observation.GetProperty("modelFacts").GetProperty("roomClearHeightSample");
            await Assert.That(sample.GetProperty("status").GetString()).IsEqualTo("unreviewed");
            await Assert.That(sample.GetProperty("ownerRevitUniqueId").GetString()).IsEqualTo(roomUid);
            await Assert.That(sample.GetProperty("minimumHeightM").GetDouble()).IsEqualTo(2.6);
            await Assert.That(sample.GetProperty("usableAreaM2").GetDouble()).IsEqualTo(9.21);
            await Assert.That(sample.GetProperty("lowAreaM2").GetDouble()).IsEqualTo(0);
            await Assert.That(sample.GetProperty("belowHeightMetres").GetDouble()).IsEqualTo(2.6);
            await Assert.That(sample.GetProperty("boundaryRef").GetString()).IsEqualTo("CH-01");
            await Assert.That(sample.GetProperty("sourceReference").GetString()).IsEqualTo("Test analysis Q-01");
            await Assert.That(sample.GetProperty("parameterGuids").EnumerateObject().Count()).IsEqualTo(6);
            var scope = observation.GetProperty("object").GetProperty("scope").GetString()!;
            var id = observation.GetProperty("object").GetProperty("id").GetString();
            ZipFile.CreateFromDirectory(model.FullName, archive);
            using var package = ZipFile.OpenRead(archive);
            using var geometry = JsonDocument.Parse(package.GetEntry($"{scope}/space.geojson")!.Open());
            var feature = geometry.RootElement.GetProperty("features").EnumerateArray().Single();
            await Assert.That(feature.GetProperty("properties").GetProperty("id").GetString()).IsEqualTo(id);
            await Assert.That(feature.GetProperty("geometry").GetProperty("coordinates").GetArrayLength()).IsEqualTo(2);

            var (_, withoutRoomsErrors, disabled) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level"], ExportMesh = false, WriteIdsToModel = false
            }, directory.CreateSubdirectory("without-rooms").FullName);
            await Assert.That(withoutRoomsErrors.Count).IsEqualTo(0);
            await Assert.That(disabled!.Status).IsEqualTo("disabled");
            await Assert.That(disabled.HostRooms).IsEqualTo(1);
            await Assert.That(disabled.CsvRows).IsEqualTo(0);
        }
        finally
        {
            Application.SharedParametersFilename = previousParameters;
            doc.Close(false);
            directory.Delete(true);
        }
    }

    [Test]
    [Explicit]
    [Arguments("Snowdon Towers Sample Architectural.rvt", "space")]
    [Arguments("Snowdon Towers Sample Structural.rvt", "structure_slab")]
    public async Task Export_InstalledSampleBindsEvidenceToCsv(string fileName, string expectedTable)
    {
        var samples = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Autodesk", $"Revit {Application.VersionNumber}", "Samples");
        var doc = Application.OpenDocumentFile(Path.Combine(samples, fileName));
        var directory = Directory.CreateTempSubdirectory("bimdown-sample-evidence-");
        try
        {
            var (_, errors, _) = ExportPipeline.RunExport(doc, new ExportSettings
            {
                EnabledTables = ["level", "space", "door", "structure_slab"], ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join(Environment.NewLine, errors));
            using var evidence = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "engineering_evidence.json")));
            using var metadata = JsonDocument.Parse(File.ReadAllText(Path.Combine(directory.FullName, "project_metadata.json")));
            var root = evidence.RootElement;
            await Assert.That(root.GetProperty("modelRevision").GetString())
                .IsEqualTo(metadata.RootElement.GetProperty("engineering_revision").GetString());
            var objects = root.GetProperty("observations").EnumerateArray().ToArray();
            await Assert.That(objects.Count(item => item.GetProperty("object").GetProperty("table").GetString() == expectedTable))
                .IsGreaterThan(0);
            var byTable = objects.GroupBy(item => item.GetProperty("object").GetProperty("table").GetString());
            foreach (var table in byTable)
                foreach (var scope in table.GroupBy(item => item.GetProperty("object").GetProperty("scope").GetString()!))
                {
                    var (_, rows) = CsvReader.Read(Path.Combine(directory.FullName, scope.Key, $"{table.Key}.csv"));
                    var observedIds = scope.Select(item => item.GetProperty("object").GetProperty("id").GetString()).ToHashSet();
                    await Assert.That(observedIds.SetEquals(rows.Select(row => row["id"]))).IsTrue();
                }
            if (expectedTable == "space")
                await Assert.That(Directory.GetFiles(directory.FullName, "space.geojson", SearchOption.AllDirectories)
                    .Any(path => File.ReadAllText(path).Contains("\"boundary_basis\""))).IsTrue();
        }
        finally
        {
            doc.Close(false);
            directory.Delete(true);
        }
    }

    static CurveArray Rectangle(double x1, double y1, double x2, double y2, double z)
    {
        XYZ[] points = [new(x1, y1, z), new(x2, y1, z), new(x2, y2, z), new(x1, y2, z)];
        var curves = new CurveArray();
        for (var i = 0; i < points.Length; i++)
            curves.Append(Line.CreateBound(points[i], points[(i + 1) % points.Length]));
        return curves;
    }
}
