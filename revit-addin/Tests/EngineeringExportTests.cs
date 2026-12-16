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
                EnabledTables = ["level", "window", "wall", "curtain_wall"], DatasetContext = true, ExportMesh = false, WriteIdsToModel = false
            }, directory.FullName);
            if (errors.Count > 0) throw new InvalidOperationException(string.Join("\n", errors));
            var dir = Path.Combine(directory.FullName, "dataset_context");
            using var manifest = JsonDocument.Parse(File.ReadAllText(Path.Combine(dir, "manifest.json")));
            var rows = File.ReadAllLines(Path.Combine(dir, "objects.jsonl"));
            await Assert.That(rows.Length).IsGreaterThan(0);
            await Assert.That(manifest.RootElement.GetProperty("count").GetInt32()).IsEqualTo(rows.Length);
            await Assert.That(manifest.RootElement.GetProperty("failed").GetInt32()).IsEqualTo(0);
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
