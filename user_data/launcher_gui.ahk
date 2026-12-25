#Requires AutoHotkey v2.0
#SingleInstance Force

SetWorkingDir(A_ScriptDir)

; Configuration
BackendUrl := "http://127.0.0.1:3456"
LauncherWidth := 720

; Global Variables
Scripts := []
myGui := ""
searchCtrl := ""
lvCtrl := ""
isVisible := false

BuildGui()

BuildGui() {
    global myGui, searchCtrl, lvCtrl, LauncherWidth

    myGui := Gui("+AlwaysOnTop +ToolWindow -Caption +Border")
    myGui.BackColor := "1e1e1e"
    myGui.SetFont("s12 cWhite", "Segoe UI")
    myGui.MarginX := 0
    myGui.MarginY := 0

    searchCtrl := myGui.Add("Edit", "vSearchTerm w" . LauncherWidth . " Background252526")
    searchCtrl.OnEvent("Change", OnSearch)

    lvCtrl := myGui.Add("ListView", "vScriptList w" . LauncherWidth . " h400 -Hdr -Multi Background252526", ["Name", "Description", "ID"])
    UpdateListColumns()
    lvCtrl.OnEvent("DoubleClick", OnDoubleClick)

    myGui.OnEvent("Escape", OnEscape)
}

UpdateListColumns() {
    global lvCtrl, LauncherWidth

    ; Keep the script name visible across the full launcher width.
    lvCtrl.ModifyCol(1, Max(LauncherWidth - 24, 200))
    lvCtrl.ModifyCol(2, 0)
    lvCtrl.ModifyCol(3, 0)
}

; Hotkey to toggle launcher (Ctrl+F4)
^F4:: {
    global myGui, searchCtrl, lvCtrl, isVisible, Scripts

    if isVisible {
        myGui.Hide()
        isVisible := false
    } else {
        Scripts := LoadScripts()
        isVisible := true
        myGui.Title := "PowerShell Launcher"
        myGui.Show()
        searchCtrl.Focus()
        searchCtrl.Value := ""
        RefreshList("")

        ; Save active window for focus restore
        try {
            Active_ID := WinGetID("A")
            try FileDelete("last_active_window.txt")
            FileAppend(String(Active_ID), "last_active_window.txt")
        }
    }
}

OnEscape(*) {
    global myGui, isVisible
    myGui.Hide()
    isVisible := false
}

OnSearch(ctrl, *) {
    RefreshList(ctrl.Value)
}

OnDoubleClick(ctrl, row) {
    if row > 0
        ExecuteSelected()
}

RefreshList(searchTerm) {
    global lvCtrl, Scripts

    lvCtrl.Opt("-Redraw")
    lvCtrl.Delete()

    for script in Scripts {
        if (searchTerm = "" || InStr(script.name, searchTerm) || InStr(script.description, searchTerm)) {
            lvCtrl.Add("", script.name, script.description, script.id)
        }
    }

    lvCtrl.Opt("+Redraw")
    if (lvCtrl.GetCount() > 0)
        lvCtrl.Modify(1, "Select Focus")
}

; Hotkeys active only when launcher is visible
#HotIf WinActive("PowerShell Launcher")

Up::MoveSelection(-1)
Down::MoveSelection(1)
^k::MoveSelection(-1)
^j::MoveSelection(1)

Enter:: {
    ExecuteSelected()
}

#HotIf

MoveSelection(delta) {
    global lvCtrl
    row := lvCtrl.GetNext(0, "Focused")
    newRow := row + delta
    if (newRow >= 1 && newRow <= lvCtrl.GetCount()) {
        lvCtrl.Modify(newRow, "Select Focus Vis")
    }
}

ExecuteSelected() {
    global lvCtrl, Scripts, myGui, isVisible

    row := lvCtrl.GetNext(0, "Focused")
    if (row = 0)
        return

    scriptID := lvCtrl.GetText(row, 3)

    ; Find script in array by ID
    foundScript := ""
    for script in Scripts {
        if (script.id = scriptID) {
            foundScript := script
            break
        }
    }

    if (foundScript != "") {
        myGui.Hide()
        isVisible := false
        RunScript(foundScript)
    }
}

LoadScripts() {
    result := []

    ; Run node script and get output
    shell := ComObject("WScript.Shell")
    try {
        exec := shell.Exec("cmd /c node fetch_scripts.js")
        output := exec.StdOut.ReadAll()
    } catch {
        return result
    }

    Loop Parse, output, "`n", "`r" {
        line := A_LoopField
        if (line = "" || line = "---START---" || line = "---END---")
            continue

        parts := StrSplit(line, "|")
        if (parts.Length >= 4) {
            id := parts[1]
            name := parts[2]
            desc := parts[3]
            contentBase64 := parts[4]
            runInBg := (parts.Length >= 5 && parts[5] = "1") ? true : false
            scriptType := (parts.Length >= 6) ? parts[6] : "powershell"

            result.Push({id: id, name: name, description: desc, contentBase64: contentBase64, runInBackground: runInBg, scriptType: scriptType})
        }
    }

    return result
}

RunScript(scriptObj) {
    global BackendUrl

    ; Log usage
    FileAppend(A_Now . "|" . scriptObj.id . "`n", "usage.log")

    ; URL entries (e.g. Review Viewer) are opened directly, so the browser gets focus
    if (scriptObj.scriptType = "url") {
        try {
            Run(Base64DecodeUtf8(scriptObj.contentBase64))
        } catch {
            MsgBox("Failed to open " . scriptObj.name)
        }
        return
    }

    ; Prepare JSON payload
    WebRequest := ComObject("WinHttp.WinHttpRequest.5.1")
    WebRequest.Open("POST", BackendUrl . "/api/execute", false)
    WebRequest.SetRequestHeader("Content-Type", "application/json")

    runInBg := scriptObj.runInBackground ? "true" : "false"
    json := '{"scriptName": "' . EscapeJSON(scriptObj.name) . '", "scriptBase64": "' . scriptObj.contentBase64 . '", "restoreFocus": true, "runInBackground": ' . runInBg . ', "scriptType": "' . EscapeJSON(scriptObj.scriptType) . '"}'

    try {
        WebRequest.Send(json)
    } catch {
        MsgBox("Failed to send execute request to backend. Is it running?")
    }
}

EscapeJSON(str) {
    str := StrReplace(str, "\", "\\")
    str := StrReplace(str, '"', '\"')
    str := StrReplace(str, "`n", "\n")
    str := StrReplace(str, "`r", "")
    str := StrReplace(str, "`t", "\t")
    return str
}

Base64DecodeUtf8(b64) {
    ; CRYPT_STRING_BASE64 = 1
    size := 0
    DllCall("Crypt32\CryptStringToBinary", "Str", b64, "UInt", 0, "UInt", 1, "Ptr", 0, "UInt*", &size, "Ptr", 0, "Ptr", 0)
    buf := Buffer(size)
    DllCall("Crypt32\CryptStringToBinary", "Str", b64, "UInt", 0, "UInt", 1, "Ptr", buf, "UInt*", &size, "Ptr", 0, "Ptr", 0)
    return StrGet(buf, size, "UTF-8")
}
