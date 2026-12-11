; Moves between Windows desktops and windows without the arrow keys and the Windows key:
;   Ctrl+Alt+H / Ctrl+Alt+L   previous / next desktop
;   Ctrl+Alt+J / Ctrl+Alt+K   next / previous window on this desktop
#Requires AutoHotkey v2.0
#SingleInstance Force
#NoTrayIcon

DESKTOPS_KEY := "HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops"
DWMWA_CLOAKED := 14
WS_EX_TOOLWINDOW := 0x80
WS_EX_APPWINDOW := 0x40000
WS_EX_NOACTIVATE := 0x8000000

if A_Args.Length && A_Args[1] = "list" {
    for hwnd in FindWindows()
        FileAppend(WinGetProcessName(hwnd) "`n", "*")
    ExitApp()
}

^!h::SwitchDesktop("Left")
^!l::SwitchDesktop("Right")
^!j::ActivateNeighbour(1)
^!k::ActivateNeighbour(-1)

; Presses Windows' own shortcut. Windows sometimes ignores it while other keys are held, so it is repeated once.
SwitchDesktop(direction) {
    before := CurrentDesktop()
    if before = (direction = "Left" ? SubStr(AllDesktops(), 1, 32) : SubStr(AllDesktops(), -32))
        return
    Loop 2 {
        Send("#^{" direction "}")
        waitUntil := A_TickCount + 500
        while A_TickCount < waitUntil {
            if CurrentDesktop() != before
                return
            Sleep(10)
        }
    }
}

CurrentDesktop() => RegRead(DESKTOPS_KEY, "CurrentVirtualDesktop")
; All ids in their order, 32 characters each
AllDesktops() => RegRead(DESKTOPS_KEY, "VirtualDesktopIDs")

ActivateNeighbour(step) {
    windows := FindWindows()
    if !windows.Length
        return
    current := IndexOf(windows, WinExist("A"))
    ; Without an active window in the list, "next" is the first one and "previous" the last one
    next := current ? Mod(current - 1 + step + windows.Length, windows.Length) + 1 : (step > 0 ? 1 : windows.Length)
    try WinActivate(windows[next])
}

; The windows of this desktop that are not minimized. Always in the same order, so that pressing the key again
; goes on to the next one instead of back to the last one.
FindWindows() {
    handles := ""
    for hwnd in WinGetList() {
        try {
            if IsSwitchable(hwnd)
                handles .= hwnd "`n"
        }
    }
    found := []
    for hwnd in StrSplit(Sort(RTrim(handles, "`n"), "N"), "`n")
        if hwnd
            found.Push(Integer(hwnd))
    return found
}

IsSwitchable(hwnd) {
    style := WinGetExStyle(hwnd)
    if WinGetTitle(hwnd) = "" || WinGetMinMax(hwnd) = -1 || style & WS_EX_NOACTIVATE
        return false
    if WinGetClass(hwnd) = "Progman"
        return false
    ; Like Alt+Tab: no tool windows and no dialogs that belong to another window, unless they ask for a place in the taskbar
    isSecondary := style & WS_EX_TOOLWINDOW || DllCall("GetWindow", "ptr", hwnd, "uint", 4, "ptr")
    if isSecondary && !(style & WS_EX_APPWINDOW)
        return false
    ; Windows on other desktops are "cloaked": they exist, but are not shown
    cloaked := 0
    DllCall("dwmapi\DwmGetWindowAttribute", "ptr", hwnd, "uint", DWMWA_CLOAKED, "int*", &cloaked, "uint", 4)
    return !cloaked
}

IndexOf(list, value) {
    for index, item in list
        if item = value
            return index
    return 0
}
