Dim fso, scriptDir, target
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
target = fso.BuildPath(scriptDir, "vanvocab.cjs")
CreateObject("WScript.Shell").Run "node """ & target & """ --sync --quiet", 0, False
