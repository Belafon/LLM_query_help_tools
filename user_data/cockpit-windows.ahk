#Requires AutoHotkey v2.0
#SingleInstance Ignore
#NoTrayIcon
; Opens and shows the browser windows of the work pages on the virtual desktops, then ends.
; Started by backend/work/desktopWindows.js:
;   cockpit-windows.ahk open 1,2,3,4 <page address> <Chrome profile folder> <chrome.exe>
;   cockpit-windows.ahk show 3       <page address> <Chrome profile folder> <chrome.exe>
; Prints one line per result: opened, moved, unchanged, shown or problem, then a tab and a text. The last line is "done".

TIME_LIMIT_MS := 90000
KEYS_TIME_LIMIT_MS := 10000
WINDOW_TIME_LIMIT_MS := 20000     ; usually 2 s, but a busy PC needs much longer
SWITCH_TIME_LIMIT_MS := 1200

SetTitleMatchMode 3          ; exact titles
DetectHiddenWindows true     ; windows on other desktops count as hidden
SetWinDelay -1

PageAddress := "", ProfileFolder := "", ChromePath := ""
StartDesktop := "", StartWindow := 0

; Tests include this file and call its functions themselves.
if A_LineFile = A_ScriptFullPath
    RunCommand(A_Args*)

RunCommand(command, desktopNumbers, address, profile, chrome, monitors := SortFromLeft(ReadMonitors())) {
    global PageAddress := address, ProfileFolder := profile, ChromePath := chrome
    global StartDesktop := CurrentDesktop(), StartWindow := WinExist("A")
    StopAfter(TIME_LIMIT_MS)
    OnError((error, *) => StopEarly(error.Message))

    if command = "show" {
        ShowDesktop(Integer(desktopNumbers), monitors)
    } else {
        for number in StrSplit(desktopNumbers, ",")
            OpenDesktop(Integer(number), monitors)
        ReturnToStart()
    }
    Report("done")
    ExitApp
}

StopAfter(timeLimitMs) {
    SetTimer(() => StopEarly("Stopped, because it took longer than " timeLimitMs // 1000 " seconds."), -timeLimitMs)
}

StopEarly(reason) {
    Report("problem", reason)
    try ReturnToStart()
    Report("done")
    ExitApp
}

Report(kind, text := "") {
    try FileAppend(kind "`t" RegExReplace(text, "\s+", " ") "`n", "*", "UTF-8-RAW")
}

; ---------- open and show ----------

OpenDesktop(number, monitors) {
    if !(desktop := FindDesktop(number))
        return
    missing := [], misplaced := []
    for window in WindowsOfDesktop(number, monitors) {
        if !(window.handle := FindWindow(window.title))
            missing.Push(window)
        else if DesktopOfWindow(window.handle) = desktop && FillsMonitor(window)
            Report("unchanged", window.title)
        else
            misplaced.Push(window)
    }
    if !missing.Length && !misplaced.Length
        return
    GoToDesktop(desktop)
    for window in misplaced
        PutInPlace(window, desktop, "moved")
    OpenWindows(missing, desktop)
}

; Stays on the desktop of the windows, unless none of them could be shown.
ShowDesktop(number, monitors) {
    windows := WindowsOfDesktop(number, monitors), missing := [], shown := 0
    for window in windows
        if !(window.handle := FindWindow(window.title))
            missing.Push(window)
    if missing.Length {
        if !(desktop := FindDesktop(number))
            return
        GoToDesktop(desktop)
        OpenWindows(missing, desktop)
    }
    Loop windows.Length {
        window := windows[-A_Index]      ; the tasks come last and get the focus
        if !window.handle
            continue
        WinActivate(window.handle)
        if WinWaitActive(window.handle, , 2)
            Report("shown", window.title), shown += 1
        else
            Report("problem", window.title ": Windows did not bring the window to the front.")
    }
    if !shown
        ReturnToStart()
}

OpenWindows(windows, desktop) {
    if !windows.Length
        return
    windowsBefore := VisibleChromeWindows()
    for window in windows
        Run(Format('"{}" --app="{}" --user-data-dir="{}" --no-first-run --no-default-browser-check'
            , ChromePath, PageAddress window.path, ProfileFolder))
    giveUpAt := A_TickCount + WINDOW_TIME_LIMIT_MS
    hasFailed := false
    for window in windows {
        title := window.title
        if window.handle := WaitFor(() => FindWindow(title), giveUpAt - A_TickCount)
            PutInPlace(window, desktop, "opened")
        else
            Report("problem", title ": the window did not open, or its page did not load."), hasFailed := true
    }
    if hasFailed
        CloseWindowsWithoutPage(windowsBefore)
}

; A window whose page did not load is not found by its title, so every new try would add one more.
CloseWindowsWithoutPage(windowsBefore) {
    for handle in VisibleChromeWindows()
        if !windowsBefore.Has(handle) && !RegExMatch(WinGetTitle(handle), "^Desktop \d+( tasks| chat)?$")
            WinClose(handle)
}

PutInPlace(window, desktop, resultKind) {
    if !IsOnDesktop(window.handle, desktop) {   ; the user can switch while Chrome starts
        GoToDesktop(desktop)
        MoveToCurrentDesktop(window.handle)
    }
    if !FillsMonitor(window) {
        area := window.monitor
        WinRestore(window.handle)
        WinMove(area.left, area.top, area.right - area.left, area.bottom - area.top, window.handle)
        WinMaximize(window.handle)
    }
    if IsOnDesktop(window.handle, desktop)
        Report(resultKind, window.title)
    else
        Report("problem", window.title ": the window is on another desktop.")
}

ReturnToStart() {
    if !StartDesktop
        return
    GoToDesktop(StartDesktop)
    Sleep 150       ; Windows first chooses the active window itself
    if WinExist("A") != StartWindow && WinExist(StartWindow) && DesktopOfWindow(StartWindow) = StartDesktop
        WinActivate(StartWindow)
}

; ---------- windows ----------

; With one monitor the normal page shows the tasks and the chat together.
WindowsOfDesktop(number, monitors) {
    title := "Desktop " number, path := "/desktop/" number
    if monitors.Length < 2
        return [{ title: title, path: path, monitor: monitors[1], handle: 0 }]
    return [
        { title: title " tasks", path: path "/main", monitor: monitors[1], handle: 0 },
        { title: title " chat", path: path "/side", monitor: monitors[2], handle: 0 }
    ]
}

FindWindow(title) {
    process := FindChromeProcess()
    return process ? WinExist(title " ahk_class Chrome_WidgetWin_1 ahk_pid " process) : 0
}

VisibleChromeWindows() {
    handles := Map()
    if process := FindChromeProcess()
        for handle in WinGetList("ahk_class Chrome_WidgetWin_1 ahk_pid " process)
            if WinGetStyle(handle) & 0x10000000     ; WS_VISIBLE
                handles[handle] := true
    return handles
}

; Chrome keeps one hidden message window per profile, named like the profile folder.
; So only windows of our own profile are found, never those of the user's normal Chrome.
FindChromeProcess() {
    static MESSAGE_WINDOWS := -3
    messageWindow := DllCall("FindWindowEx", "ptr", MESSAGE_WINDOWS, "ptr", 0, "str", "Chrome_MessageWindow", "str", ProfileFolder, "ptr")
    process := 0
    if messageWindow
        DllCall("GetWindowThreadProcessId", "ptr", messageWindow, "uint*", &process)
    return process
}

; ---------- monitors ----------

ReadMonitors() {
    monitors := []
    Loop MonitorGetCount() {
        MonitorGetWorkArea(A_Index, &left, &top, &right, &bottom)
        monitors.Push({ left: left, top: top, right: right, bottom: bottom })
    }
    return monitors
}

; Windows numbers the monitors in any order, so "left" is decided by the position.
SortFromLeft(monitors) {
    sorted := []
    for monitor in monitors {
        position := 1
        while position <= sorted.Length && !IsBefore(monitor, sorted[position])
            position += 1
        sorted.InsertAt(position, monitor)
    }
    return sorted
}

IsBefore(one, other) => one.left < other.left || (one.left = other.left && one.top < other.top)

FillsMonitor(window) {
    static MAXIMIZED := 1
    WinGetPos(&x, &y, &width, &height, window.handle)
    return WinGetMinMax(window.handle) = MAXIMIZED && IsInside(x + width // 2, y + height // 2, window.monitor)
}

IsInside(x, y, area) => x >= area.left && x < area.right && y >= area.top && y < area.bottom

; ---------- virtual desktops ----------

DesktopIds() {
    ids := [], list := RegRead(DesktopsKey(), "VirtualDesktopIDs", "")
    Loop StrLen(list) // 32
        ids.Push(SubStr(list, (A_Index - 1) * 32 + 1, 32))
    return ids
}

CurrentDesktop() => RegRead(DesktopsKey(), "CurrentVirtualDesktop", "")

DesktopsKey() => "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops"

FindDesktop(number, ids := DesktopIds()) {
    if number <= ids.Length
        return ids[number]
    Report("problem", "Desktop " number ": Windows has only " ids.Length " desktops.")
    return ""
}

PositionOf(id, ids) {
    for position, other in ids
        if other = id
            return position
    throw Error("Windows does not list the desktop any more.")
}

GoToDesktop(target) {
    Loop 12 {       ; looks again after every step, because a step can get lost and the user can switch, too
        current := CurrentDesktop()
        if current = target
            return
        WaitForReleasedKeys()
        ids := DesktopIds()
        Send(PositionOf(target, ids) > PositionOf(current, ids) ? "#^{Right}" : "#^{Left}")
        WaitFor(() => CurrentDesktop() != current, SWITCH_TIME_LIMIT_MS)
    }
    throw Error("Windows did not switch to the other desktop.")
}

; Windows ignores the switch while for example Shift is held.
WaitForReleasedKeys(isKeyHeld := IsAnyKeyHeld, timeLimitMs := KEYS_TIME_LIMIT_MS) {
    if !WaitFor(() => !isKeyHeld(), timeLimitMs)
        throw Error("Stopped, because a key or a mouse button was held down for " Round(timeLimitMs / 1000) " seconds.")
}

IsAnyKeyHeld() {
    Loop 254
        if DllCall("GetAsyncKeyState", "int", A_Index, "short") & 0x8000
            return true
    return false
}

; The desktop of a new window can be unknown for a moment.
IsOnDesktop(handle, desktop) {
    WaitFor(() => IsDesktopKnown(DesktopOfWindow(handle)), 1000)
    return DesktopOfWindow(handle) = desktop
}

IsDesktopKnown(id) => id != "" && id != "00000000000000000000000000000000"

; Windows puts a window that was hidden and appears again on the current desktop.
MoveToCurrentDesktop(handle) {
    Critical "On"       ; the time limit must not end the script while the window is hidden
    WinHide(handle)
    Sleep 200
    WinShow(handle)
    Critical "Off"
}

DesktopOfWindow(handle) {
    static desktopManager := ComObject("{aa509086-5ca9-4c25-8f95-589d3c07b48a}", "{a5cd92ff-29be-454c-8d04-d82879fb3f1b}")
    static GET_WINDOW_DESKTOP_ID := 4
    bytes := Buffer(16, 0), id := ""
    try ComCall(GET_WINDOW_DESKTOP_ID, desktopManager, "ptr", handle, "ptr", bytes)
    Loop 16
        id .= Format("{:02X}", NumGet(bytes, A_Index - 1, "uchar"))
    return id
}

; Returns what `condition` returns as soon as it is true, or 0 after the time limit.
WaitFor(condition, timeLimitMs) {
    giveUpAt := A_TickCount + timeLimitMs
    while !(result := condition()) {
        if A_TickCount >= giveUpAt
            return 0
        Sleep 10
    }
    return result
}
