using Autodesk.Revit.DB;

namespace BimDown.RevitAddin;

/// <summary>Document-local native ports, independent of the synthetic connector table.</summary>
internal static class DatasetConnections
{
    static bool Physical(Connector c) =>
        c.ConnectorType is ConnectorType.End or ConnectorType.Curve or ConnectorType.Physical;

    static string? TryRead(Func<string> read)
    {
        try { return read(); }
        catch (Exception) { return null; }
    }

    static object SystemOf(Connector c)
    {
        try
        {
            var system = c.MEPSystem;
            if (system == null) return new { status = "none" };
            return new { status = "observed", uid = system.UniqueId,
                typeUid = system.Document.GetElement(system.GetTypeId())?.UniqueId };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    static object Connections(Connector c)
    {
        try
        {
            if (!c.IsConnected) return new { status = "open" };
            var peers = c.AllRefs.Cast<Connector>()
                .Where(r => r.Owner.Id != c.Owner.Id && Physical(r) && r.Domain == c.Domain &&
                    r.IsConnected && c.IsConnectedTo(r))
                .Select(r => new { owner = r.Owner.UniqueId, port = r.Id })
                .Distinct().OrderBy(r => r.owner, StringComparer.Ordinal).ThenBy(r => r.port).ToArray();
            if (peers.Length == 0) return new { status = "unresolved" };
            return new { status = "connected", peers };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }

    internal static object? Read(Element element, string table)
    {
        if (table is not ("duct" or "pipe" or "cable_tray" or "conduit" or "mep_node" or "equipment" or "terminal"))
            return null;
        try
        {
            var manager = element switch
            {
                MEPCurve curve => curve.ConnectorManager,
                FamilyInstance family => family.MEPModel?.ConnectorManager,
                _ => null
            };
            if (manager == null) return new { status = "unavailable" };
            var all = manager.Connectors.Cast<Connector>().ToArray();
            var ports = all.Where(Physical).OrderBy(c => c.Id).Select(c => new
            {
                id = c.Id, kind = c.ConnectorType.ToString(), domain = c.Domain.ToString(),
                direction = TryRead(() => c.Direction.ToString()),
                classification = c.Domain switch
                {
                    Domain.DomainHvac => TryRead(() => c.DuctSystemType.ToString()),
                    Domain.DomainPiping => TryRead(() => c.PipeSystemType.ToString()),
                    Domain.DomainElectrical => TryRead(() => c.ElectricalSystemType.ToString()),
                    _ => null
                },
                system = SystemOf(c), connection = Connections(c)
            }).ToArray();
            return new { status = "observed", excluded = all.Length - ports.Length, ports };
        }
        catch (Exception) { return new { status = "extraction-failed" }; }
    }
}
