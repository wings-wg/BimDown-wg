namespace BimDown.RevitAddin;

record ExportCategory(string TableName, string DisplayName, string Group);

sealed class ExportSettings
{
    public string OutputFile { get; set; } = "";
    public SupplementExport? Supplement { get; set; }
    public HashSet<string> EnabledTables { get; set; } = [];
    public bool ExportMesh { get; set; } = true;
    public bool DatasetLinks { get; set; }
    public bool DatasetContext { get; set; }
    /// <summary>Opt-in V24 vertical line-interval extraction (default false; preserves V23 when off).</summary>
    public bool DatasetVerticalSegments { get; set; }
    /// <summary>Opt-in V25 native solid-volume overlap evidence (default false; preserves V24/V23 when off).</summary>
    public bool DatasetSolidOverlaps { get; set; }
    public bool WriteIdsToModel { get; set; } = true;
    public bool Confirmed { get; set; }
}

sealed class ExportSettingsForm : BaseForm
{
    static readonly ExportCategory[] AllCategories =
    [
        // Global
        new("level", L.CatLevel, L.GroupGlobal),
        new("grid", L.CatGrid, L.GroupGlobal),
        // Architecture
        new("wall", L.CatWall, L.GroupArchitecture),
        new("column", L.CatColumn, L.GroupArchitecture),
        new("slab", L.CatSlab, L.GroupArchitecture),
        new("space", L.CatSpace, L.GroupArchitecture),
        new("door", L.CatDoor, L.GroupArchitecture),
        new("window", L.CatWindow, L.GroupArchitecture),
        new("stair", L.CatStair, L.GroupArchitecture),
        new("curtain_wall", L.CatCurtainWall, L.GroupArchitecture),
        new("roof", L.CatRoof, L.GroupArchitecture),
        new("ceiling", L.CatCeiling, L.GroupArchitecture),
        new("opening", L.CatOpening, L.GroupArchitecture),
        new("ramp", L.CatRamp, L.GroupArchitecture),
        new("railing", L.CatRailing, L.GroupArchitecture),
        new("room_separator", L.CatRoomSeparator, L.GroupArchitecture),
        // Structure
        new("structure_wall", L.CatStructureWall, L.GroupStructure),
        new("structure_column", L.CatStructureColumn, L.GroupStructure),
        new("structure_slab", L.CatStructureSlab, L.GroupStructure),
        new("beam", L.CatBeam, L.GroupStructure),
        new("brace", L.CatBrace, L.GroupStructure),
        new("foundation", L.CatFoundation, L.GroupStructure),
        // MEP
        new("duct", L.CatDuct, L.GroupMep),
        new("pipe", L.CatPipe, L.GroupMep),
        new("cable_tray", L.CatCableTray, L.GroupMep),
        new("conduit", L.CatConduit, L.GroupMep),
        new("mep_node", L.CatMepNode, L.GroupMep),
        new("equipment", L.CatEquipment, L.GroupMep),
        new("terminal", L.CatTerminal, L.GroupMep),
        new("connector", L.CatConnector, L.GroupMep),
    ];

    readonly TextBox _pathBox;
    readonly CheckBox _supplement;
    readonly CheckedListBox _categoryList;
    readonly CheckBox _meshCheck;
    readonly CheckBox _writeIdsCheck;
    readonly CheckBox _datasetCheck;
    readonly CheckBox _linksCheck;
    readonly CheckBox _verticalCheck;
    readonly CheckBox _solidCheck;

    public ExportSettings Result { get; } = new();

    public ExportSettingsForm()
    {
        Text = L.ExportSettingsTitle;
        Size = new Size(520, 764);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;

        var y = 15;
        _supplement = new CheckBox
        {
            Text = L.S("Update existing project folder and keep Web edits", "补充导出到已有项目文件夹（保留 Web 编辑并备份原目录）"),
            Location = new Point(15, y), Size = new Size(475, 26)
        };
        y += 33;

        // ── Output folder ──
        var folderLabel = new Label
        {
            Text = L.SelectOutputFolder,
            Font = new Font("Segoe UI", 10, FontStyle.Bold),
            Location = new Point(15, y),
            AutoSize = true,
        };
        y += 28;

        _pathBox = new TextBox
        {
            Location = new Point(15, y),
            Size = new Size(380, 28),
            Font = new Font("Segoe UI", 9),
            Text = UserSettings.LastExportPath ?? "",
        };

        var browseBtn = new Button
        {
            Text = L.Browse,
            Location = new Point(400, y - 1),
            Size = new Size(85, 28),
        };
        browseBtn.Click += (_, _) =>
        {
            if (_supplement.Checked)
            {
                using var folder = new FolderBrowserDialog
                {
                    Description = L.S("Select an existing Revit BIMDown project", "选择包含 _IdMap.csv 的原 Revit 导出目录"),
                    UseDescriptionForTitle = true, ShowNewFolderButton = false, SelectedPath = _pathBox.Text
                };
                if (folder.ShowDialog() == DialogResult.OK) _pathBox.Text = folder.SelectedPath;
                return;
            }
            using var dlg = new SaveFileDialog
            {
                Filter = L.BimDownFileFilter,
                DefaultExt = "zip",
                AddExtension = true,
                OverwritePrompt = false,
                FileName = Path.GetFileName(_pathBox.Text),
                InitialDirectory = Path.GetDirectoryName(_pathBox.Text) ?? "",
            };
            if (dlg.ShowDialog() == DialogResult.OK)
                _pathBox.Text = dlg.FileName;
        };
        y += 38;

        // ── Category selection ──
        var catLabel = new Label
        {
            Text = L.CategorySelection,
            Font = new Font("Segoe UI", 10, FontStyle.Bold),
            Location = new Point(15, y),
            AutoSize = true,
        };
        y += 25;

        // Select all / deselect all
        var selectAllBtn = new LinkLabel
        {
            Text = L.SelectAll,
            Font = new Font("Segoe UI", 9),
            Location = new Point(15, y),
            AutoSize = true,
        };
        selectAllBtn.LinkClicked += (_, _) => SetAllChecked(true);

        var deselectAllBtn = new LinkLabel
        {
            Text = L.DeselectAll,
            Font = new Font("Segoe UI", 9),
            Location = new Point(90, y),
            AutoSize = true,
        };
        deselectAllBtn.LinkClicked += (_, _) => SetAllChecked(false);
        y += 22;

        _categoryList = new CheckedListBox
        {
            Location = new Point(15, y),
            Size = new Size(475, 300),
            Font = new Font("Segoe UI", 9),
            CheckOnClick = true,
            BorderStyle = BorderStyle.FixedSingle,
        };

        // Load saved selections (default: all enabled)
        var savedTables = UserSettings.GetList("EnabledTables");
        var allEnabled = savedTables is null || savedTables.Count == 0;

        string? lastGroup = null;
        foreach (var cat in AllCategories)
        {
            // Add group header
            if (cat.Group != lastGroup)
            {
                lastGroup = cat.Group;
                _categoryList.Items.Add($"── {cat.Group} ──");
                // Don't check group headers
                _categoryList.SetItemChecked(_categoryList.Items.Count - 1, false);
            }

            var display = $"    {cat.DisplayName}";
            _categoryList.Items.Add(display);
            var isChecked = allEnabled || savedTables!.Contains(cat.TableName);
            _categoryList.SetItemChecked(_categoryList.Items.Count - 1, isChecked);
        }

        // Prevent checking group headers
        _categoryList.ItemCheck += (_, e) =>
        {
            var text = _categoryList.Items[e.Index]?.ToString() ?? "";
            if (text.StartsWith("──"))
                e.NewValue = e.CurrentValue;
        };
        y += 308;

        // ── Options ──
        _meshCheck = new CheckBox
        {
            Text = L.OptionExportMesh,
            Font = new Font("Segoe UI", 9),
            Location = new Point(15, y),
            Size = new Size(475, 22),
            Checked = UserSettings.GetBool("ExportMesh", true),
        };
        y += 26;

        _datasetCheck = new CheckBox
        {
            Text = L.S("Dataset context (typed values, source IDs and coverage)", "数据集增强（含数值与文本参数、源模型标识及覆盖统计）"),
            Location = new Point(15, y),
            Size = new Size(475, 22),
        };
        y += 26;
        _linksCheck = new CheckBox
        {
            Text = L.S("Include loaded link contents (selected categories, read-only)", "包含已加载链接文档内容（所选类别，只读）"),
            Location = new Point(32, y),
            Size = new Size(460, 22),
            Enabled = false,
        };
        _datasetCheck.CheckedChanged += (_, _) =>
        {
            _linksCheck.Enabled = !_supplement.Checked && _datasetCheck.Checked;
            UpdateAdvancedDatasetOptions();
        };
        y += 26;
        _verticalCheck = new CheckBox
        {
            Text = L.S("V24: also export vertical line-interval evidence for linked spaces", "V24：附加导出链接空间的竖向线段交叠证据"),
            Location = new Point(32, y),
            Size = new Size(460, 22),
            Enabled = false,
        };
        y += 26;
        _solidCheck = new CheckBox
        {
            Text = L.S("V25: also export native 3D solid-volume overlap evidence", "V25：附加导出 Revit 原生三维实体体积交叠证据"),
            Location = new Point(32, y),
            Size = new Size(460, 22),
            Enabled = false,
        };
        _linksCheck.CheckedChanged += (_, _) => UpdateAdvancedDatasetOptions();
        y += 26;
        _writeIdsCheck = new CheckBox
        {
            Text = L.OptionWriteIds,
            Font = new Font("Segoe UI", 9),
            Location = new Point(15, y),
            Size = new Size(475, 22),
            Checked = UserSettings.GetBool("WriteIdsToModel", true),
        };
        y += 35;

        // ── Buttons ──
        var exportBtn = new Button
        {
            Text = L.Export,
            Font = new Font("Segoe UI", 11),
            Size = new Size(120, 40),
            Location = new Point(260, y),
            BackColor = Color.FromArgb(0, 120, 212),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
        };
        exportBtn.FlatAppearance.BorderSize = 0;
        exportBtn.Click += OnExportClick;

        var cancelBtn = new Button
        {
            Text = L.Cancel,
            Font = new Font("Segoe UI", 11),
            Size = new Size(100, 40),
            Location = new Point(390, y),
            FlatStyle = FlatStyle.Flat,
        };
        cancelBtn.Click += (_, _) => Close();

        var zipPath = _pathBox.Text;
        var projectPath = "";
        _supplement.CheckedChanged += (_, _) =>
        {
            var update = _supplement.Checked;
            if (update) zipPath = _pathBox.Text;
            else projectPath = _pathBox.Text;
            _pathBox.Text = update ? projectPath : zipPath;
            folderLabel.Text = update ? L.S("Existing project folder", "已有项目文件夹") : L.SelectOutputFolder;
            _writeIdsCheck.Enabled = !update;
            _datasetCheck.Enabled = !update;
            _linksCheck.Enabled = !update && _datasetCheck.Checked;
            UpdateAdvancedDatasetOptions();
            _writeIdsCheck.Checked = !update && UserSettings.GetBool("WriteIdsToModel", true);
            exportBtn.Text = update ? L.S("Update", "补充导出") : L.Export;
        };
        Controls.AddRange([_supplement, folderLabel, _pathBox, browseBtn, catLabel, selectAllBtn, deselectAllBtn,
            _categoryList, _meshCheck, _datasetCheck, _linksCheck, _verticalCheck, _solidCheck, _writeIdsCheck, exportBtn, cancelBtn]);
    }

    void UpdateAdvancedDatasetOptions()
    {
        var enabled = !_supplement.Checked && _datasetCheck.Checked && _linksCheck.Checked;
        _verticalCheck.Enabled = enabled;
        _solidCheck.Enabled = enabled && _linksCheck.Checked;
    }

    void SetAllChecked(bool check)
    {
        for (var i = 0; i < _categoryList.Items.Count; i++)
        {
            var text = _categoryList.Items[i]?.ToString() ?? "";
            if (!text.StartsWith("──"))
                _categoryList.SetItemChecked(i, check);
        }
    }

    void OnExportClick(object? sender, EventArgs e)
    {
        var path = _pathBox.Text.Trim();
        if (_supplement.Checked)
        {
            if (MessageBox.Show(L.S(
                "Save and close the Web project before updating. Existing tables and meshes will also refresh. Continue?",
                "请先在 Web 中保存并关闭项目。将刷新已有 Revit 类别和网格，并补充所选类别。是否继续？"),
                L.ExportSettingsTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Information) != DialogResult.Yes) return;
            try { Result.Supplement = new SupplementExport(path); }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message, L.ExportSettingsTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
        }
        else if (string.IsNullOrEmpty(Path.GetFileName(path)) || Directory.Exists(path))
        {
            MessageBox.Show(L.S("Please select an output file.", "请选择输出文件。"),
                L.ExportSettingsTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        var outputFile = _supplement.Checked || Path.HasExtension(path) ? path : path.TrimEnd('.') + ".zip";
        if (File.Exists(outputFile) && MessageBox.Show(
            L.S($"Replace the existing file?\n{outputFile}", $"是否覆盖已有文件？\n{outputFile}"),
            L.ExportSettingsTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
            return;

        Result.OutputFile = outputFile;
        Result.ExportMesh = _meshCheck.Checked;
        Result.DatasetContext = !_supplement.Checked && _datasetCheck.Checked;
        Result.DatasetLinks = Result.DatasetContext && _linksCheck.Checked;
        Result.DatasetVerticalSegments = Result.DatasetLinks && _verticalCheck.Checked;
        Result.DatasetSolidOverlaps = Result.DatasetLinks && _solidCheck.Checked;
        Result.WriteIdsToModel = _writeIdsCheck.Checked;

        // Map checked items back to table names
        var catIndex = 0;
        for (var i = 0; i < _categoryList.Items.Count; i++)
        {
            var text = _categoryList.Items[i]?.ToString() ?? "";
            if (text.StartsWith("──")) continue;

            if (_categoryList.GetItemChecked(i) && catIndex < AllCategories.Length)
                Result.EnabledTables.Add(AllCategories[catIndex].TableName);

            catIndex++;
        }

        // Save to user settings
        if (_supplement.Checked)
        {
            Result.EnabledTables.Add("level");
            Result.EnabledTables.UnionWith(Result.Supplement!.ExistingTables);
            Result.ExportMesh |= Result.Supplement.HasMesh;
            Result.Confirmed = true;
            Close();
            return;
        }
        UserSettings.LastExportPath = Result.OutputFile;
        UserSettings.SetList("EnabledTables", [.. Result.EnabledTables]);
        UserSettings.SetBool("ExportMesh", Result.ExportMesh);
        UserSettings.SetBool("WriteIdsToModel", Result.WriteIdsToModel);

        Result.Confirmed = true;
        Close();
    }
}
