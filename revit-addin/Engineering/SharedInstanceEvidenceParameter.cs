using Autodesk.Revit.DB;

namespace BimDown.RevitAddin.Engineering;

internal static class SharedInstanceEvidenceParameter
{
    internal static Parameter? Read(Element instance, string name, ForgeTypeId spec, StorageType storage)
    {
        var parameters = instance.GetParameters(name).Where(parameter => parameter.IsShared).ToArray();
        return parameters.Length == 1 && parameters[0].HasValue && parameters[0].StorageType == storage &&
            parameters[0].Definition.GetDataType() == spec ? parameters[0] : null;
    }
}
