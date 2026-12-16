using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Tables;

/// <summary>
/// Counts the candidates a table exporter examined. Emitted may be zero when every
/// examined element was excluded; it is raw exporter output, before later pipeline stages.
/// </summary>
public sealed record ExportStats(int Examined, int Emitted, int Filtered, int Failed);

public interface ITableExporter
{
    string TableName { get; }
    bool IsGlobal => false;
    IReadOnlyList<string> Columns { get; }
    IReadOnlyList<string> CsvColumns { get; }
    ExportStats? LastStats => null;
    List<Dictionary<string, string?>> Export(Document doc);
}
