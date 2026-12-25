const express = require('express');
const cors = require('cors');
const WebSocket = require('ws');
const { spawn } = require('child_process');
const { v4: uuidv4 } = require('uuid');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { LOOPBACK_HOST, corsOptions, isAllowedRequest, requireLocalAccess } = require('./localAccess');
const createWorkRouter = require('./work/router');
const createSessionsRouter = require('./sessions/router');
const { watchWorkFiles } = require('./work/workChanges');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, verifyClient: ({ req }) => isAllowedRequest(req) });

const PORT = process.env.PORT || 3456;

// Cross-platform detection
const isWindows = os.platform() === 'win32';
const isLinux = os.platform() === 'linux';
const isMac = os.platform() === 'darwin';

// Ensure user_data directory exists
const USER_DATA_DIR = path.join(__dirname, '..', 'user_data');
const WORKSPACES_DIR = path.join(USER_DATA_DIR, 'workspaces');
const SETTINGS_FILE = path.join(USER_DATA_DIR, 'settings.json');
const GLOBAL_PATHS_FILE = path.join(USER_DATA_DIR, 'global_paths.json');
const SECRET_KEYS_FILE = path.join(USER_DATA_DIR, 'secret_keys.json');
const SECRETS_DIR = path.join(USER_DATA_DIR, 'secrets');
const SECRET_VALUES_FILE = path.join(SECRETS_DIR, 'values.json');

if (!fs.existsSync(WORKSPACES_DIR)) {
  fs.mkdirSync(WORKSPACES_DIR, { recursive: true });
}

// Ensure secrets directory exists
if (!fs.existsSync(SECRETS_DIR)) {
  fs.mkdirSync(SECRETS_DIR, { recursive: true });
}

// Default workspace setup
const DEFAULT_WS_NAME = 'Default';
const DEFAULT_WS_DIR = path.join(WORKSPACES_DIR, DEFAULT_WS_NAME);
if (!fs.existsSync(DEFAULT_WS_DIR)) {
  fs.mkdirSync(DEFAULT_WS_DIR, { recursive: true });
}

// Load settings or set defaults
let settings = { currentWorkspace: DEFAULT_WS_NAME };
if (fs.existsSync(SETTINGS_FILE)) {
  try {
    settings = readJsonFileSync(SETTINGS_FILE);
  } catch (e) {
    console.error('Error loading settings:', e);
  }
}

function readJsonFileSync(filePath) {
  let content = fs.readFileSync(filePath, 'utf8');
  // Strip UTF-8 BOM if present
  if (content.charCodeAt(0) === 0xFEFF) {
    content = content.slice(1);
  }
  return JSON.parse(content);
}

function getScriptsFilePath(workspaceName) {
  return path.join(WORKSPACES_DIR, workspaceName || settings.currentWorkspace, 'scripts.json');
}

function getGlobalPaths() {
  if (fs.existsSync(GLOBAL_PATHS_FILE)) {
    try {
      return readJsonFileSync(GLOBAL_PATHS_FILE);
    } catch (e) {
      console.error('Error loading global paths:', e);
    }
  }
  return [];
}

function getSecretKeys() {
  if (fs.existsSync(SECRET_KEYS_FILE)) {
    try {
      return readJsonFileSync(SECRET_KEYS_FILE);
    } catch (e) {
      console.error('Error loading secret keys:', e);
    }
  }
  return [];
}

function getSecretValues() {
  if (fs.existsSync(SECRET_VALUES_FILE)) {
    try {
      return readJsonFileSync(SECRET_VALUES_FILE);
    } catch (e) {
      console.error('Error loading secret values:', e);
    }
  }
  return {};
}

function saveSecretKeys(keys) {
  fs.writeFileSync(SECRET_KEYS_FILE, JSON.stringify(keys, null, 2), 'utf8');
}

function saveSecretValues(values) {
  fs.writeFileSync(SECRET_VALUES_FILE, JSON.stringify(values, null, 2), 'utf8');
}

app.use(requireLocalAccess);
app.use(cors(corsOptions));
app.use(express.json());

function sendToAllPages(message) {
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message));
  });
}
app.use('/api/work', createWorkRouter({ broadcast: sendToAllPages }));
app.use('/api/sessions', createSessionsRouter({ broadcast: sendToAllPages }));
watchWorkFiles({ broadcast: sendToAllPages });

// Endpoint to read files by absolute path
app.post('/api/read-files', async (req, res) => {
  console.log('Received /api/read-files request:', req.body.paths?.length, 'paths');
  const { paths } = req.body;
  if (!Array.isArray(paths)) {
    return res.status(400).json({ error: 'Paths must be an array' });
  }

  const results = [];
  for (const filePath of paths) {
    if (!filePath || filePath.trim() === '') continue;
    
    try {
      const normalizedPath = filePath.trim();
      if (fs.existsSync(normalizedPath)) {
        const stats = fs.statSync(normalizedPath);
        if (stats.isFile()) {
          const content = fs.readFileSync(normalizedPath, 'utf8');
          results.push({
            path: normalizedPath,
            content: content,
            success: true
          });
        } else if (stats.isDirectory()) {
          // For now, let's keep it simple and just report it's a directory
          // or we could recursively read it. The user asked for "paths to files".
          results.push({
            path: normalizedPath,
            error: 'Paths to directories are not supported in this box. Please use drag & drop for folders.',
            success: false
          });
        }
      } else {
        results.push({
          path: normalizedPath,
          error: 'File not found',
          success: false
        });
      }
    } catch (error) {
      results.push({
        path: filePath,
        error: error.message,
        success: false
      });
    }
  }
  res.json({ results });
});

// Review reports (markdown files written by review agents into user_data/reviews)
const REVIEWS_DIR = path.join(USER_DATA_DIR, 'reviews');

function listReviewFiles() {
  if (!fs.existsSync(REVIEWS_DIR)) return [];
  return fs.readdirSync(REVIEWS_DIR)
    .filter(name => name.toLowerCase().endsWith('.md'))
    .map(name => {
      const stats = fs.statSync(path.join(REVIEWS_DIR, name));
      return { name, mtime: stats.mtimeMs, size: stats.size };
    })
    // File names start with a date, so a descending name sort puts the latest review first
    .sort((a, b) => b.name.localeCompare(a.name));
}

app.get('/api/reviews', (req, res) => {
  try {
    res.json({ files: listReviewFiles() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Decisions that Ondřej sent from a report to a Claude session, so the page and the next review round know them
const DECISIONS_FILE = path.join(REVIEWS_DIR, 'decisions.json');

function readDecisions() {
  if (!fs.existsSync(DECISIONS_FILE)) return [];
  const { decisions } = readJsonFileSync(DECISIONS_FILE);
  return Array.isArray(decisions) ? decisions : [];
}

app.get('/api/reviews/decisions', (req, res) => {
  try {
    res.json({ decisions: readDecisions() });
  } catch (error) {
    res.status(500).json({ error: `decisions.json cannot be read: ${error.message}` });
  }
});

app.post('/api/reviews/decisions', (req, res) => {
  const { thread, pr, topic, threadUrl, report, text, sessionId, sessionTitle, cwd, isNewSession, workspace, taskKey, desktop } = req.body || {};
  const isId = value => Number.isInteger(value) && value > 0;
  // A question of the report without a thread is known by its PR and its text (`topic`)
  const hasSubject = isId(thread) || (typeof topic === 'string' && topic.trim());
  if (!hasSubject || !isId(pr) || typeof text !== 'string' || !text.trim() || typeof sessionId !== 'string' || !sessionId) {
    return res.status(400).json({ error: 'A decision needs "thread" or "topic", and "pr", "text" and "sessionId".' });
  }
  try {
    const decision = {
      thread: isId(thread) ? thread : null, pr, ...(!isId(thread) && { topic: topic.trim() }),
      threadUrl: String(threadUrl || ''), report: String(report || ''), text: text.trim(),
      sessionId, sessionTitle: String(sessionTitle || ''), cwd: String(cwd || ''), isNewSession: Boolean(isNewSession),
      workspace: workspace || null, taskKey: taskKey || null, desktop: desktop || null, sentAt: new Date().toISOString()
    };
    const decisions = [...readDecisions(), decision];
    fs.mkdirSync(REVIEWS_DIR, { recursive: true });
    fs.writeFileSync(DECISIONS_FILE, JSON.stringify({ decisions }, null, 2), 'utf8');
    res.json({ decision });
  } catch (error) {
    res.status(500).json({ error: `The decision was sent, but it could not be saved in decisions.json: ${error.message}` });
  }
});

app.get('/api/reviews/:name', (req, res) => {
  const { name } = req.params;
  // Only plain .md file names inside the reviews folder, no path traversal
  if (name !== path.basename(name) || !name.toLowerCase().endsWith('.md')) {
    return res.status(400).json({ error: 'Invalid review file name' });
  }
  const filePath = path.join(REVIEWS_DIR, name);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Review file not found' });
  }
  try {
    const stats = fs.statSync(filePath);
    const content = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
    res.json({ name, mtime: stats.mtimeMs, content });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', message: 'PowerShell Backend Service is running' });
});

/**
 * Copies text into the system clipboard (same effect as Ctrl+C over the text).
 * Windows: Set-Clipboard via a hidden STA PowerShell, reading the text from a temp UTF-8 file
 * so that any characters/newlines/length survive intact.
 * Linux/Mac: pipes the text to wl-copy, xclip, xsel or pbcopy (first one available).
 */
async function copyTextToClipboard(text) {
  if (isWindows) {
    const textPath = path.join(os.tmpdir(), `clipboard_${uuidv4()}.txt`);
    fs.writeFileSync(textPath, text, 'utf8');
    const escapedTextPath = textPath.replace(/'/g, "''");
    try {
      await new Promise((resolve, reject) => {
        const psProcess = spawn('powershell.exe', [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy', 'Bypass',
          '-STA',
          '-Command', `Set-Clipboard -Value ([System.IO.File]::ReadAllText('${escapedTextPath}', [System.Text.Encoding]::UTF8))`
        ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

        let stderr = '';
        psProcess.stderr.on('data', chunk => { stderr += chunk.toString(); });
        psProcess.on('error', reject);
        psProcess.on('exit', code => {
          if (code === 0) resolve();
          else reject(new Error(stderr.trim() || `Set-Clipboard exited with code ${code}`));
        });
      });
    } finally {
      try { fs.unlinkSync(textPath); } catch (e) {}
    }
    return;
  }

  const candidates = isMac
    ? [{ cmd: 'pbcopy', args: [] }]
    : [
        { cmd: 'wl-copy', args: [] },
        { cmd: 'xclip', args: ['-selection', 'clipboard'] },
        { cmd: 'xsel', args: ['--clipboard', '--input'] }
      ];

  for (const candidate of candidates) {
    if (!(await checkCommandExists(candidate.cmd))) continue;
    await new Promise((resolve, reject) => {
      // xclip/wl-copy fork a child that keeps serving the selection, so wait for 'exit' (not 'close')
      const proc = spawn(candidate.cmd, candidate.args, { stdio: ['pipe', 'ignore', 'ignore'] });
      proc.on('error', reject);
      proc.on('exit', code => {
        if (code === 0) resolve();
        else reject(new Error(`${candidate.cmd} exited with code ${code}`));
      });
      proc.stdin.end(text, 'utf8');
    });
    return;
  }

  throw new Error('No clipboard tool found. Install wl-clipboard, xclip or xsel.');
}

// Execute script endpoint (for external tools like AHK)
app.post('/api/execute', async (req, res) => {
  console.log('Received /api/execute request');
  const { script, scriptName, restoreFocus, scriptBase64, runInBackground, scriptType } = req.body;

  let scriptContent = script;
  if (scriptBase64) {
    try {
      scriptContent = Buffer.from(scriptBase64, 'base64').toString('utf8');
      console.log(`Decoded base64 script: ${scriptName}`);
    } catch (e) {
      console.error('Base64 decode error:', e);
      return res.status(400).json({ error: 'Invalid base64 script content' });
    }
  }

  if (!scriptContent) {
    console.error('No script content provided');
    return res.status(400).json({ error: 'Script content is required' });
  }

  if (scriptType === 'url') {
    // Open a page in the default browser (e.g. the built-in "Review Viewer" launcher entry)
    const url = scriptContent.trim();
    const opener = isWindows
      ? { cmd: 'cmd.exe', args: ['/c', 'start', '', url] }
      : { cmd: isMac ? 'open' : 'xdg-open', args: [url] };
    spawn(opener.cmd, opener.args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    return res.json({ success: true, message: `Opened ${url}` });
  }

  if (scriptType === 'clipboard') {
    try {
      await copyTextToClipboard(replacePathAliases(scriptContent));
      console.log(`Copied text of "${scriptName}" to clipboard`);
      return res.json({ success: true, message: 'Text copied to clipboard' });
    } catch (error) {
      console.error('Error copying to clipboard via HTTP:', error);
      return res.status(500).json({ error: error.message });
    }
  }

  try {
    const sessionId = uuidv4();
    const processedScript = replacePathAliases(scriptContent);

    // Check for unreplaced template variables
    const unreplacedVars = findUnreplacedVariables(processedScript);
    if (unreplacedVars.length > 0) {
      console.warn(`WARNING: Script "${scriptName}" has unresolved template variables: ${unreplacedVars.join(', ')}`);
      console.warn('These variables are not defined in Path Manager (global_paths.json) or Secret Manager (secrets/values.json).');
    }

    if (isWindows) {
      // Windows-specific execution
      await executeScriptWindows(sessionId, processedScript, scriptName, restoreFocus, runInBackground, res);
    } else {
      // Linux/Mac execution
      await executeScriptUnix(sessionId, processedScript, scriptName, runInBackground, res);
    }

  } catch (error) {
    console.error('Error executing script via HTTP:', error);
    res.status(500).json({ error: error.message });
  }
});

// Windows-specific script execution (HTTP endpoint)
async function executeScriptWindows(sessionId, processedScript, scriptName, restoreFocus, runInBackground, res) {
  // Prepare focus restoration code
  let focusRestoreCode = '';
  if (restoreFocus) {
    try {
      const lastWindowFile = path.join(USER_DATA_DIR, 'last_active_window.txt');
      if (fs.existsSync(lastWindowFile)) {
        const lastHwnd = fs.readFileSync(lastWindowFile, 'utf8').trim();
        if (lastHwnd) {
          console.log(`Preparing focus restore for HWND: ${lastHwnd}`);
          focusRestoreCode = `
    # Restore focus to previous window
    try {
        $sig = '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);'
        $type = Add-Type -MemberDefinition $sig -Name Win32 -Namespace Win32 -PassThru
        $hwnd = [IntPtr]::new(${lastHwnd})
        $null = $type::SetForegroundWindow($hwnd)
        Write-Host "Restored focus to previous window" -ForegroundColor Gray
    } catch {
        Write-Host "Failed to restore focus: $_" -ForegroundColor DarkGray
    }
`;
        }
      }
    } catch (e) {
      console.error('Error preparing focus restore:', e);
    }
  }

  const tempDir = os.tmpdir();
  const scriptFileName = `ps_script_${sessionId}.ps1`;
  const userScriptFileName = `ps_user_${sessionId}.ps1`;
  const batchFileName = `run_script_${sessionId}.bat`;
  const scriptPath = path.join(tempDir, scriptFileName);
  const userScriptPath = path.join(tempDir, userScriptFileName);
  const batchPath = path.join(tempDir, batchFileName);

  // Check for unreplaced template variables in the script
  const unreplacedVars = findUnreplacedVariables(processedScript);
  let unreplacedWarningPs = '';
  if (unreplacedVars.length > 0) {
    const varList = unreplacedVars.map(v => `{{${v}}}`).join(', ');
    unreplacedWarningPs = `
Write-Host "" 
Write-Host "========== WARNING: UNRESOLVED TEMPLATE VARIABLES =========" -ForegroundColor Red
Write-Host "The following template variables were NOT replaced:" -ForegroundColor Red
Write-Host "  ${varList}" -ForegroundColor Yellow
Write-Host "" -ForegroundColor Red
Write-Host "These variables are not defined in Path Manager or Secret Manager." -ForegroundColor Red
Write-Host "PowerShell interprets unreplaced {{VAR}} as script blocks," -ForegroundColor Red
Write-Host "which causes 'Cannot evaluate parameter' errors." -ForegroundColor Red
Write-Host "" -ForegroundColor Red
Write-Host "To fix: Add these aliases in the Path Manager page" -ForegroundColor Cyan
Write-Host "        or add secrets in the Secret Manager page." -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Red
Write-Host ""
throw "Script aborted: unresolved template variables: ${varList}"
`;
  }

  // Write user script to a separate file to avoid template interpolation issues
  // Prepend warning about unreplaced variables if any were found
  fs.writeFileSync(userScriptPath, unreplacedWarningPs + processedScript, 'utf8');

  // Escape the path for PowerShell
  const escapedUserScriptPath = userScriptPath.replace(/'/g, "''");
  const safeScriptName = (scriptName || 'Unnamed Script').replace(/[`$"]/g, '');

  if (runInBackground) {
    // Background execution - simple wrapper, hidden window
    const psScriptBackground = `# PowerShell Script: ${safeScriptName}
# Generated by PowerShell Manager (Background Mode)
# Refresh PATH to pick up newly installed tools
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
try {
    . '${escapedUserScriptPath}'
    ${focusRestoreCode}
} catch {
    $errorMsg = "Error in ${safeScriptName}: $($_.Exception.Message)"
    Write-Error $errorMsg
}
`;

    fs.writeFileSync(scriptPath, psScriptBackground, 'utf8');
    console.log('Created background PowerShell script:', scriptPath);

    // Launch PowerShell hidden in background with -STA for clipboard support
    const psProcess = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-STA',
      '-File', scriptPath
    ], {
      detached: true,
      stdio: 'ignore'
    });

    psProcess.unref();

    setTimeout(() => {
      try {
        if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
        if (fs.existsSync(userScriptPath)) fs.unlinkSync(userScriptPath);
      } catch (e) {}
    }, 60000);

    res.json({ success: true, message: 'Script running in background' });
  } else {
    // Normal execution - visible console window
    const psScript = `# PowerShell Script: ${safeScriptName}
# Refresh PATH to pick up newly installed tools
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
$Host.UI.RawUI.WindowTitle = "PowerShell Manager - ${safeScriptName}"
try {
    . '${escapedUserScriptPath}'
${focusRestoreCode}
    Write-Host "=== Completed ===" -ForegroundColor Green
} catch {
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}
Write-Host "Press any key to close..." -ForegroundColor Yellow
try { $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown") } catch { Read-Host "Press Enter" }
`;

    const batchContent = `@echo off
title PowerShell Manager - ${safeScriptName}
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"
`;

    fs.writeFileSync(scriptPath, psScript, 'utf8');
    fs.writeFileSync(batchPath, batchContent, 'utf8');

    console.log(`Spawning batch file: ${batchPath}`);
    const psProcess = spawn('cmd.exe', ['/c', 'start', 'cmd.exe', '/k', batchPath], {
      detached: true,
      stdio: 'ignore'
    });

    setTimeout(() => {
      try {
        if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
        if (fs.existsSync(userScriptPath)) fs.unlinkSync(userScriptPath);
        if (fs.existsSync(batchPath)) fs.unlinkSync(batchPath);
      } catch (e) {}
    }, 60000);

    psProcess.unref();
    res.json({ success: true, message: 'Script started' });
  }
}

// Linux/Mac script execution (HTTP endpoint)
async function executeScriptUnix(sessionId, processedScript, scriptName, runInBackground, res) {
  const tempDir = os.tmpdir();
  const scriptFileName = `ps_script_${sessionId}.ps1`;
  const shellFileName = `run_script_${sessionId}.sh`;
  const scriptPath = path.join(tempDir, scriptFileName);
  const shellPath = path.join(tempDir, shellFileName);

  // Check if pwsh (PowerShell Core) is available
  const pwshAvailable = await checkCommandExists('pwsh');

  if (pwshAvailable) {
    // Use PowerShell Core on Linux
    const psScript = `# PowerShell Script: ${scriptName || 'Unnamed Script'}
Write-Host "PowerShell Manager - ${scriptName || 'Unnamed Script'}" -ForegroundColor Cyan
Write-Host "===================================================" -ForegroundColor Cyan
try {
${processedScript}
    Write-Host "=== Completed ===" -ForegroundColor Green
} catch {
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}
Write-Host "Press Enter to close..." -ForegroundColor Yellow
Read-Host
`;

    const shellContent = `#!/bin/bash
# PowerShell Manager - ${scriptName || 'Unnamed Script'}
pwsh -NoProfile -File "${scriptPath}"
`;

    fs.writeFileSync(scriptPath, psScript, 'utf8');
    fs.writeFileSync(shellPath, shellContent, { mode: 0o755, encoding: 'utf8' });

    // Try to launch in a new terminal window
    const terminalProcess = launchInTerminal(shellPath, scriptName);

    setTimeout(() => {
      try {
        if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
        if (fs.existsSync(shellPath)) fs.unlinkSync(shellPath);
      } catch (e) {}
    }, 60000);

    if (terminalProcess) {
      terminalProcess.unref();
    }
    res.json({ success: true, message: 'Script started with PowerShell Core' });
  } else {
    // Fallback: convert PowerShell script to bash (basic translation for simple scripts)
    const bashScript = convertPowerShellToBash(processedScript, scriptName);

    fs.writeFileSync(shellPath, bashScript, { mode: 0o755, encoding: 'utf8' });

    const terminalProcess = launchInTerminal(shellPath, scriptName);

    setTimeout(() => {
      try {
        if (fs.existsSync(shellPath)) fs.unlinkSync(shellPath);
      } catch (e) {}
    }, 60000);

    if (terminalProcess) {
      terminalProcess.unref();
    }
    res.json({ success: true, message: 'Script started (converted to bash - pwsh not available)' });
  }
}

// Check if a command exists
function checkCommandExists(command) {
  return new Promise((resolve) => {
    const { exec } = require('child_process');
    exec(`which ${command}`, (error) => {
      resolve(!error);
    });
  });
}

// Launch script in a terminal emulator
function launchInTerminal(scriptPath, scriptName) {
  const title = `PowerShell Manager - ${scriptName || 'Unnamed Script'}`;

  // Try various terminal emulators in order of preference
  const terminals = [
    // GNOME Terminal
    { cmd: 'gnome-terminal', args: ['--title', title, '--', scriptPath] },
    // Konsole (KDE)
    { cmd: 'konsole', args: ['--title', title, '-e', scriptPath] },
    // xfce4-terminal
    { cmd: 'xfce4-terminal', args: ['--title', title, '-e', scriptPath] },
    // xterm
    { cmd: 'xterm', args: ['-title', title, '-e', scriptPath] },
    // mate-terminal
    { cmd: 'mate-terminal', args: ['--title', title, '-e', scriptPath] },
    // tilix
    { cmd: 'tilix', args: ['-t', title, '-e', scriptPath] },
    // alacritty
    { cmd: 'alacritty', args: ['--title', title, '-e', scriptPath] },
    // kitty
    { cmd: 'kitty', args: ['--title', title, scriptPath] },
    // macOS Terminal
    { cmd: 'open', args: ['-a', 'Terminal', scriptPath] },
  ];

  for (const term of terminals) {
    try {
      const process = spawn(term.cmd, term.args, {
        detached: true,
        stdio: 'ignore'
      });
      console.log(`Launched in terminal: ${term.cmd}`);
      return process;
    } catch (e) {
      // Try next terminal
    }
  }

  // Fallback: run directly without terminal (output won't be visible)
  console.log('No terminal emulator found, running script directly');
  const process = spawn(scriptPath, [], {
    detached: true,
    stdio: 'ignore'
  });
  return process;
}

// Basic PowerShell to Bash conversion (for simple scripts)
function convertPowerShellToBash(psScript, scriptName) {
  let bashScript = `#!/bin/bash
# PowerShell Manager - ${scriptName || 'Unnamed Script'}
# Note: This script was auto-converted from PowerShell. Complex PS commands may not work.
echo "PowerShell Manager - ${scriptName || 'Unnamed Script'}"
echo "==================================================="
echo ""

`;

  // Basic conversions
  let converted = psScript
    // Write-Host -> echo
    .replace(/Write-Host\s+"([^"]+)"(?:\s+-ForegroundColor\s+\w+)?/gi, 'echo "$1"')
    .replace(/Write-Host\s+'([^']+)'(?:\s+-ForegroundColor\s+\w+)?/gi, "echo '$1'")
    // Write-Output -> echo
    .replace(/Write-Output\s+"([^"]+)"/gi, 'echo "$1"')
    .replace(/Write-Output\s+'([^']+)'/gi, "echo '$1'")
    // Set-Location / cd
    .replace(/Set-Location\s+["']?([^"'\s]+)["']?/gi, 'cd "$1"')
    // Get-Location -> pwd
    .replace(/Get-Location/gi, 'pwd')
    // Get-ChildItem -> ls
    .replace(/Get-ChildItem(?:\s+-Path)?\s+["']?([^"'\s|]+)["']?/gi, 'ls -la "$1"')
    .replace(/Get-ChildItem/gi, 'ls -la')
    // Remove-Item -> rm
    .replace(/Remove-Item\s+-Recurse\s+-Force\s+["']?([^"'\s]+)["']?/gi, 'rm -rf "$1"')
    .replace(/Remove-Item\s+["']?([^"'\s]+)["']?/gi, 'rm "$1"')
    // Copy-Item -> cp
    .replace(/Copy-Item\s+["']?([^"'\s]+)["']?\s+["']?([^"'\s]+)["']?/gi, 'cp "$1" "$2"')
    // New-Item -ItemType Directory -> mkdir
    .replace(/New-Item\s+-ItemType\s+Directory\s+-Path\s+["']?([^"'\s]+)["']?/gi, 'mkdir -p "$1"')
    // $env:VAR -> $VAR
    .replace(/\$env:(\w+)/gi, '$$1')
    // Comments
    .replace(/^(\s*)#/gm, '$1#');

  bashScript += converted;
  bashScript += `
echo ""
echo "=== Completed ==="
echo "Press Enter to close..."
read
`;

  return bashScript;
}

// Store running AutoHotkey / sxhkd scripts
// Windows: scriptId -> { process, scriptPath }
// Linux:   scriptId -> { fragmentPath }
const runningAHKScripts = new Map();

// Linux sxhkd management
const SXHKD_CONFIG_DIR = path.join(os.tmpdir(), 'llm-tools-sxhkd-fragments');
const SXHKD_COMPOSED_CONFIG = path.join(os.tmpdir(), 'llm-tools-sxhkdrc');
let sxhkdDaemonProcess = null;

/**
 * Check whether the given path points to an executable file or alias.
 */
function pathPointsToExecutable(filePath) {
  if (!filePath) return false;
  try {
    const stats = fs.lstatSync(filePath);
    return stats.isFile() || stats.isSymbolicLink();
  } catch (err) {
    // On Windows, Microsoft Store app execution aliases return EACCES on lstat
    // but are still valid executables that can be spawned.
    if (err.code === 'EACCES' && process.platform === 'win32') {
      return true;
    }
    return false;
  }
}

/**
 * Try to find an AutoHotkey executable on the local machine.
 * Checks common install directories, PATH entries, Microsoft Store locations,
 * and an optional AUTOHOTKEY_PATH env override.
 * @returns {string|null} Full path to the AutoHotkey executable or null if not found.
 */
function findAutoHotkeyExecutable() {
  // Prioritize v2 executables and specific architectures to avoid the launcher prompt
  const candidateFileNames = [
    'AutoHotkey64.exe',
    'AutoHotkey32.exe',
    'AutoHotkey.exe',
    'AutoHotkeyU64.exe',
    'AutoHotkeyU32.exe',
    'AutoHotkeyUX.exe',
    'AutoHotkeyV2.exe',
    'AutoHotkeyV1.exe'
  ];

  const directoriesToCheck = new Set();

  const addDirectory = (dirPath) => {
    if (dirPath && typeof dirPath === 'string' && dirPath.trim()) {
      directoriesToCheck.add(dirPath.trim());
    }
  };

  // Allow explicit override for custom installs or portable versions
  const configuredPath = (process.env.AUTOHOTKEY_PATH || '').trim();
  if (configuredPath) {
    const normalized = configuredPath.replace(/^"(.*)"$/, '$1');
    if (pathPointsToExecutable(normalized)) {
      return normalized;
    }
    addDirectory(normalized);
  }

  const baseInstallRoots = [
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : null
  ].filter(Boolean);

  // Prioritize v2 directory
  const autoHotkeySubDirs = [
    path.join('AutoHotkey', 'v2'),
    'AutoHotkey',
    '',
    path.join('AutoHotkey', 'v1'),
    path.join('AutoHotkey', 'UX')
  ];

  for (const root of baseInstallRoots) {
    for (const subDir of autoHotkeySubDirs) {
      addDirectory(subDir ? path.join(root, subDir) : root);
    }
  }

  if (process.env.LOCALAPPDATA) {
    addDirectory(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps'));

    const packagesDir = path.join(process.env.LOCALAPPDATA, 'Packages');
    try {
      const packages = fs.readdirSync(packagesDir, { withFileTypes: true });
      for (const pkg of packages) {
        if (!pkg.isDirectory()) continue;
        if (!pkg.name.toLowerCase().includes('autohotkey')) continue;

        const pkgRoot = path.join(packagesDir, pkg.name, 'LocalCache', 'Local', 'Microsoft', 'WritablePackageRoot', 'VFS');
        addDirectory(path.join(pkgRoot, 'ProgramFilesX64', 'AutoHotkey'));
        addDirectory(path.join(pkgRoot, 'ProgramFilesX64', 'AutoHotkey', 'v2'));
        addDirectory(path.join(pkgRoot, 'ProgramFilesX64', 'AutoHotkey', 'v1'));
        addDirectory(path.join(pkgRoot, 'ProgramFiles', 'AutoHotkey'));
        addDirectory(path.join(pkgRoot, 'ProgramFiles', 'AutoHotkey', 'v2'));
        addDirectory(path.join(pkgRoot, 'ProgramFiles', 'AutoHotkey', 'v1'));
      }
    } catch {
      // Packages directory may be inaccessible in some environments
    }
  }

  if (process.env.PATH) {
    for (const pathEntry of process.env.PATH.split(path.delimiter)) {
      addDirectory(pathEntry);
    }
  }

  for (const dir of directoriesToCheck) {
    if (!dir) continue;
    for (const fileName of candidateFileNames) {
      const candidatePath = path.join(dir, fileName);
      if (pathPointsToExecutable(candidatePath)) {
        return candidatePath;
      }
    }
  }

  return null;
}

/**
 * Try to find the sxhkd executable on a Linux machine.
 * Checks SXHKD_PATH env override, then PATH entries, then common locations.
 * @returns {string|null} Full path to sxhkd or null if not found.
 */
function findSxhkdExecutable() {
  const configuredPath = (process.env.SXHKD_PATH || '').trim();
  if (configuredPath && pathPointsToExecutable(configuredPath)) {
    return configuredPath;
  }

  if (process.env.PATH) {
    for (const dir of process.env.PATH.split(path.delimiter)) {
      const candidate = path.join(dir, 'sxhkd');
      if (pathPointsToExecutable(candidate)) {
        return candidate;
      }
    }
  }

  const commonPaths = ['/usr/bin/sxhkd', '/usr/local/bin/sxhkd', '/usr/sbin/sxhkd'];
  for (const p of commonPaths) {
    if (pathPointsToExecutable(p)) return p;
  }

  return null;
}

/**
 * Read all sxhkd fragment files and compose them into a single config file.
 * @returns {number} Number of active fragments.
 */
function composeSxhkdConfig() {
  if (!fs.existsSync(SXHKD_CONFIG_DIR)) {
    fs.mkdirSync(SXHKD_CONFIG_DIR, { recursive: true });
  }

  const fragments = fs.readdirSync(SXHKD_CONFIG_DIR)
    .filter(f => f.startsWith('fragment_') && f.endsWith('.conf'))
    .sort();

  let composed = '# Auto-generated sxhkd config - DO NOT EDIT MANUALLY\n';
  composed += '# Managed by LLM Query Help Tools\n\n';

  for (const frag of fragments) {
    const content = fs.readFileSync(path.join(SXHKD_CONFIG_DIR, frag), 'utf8');
    const scriptId = frag.replace('fragment_', '').replace('.conf', '');
    composed += `# --- Script: ${scriptId} ---\n`;
    composed += content + '\n\n';
  }

  fs.writeFileSync(SXHKD_COMPOSED_CONFIG, composed, 'utf8');
  return fragments.length;
}

/**
 * Start the sxhkd daemon process.
 */
function startSxhkdDaemon(sxhkdPath, ws = null) {
  sxhkdDaemonProcess = spawn(sxhkdPath, ['-c', SXHKD_COMPOSED_CONFIG], {
    detached: false,
    stdio: 'ignore'
  });

  sxhkdDaemonProcess.on('exit', (code) => {
    console.log(`sxhkd daemon exited with code ${code}`);
    sxhkdDaemonProcess = null;
  });

  sxhkdDaemonProcess.on('error', (err) => {
    console.error('sxhkd daemon error:', err.message);
    sxhkdDaemonProcess = null;
  });

  console.log(`Started sxhkd daemon (PID: ${sxhkdDaemonProcess.pid}) with config: ${SXHKD_COMPOSED_CONFIG}`);
}

/**
 * Stop the sxhkd daemon process if running.
 */
function stopSxhkdDaemon() {
  if (sxhkdDaemonProcess && !sxhkdDaemonProcess.killed) {
    try {
      sxhkdDaemonProcess.kill();
    } catch (e) {
      console.log('Error stopping sxhkd daemon:', e.message);
    }
    sxhkdDaemonProcess = null;
  }
}

/**
 * Compose the sxhkd config from fragments and reload or start the daemon.
 * If no fragments remain, the daemon is stopped.
 * @returns {boolean} true if successful.
 */
function reloadOrStartSxhkd(ws = null) {
  const sxhkdPath = findSxhkdExecutable();
  if (!sxhkdPath) {
    const msg = 'sxhkd executable not found. Install sxhkd (sudo apt install sxhkd) or set SXHKD_PATH.';
    console.error(msg);
    if (ws) ws.send(JSON.stringify({ type: 'error', message: msg }));
    return false;
  }

  const fragmentCount = composeSxhkdConfig();

  if (fragmentCount === 0) {
    stopSxhkdDaemon();
    return true;
  }

  if (sxhkdDaemonProcess && !sxhkdDaemonProcess.killed) {
    try {
      process.kill(sxhkdDaemonProcess.pid, 'SIGUSR1');
      console.log('Sent SIGUSR1 to sxhkd to reload config');
    } catch (e) {
      console.error('Failed to signal sxhkd, restarting:', e.message);
      stopSxhkdDaemon();
      startSxhkdDaemon(sxhkdPath, ws);
    }
  } else {
    startSxhkdDaemon(sxhkdPath, ws);
  }
  return true;
}

/**
 * Write script content as an sxhkd config fragment and reload the daemon.
 */
async function runSxhkdFragment(scriptId, processedScript, scriptName, ws) {
  if (!fs.existsSync(SXHKD_CONFIG_DIR)) {
    fs.mkdirSync(SXHKD_CONFIG_DIR, { recursive: true });
  }

  const fragmentPath = path.join(SXHKD_CONFIG_DIR, `fragment_${scriptId}.conf`);
  fs.writeFileSync(fragmentPath, processedScript, 'utf8');
  console.log('Created sxhkd fragment:', fragmentPath);

  runningAHKScripts.set(scriptId, { fragmentPath: fragmentPath });

  const success = reloadOrStartSxhkd(ws);

  if (success && ws) {
    ws.send(JSON.stringify({
      type: 'ahk_start',
      scriptId: scriptId,
      message: `Script "${scriptName}" activated (sxhkd reloaded).`
    }));
  }
}

/**
 * Clean up stale sxhkd fragment files from previous crashes.
 */
function cleanupStaleSxhkdFragments() {
  try {
    if (fs.existsSync(SXHKD_CONFIG_DIR)) {
      const files = fs.readdirSync(SXHKD_CONFIG_DIR);
      for (const f of files) {
        fs.unlinkSync(path.join(SXHKD_CONFIG_DIR, f));
      }
      console.log(`Cleaned up ${files.length} stale sxhkd fragment(s).`);
    }
    if (fs.existsSync(SXHKD_COMPOSED_CONFIG)) {
      fs.unlinkSync(SXHKD_COMPOSED_CONFIG);
    }
  } catch (e) {
    console.log('Error cleaning up stale sxhkd fragments:', e.message);
  }
}

/**
 * Replaces path aliases and secrets in the form of {{ALIAS}} with their actual values.
 * Path aliases are defined globally, secrets are stored locally (not in git).
 */
function replacePathAliases(scriptContent) {
  try {
    const paths = getGlobalPaths();
    const secretValues = getSecretValues();

    let processedContent = scriptContent;

    // Handle paths if it's an array (new format)
    if (Array.isArray(paths)) {
      paths.forEach(p => {
        if (p.alias && p.path) {
          const escapedAlias = p.alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const regex = new RegExp(`{{${escapedAlias}}}`, 'g');
          // Use a function as the second argument to avoid special handling of $ in the path
          processedContent = processedContent.replace(regex, () => p.path);
        }
      });
    }
    // Handle paths if it's an object (legacy/alternative format)
    else if (typeof paths === 'object') {
      for (const [alias, actualPath] of Object.entries(paths)) {
        const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`{{${escapedAlias}}}`, 'g');
        processedContent = processedContent.replace(regex, () => actualPath);
      }
    }

    // Replace secrets
    if (secretValues && typeof secretValues === 'object') {
      for (const [key, value] of Object.entries(secretValues)) {
        if (value) {
          const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const regex = new RegExp(`{{${escapedKey}}}`, 'g');
          processedContent = processedContent.replace(regex, () => value);
        }
      }
    }

    return processedContent;
  } catch (error) {
    console.error('Error replacing path aliases:', error);
    return scriptContent;
  }
}

/**
 * Checks for any remaining unreplaced {{VARIABLE}} placeholders in the script content.
 * Returns an array of variable names that were not resolved.
 */
function findUnreplacedVariables(scriptContent) {
  const matches = scriptContent.match(/\{\{([^}]+)\}\}/g);
  if (!matches) return [];
  // Extract unique variable names (without the {{ }})
  const varNames = [...new Set(matches.map(m => m.replace(/^\{\{|\}\}$/g, '')))];
  return varNames;
}

/**
 * Renames a path alias globally and updates all scripts in all workspaces.
 */
async function handleRenamePathAlias(ws, data) {
  const { oldAlias, newAlias } = data;
  
  if (!oldAlias || !newAlias) {
    ws.send(JSON.stringify({ type: 'error', message: 'Missing oldAlias or newAlias' }));
    return;
  }

  try {
    // 1. Update global_paths.json
    let globalPaths = getGlobalPaths();
    let aliasFound = false;

    if (Array.isArray(globalPaths)) {
      globalPaths = globalPaths.map(p => {
        if (p.alias === oldAlias) {
          aliasFound = true;
          return { ...p, alias: newAlias };
        }
        return p;
      });
    }

    if (!aliasFound) {
      ws.send(JSON.stringify({ type: 'error', message: `Alias "${oldAlias}" not found in global paths` }));
      return;
    }

    fs.writeFileSync(GLOBAL_PATHS_FILE, JSON.stringify(globalPaths, null, 2));

    // 2. Update all scripts in all workspaces
    if (fs.existsSync(WORKSPACES_DIR)) {
      const workspaces = fs.readdirSync(WORKSPACES_DIR);
      
      for (const workspaceName of workspaces) {
        const scriptsPath = path.join(WORKSPACES_DIR, workspaceName, 'scripts.json');
        
        if (fs.existsSync(scriptsPath)) {
          try {
            const scriptsData = readJsonFileSync(scriptsPath);
            let scriptsChanged = false;

            // Helper to replace alias in script content
            const updateContent = (content) => {
              if (!content) return content;
              const escapedOldAlias = oldAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const regex = new RegExp(`{{${escapedOldAlias}}}`, 'g');
              const newContent = content.replace(regex, `{{${newAlias}}}`);
              if (newContent !== content) {
                scriptsChanged = true;
              }
              return newContent;
            };

            // Update PowerShell scripts
            if (scriptsData.powershell && Array.isArray(scriptsData.powershell)) {
              scriptsData.powershell = scriptsData.powershell.map(s => ({
                ...s,
                content: updateContent(s.content)
              }));
            }

            // Update AHK scripts
            if (scriptsData.ahk && Array.isArray(scriptsData.ahk)) {
              scriptsData.ahk = scriptsData.ahk.map(s => ({
                ...s,
                content: updateContent(s.content)
              }));
            }

            if (scriptsChanged) {
              fs.writeFileSync(scriptsPath, JSON.stringify(scriptsData, null, 2));
              console.log(`Updated scripts in workspace: ${workspaceName}`);
            }
          } catch (err) {
            console.error(`Error updating scripts in workspace ${workspaceName}:`, err);
          }
        }
      }
    }

    ws.send(JSON.stringify({ 
      type: 'alias_renamed', 
      oldAlias, 
      newAlias,
      message: `Successfully renamed alias "${oldAlias}" to "${newAlias}" and updated all scripts.`
    }));

    // Also broadcast the updated global paths to all clients
    const updatedPaths = getGlobalPaths();
    wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({ type: 'global_paths', paths: updatedPaths }));
      }
    });

  } catch (error) {
    console.error('Error renaming path alias:', error);
    ws.send(JSON.stringify({ type: 'error', message: 'Failed to rename alias' }));
  }
}

// WebSocket connection handler
wss.on('connection', (ws) => {
  console.log('Client connected');

  // Send platform info so frontend can adapt labels/placeholders
  ws.send(JSON.stringify({
    type: 'platform_info',
    platform: os.platform(),
    hotkeyEngine: isWindows ? 'autohotkey' : (isLinux ? 'sxhkd' : 'none')
  }));

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message);
      
      switch (data.type) {
        case 'execute':
          await handleScriptExecution(ws, data);
          break;
        case 'ahk_run':
          await handleAHKRun(ws, data);
          break;
        case 'ahk_stop':
          await handleAHKStop(ws, data);
          break;
        case 'ahk_status':
          handleAHKStatus(ws);
          break;
        case 'ahk_register_autostart':
          // Future: handle auto-start registration
          break;
        case 'ahk_unregister_autostart':
          // Future: handle auto-start unregistration
          break;
        case 'save_data':
          handleSaveData(ws, data);
          break;
        case 'load_data':
          handleLoadData(ws);
          break;
        case 'list_workspaces':
          handleListWorkspaces(ws);
          break;
        case 'create_workspace':
          handleCreateWorkspace(ws, data);
          break;
        case 'switch_workspace':
          handleSwitchWorkspace(ws, data);
          break;
        case 'delete_workspace':
          handleDeleteWorkspace(ws, data);
          break;
        case 'rename_path_alias':
          handleRenamePathAlias(ws, data);
          break;
        case 'load_secrets':
          handleLoadSecrets(ws);
          break;
        case 'add_secret_key':
          handleAddSecretKey(ws, data);
          break;
        case 'save_secret_value':
          handleSaveSecretValue(ws, data);
          break;
        case 'delete_secret_key':
          handleDeleteSecretKey(ws, data);
          break;
        default:
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Unknown message type'
          }));
      }
    } catch (error) {
      console.error('Error processing message:', error);
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Error processing request'
      }));
    }
  });

  ws.on('close', () => {
    console.log('Client disconnected');
  });
});

async function handleScriptExecution(ws, data) {
  const sessionId = uuidv4();
  const { script, scriptName, restoreFocus, runInBackground, scriptType } = data;

  if (scriptType === 'clipboard') {
    try {
      await copyTextToClipboard(replacePathAliases(script || ''));
      ws.send(JSON.stringify({
        type: 'execution_complete',
        sessionId,
        message: `Text of "${scriptName || 'Unnamed Script'}" copied to clipboard`
      }));
    } catch (error) {
      console.error('Error copying to clipboard:', error);
      ws.send(JSON.stringify({
        type: 'error',
        sessionId,
        message: `Clipboard error: ${error.message}`
      }));
    }
    return;
  }

  try {
    // Replace path aliases before execution
    const processedScript = replacePathAliases(script);

    // Check for unreplaced template variables and warn the user
    const unreplacedVars = findUnreplacedVariables(processedScript);
    if (unreplacedVars.length > 0) {
      const varList = unreplacedVars.map(v => `{{${v}}}`).join(', ');
      console.warn(`WARNING: Script "${scriptName}" has unresolved template variables: ${varList}`);
      ws.send(JSON.stringify({
        type: 'warning',
        sessionId,
        message: `Warning: The following template variables are not defined and were NOT replaced: ${varList}. ` +
          `Please add them in Path Manager (global_paths.json) or Secret Manager. ` +
          `Unresolved {{VAR}} placeholders will cause PowerShell errors because curly braces are interpreted as script blocks.`
      }));
    }

    // Send execution start message
    const modeText = runInBackground ? 'Running in background' : 'Opening new console window';
    ws.send(JSON.stringify({
      type: 'execution_start',
      sessionId,
      message: `${modeText} for "${scriptName || 'Unnamed Script'}"`
    }));

    if (isWindows) {
      await handleScriptExecutionWindows(ws, sessionId, processedScript, scriptName, restoreFocus, runInBackground);
    } else {
      await handleScriptExecutionUnix(ws, sessionId, processedScript, scriptName, runInBackground);
    }

  } catch (error) {
    console.error('Error executing script:', error);
    ws.send(JSON.stringify({
      type: 'error',
      sessionId,
      message: `Execution error: ${error.message}`
    }));
  }
}

// Windows-specific WebSocket script execution
async function handleScriptExecutionWindows(ws, sessionId, processedScript, scriptName, restoreFocus, runInBackground = false) {
  const tempDir = os.tmpdir();
  const scriptFileName = `ps_script_${sessionId}.ps1`;
  const userScriptFileName = `ps_user_${sessionId}.ps1`;
  const batchFileName = `run_script_${sessionId}.bat`;
  const scriptPath = path.join(tempDir, scriptFileName);
  const userScriptPath = path.join(tempDir, userScriptFileName);
  const batchPath = path.join(tempDir, batchFileName);

  // Prepare focus restoration code
  let focusRestoreCode = '';
  if (restoreFocus) {
    try {
      const lastWindowFile = path.join(USER_DATA_DIR, 'last_active_window.txt');
      if (fs.existsSync(lastWindowFile)) {
        const lastHwnd = fs.readFileSync(lastWindowFile, 'utf8').trim();
        if (lastHwnd) {
          focusRestoreCode = `
    # Restore focus to previous window
    try {
        $sig = '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);'
        $type = Add-Type -MemberDefinition $sig -Name Win32 -Namespace Win32 -PassThru
        $hwnd = [IntPtr]::new(${lastHwnd})
        $null = $type::SetForegroundWindow($hwnd)
        Write-Host "Restored focus to previous window (HWND: ${lastHwnd})" -ForegroundColor Gray
    } catch {
        Write-Host "Failed to restore focus: $_" -ForegroundColor DarkGray
    }
`;
        }
      }
    } catch (e) {
      console.error('Error preparing focus restore:', e);
    }
  }

  // Check for unreplaced template variables in the script
  const unreplacedVars = findUnreplacedVariables(processedScript);
  let unreplacedWarningPs = '';
  if (unreplacedVars.length > 0) {
    const varList = unreplacedVars.map(v => `{{${v}}}`).join(', ');
    unreplacedWarningPs = `
Write-Host "" 
Write-Host "========== WARNING: UNRESOLVED TEMPLATE VARIABLES =========" -ForegroundColor Red
Write-Host "The following template variables were NOT replaced:" -ForegroundColor Red
Write-Host "  ${varList}" -ForegroundColor Yellow
Write-Host "" -ForegroundColor Red
Write-Host "These variables are not defined in Path Manager or Secret Manager." -ForegroundColor Red
Write-Host "PowerShell interprets unreplaced {{VAR}} as script blocks," -ForegroundColor Red
Write-Host "which causes 'Cannot evaluate parameter' errors." -ForegroundColor Red
Write-Host "" -ForegroundColor Red
Write-Host "To fix: Add these aliases in the Path Manager page" -ForegroundColor Cyan
Write-Host "        or add secrets in the Secret Manager page." -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Red
Write-Host ""
throw "Script aborted: unresolved template variables: ${varList}"
`;
  }

  // Write user script to a separate file to avoid template interpolation issues
  // This prevents here-strings (@' '@) and other special PS syntax from breaking the wrapper
  // Prepend warning about unreplaced variables if any were found
  fs.writeFileSync(userScriptPath, unreplacedWarningPs + processedScript, 'utf8');

  // Escape the path for PowerShell (handle spaces and special chars)
  const escapedUserScriptPath = userScriptPath.replace(/'/g, "''");

  // Create PowerShell wrapper script that dot-sources the user script
  const safeScriptName = (scriptName || 'Unnamed Script').replace(/[`$"]/g, '');

  if (runInBackground) {
    // Background execution - simple wrapper without UI elements
    const psScriptBackground = `# PowerShell Script: ${safeScriptName}
# Generated by PowerShell Manager (Background Mode)
# Refresh PATH to pick up newly installed tools
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
try {
    . '${escapedUserScriptPath}'
    ${focusRestoreCode}
} catch {
    # Log error to temp file for debugging if needed
    $errorMsg = "Error in ${safeScriptName}: $($_.Exception.Message)"
    Write-Error $errorMsg
}
`;

    fs.writeFileSync(scriptPath, psScriptBackground, 'utf8');
    console.log('Created background PowerShell script:', scriptPath);

    // Launch PowerShell hidden in background
    // Use -STA (Single-Threaded Apartment) for clipboard operations to work
    // Don't use windowsHide:true as it can break clipboard access
    const psProcess = spawn('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-WindowStyle', 'Hidden',
      '-STA',
      '-File', scriptPath
    ], {
      detached: true,
      stdio: 'ignore'
    });

    psProcess.unref();

    // Clean up the temporary files after a delay
    setTimeout(() => {
      try {
        if (fs.existsSync(scriptPath)) {
          fs.unlinkSync(scriptPath);
        }
        if (fs.existsSync(userScriptPath)) {
          fs.unlinkSync(userScriptPath);
        }
      } catch (error) {
        console.log('Note: Could not clean up temporary files:', error.message);
      }
    }, 60000);

    // Send completion message immediately
    ws.send(JSON.stringify({
      type: 'execution_complete',
      sessionId,
      message: `Script running in background (hidden). It will close automatically when completed.`
    }));
  } else {
    // Normal execution - visible console window
    const psScript = `# PowerShell Script: ${safeScriptName}
# Generated by PowerShell Manager
# Refresh PATH to pick up newly installed tools
$env:Path = [System.Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [System.Environment]::GetEnvironmentVariable('Path','User')
$Host.UI.RawUI.WindowTitle = "PowerShell Manager - ${safeScriptName}"

Write-Host "===================================================" -ForegroundColor Cyan
Write-Host "PowerShell Manager - Executing: ${safeScriptName}" -ForegroundColor Cyan
Write-Host "===================================================" -ForegroundColor Cyan
Write-Host ""

try {
    # Execute user script from separate file
    . '${escapedUserScriptPath}'
    ${focusRestoreCode}
    Write-Host ""
    Write-Host "=== Script execution completed successfully ===" -ForegroundColor Green
} catch {
    Write-Host ""
    Write-Host "=== Error occurred during script execution ===" -ForegroundColor Red
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host ""
Write-Host "Press any key to close this window..." -ForegroundColor Yellow
try {
    $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
} catch {
    Read-Host "Press Enter to close"
}
`;

    // Create diagnostic batch file
    const batchContent = `@echo off
title PowerShell Manager - ${scriptName || 'Unnamed Script'}
echo ========================================
echo PowerShell Manager Debug Information
echo ========================================
echo Script Name: ${scriptName || 'Unnamed Script'}
echo Script Path: ${scriptPath}
echo Batch Path: ${batchPath}
echo Current Directory: %CD%
echo Temp Directory: %TEMP%
echo.
echo Checking if PowerShell script exists...
if exist "${scriptPath}" (
    echo ✓ PowerShell script file exists
    echo File size:
    dir "${scriptPath}" | findstr ".ps1"
) else (
    echo ✗ PowerShell script file NOT found!
    echo This is the problem - script file was not created properly
    pause
    exit
)
echo.
echo Starting PowerShell execution...
echo Command: powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"
echo.
echo PowerShell execution finished with exit code: %ERRORLEVEL%
echo.
pause
`;

    // Write both files
    fs.writeFileSync(scriptPath, psScript, 'utf8');
    fs.writeFileSync(batchPath, batchContent, 'utf8');

    // Log the file paths for debugging
    console.log('Created PowerShell script:', scriptPath);
    console.log('Created batch file:', batchPath);

    // Launch batch file in a new console window with debugging
    const psProcess = spawn('cmd.exe', ['/c', 'start', 'cmd.exe', '/k', batchPath], {
      detached: true,
      stdio: 'ignore'
    });

    // Clean up the temporary files after a delay
    setTimeout(() => {
      try {
        if (fs.existsSync(scriptPath)) {
          fs.unlinkSync(scriptPath);
        }
        if (fs.existsSync(userScriptPath)) {
          fs.unlinkSync(userScriptPath);
        }
        if (fs.existsSync(batchPath)) {
          fs.unlinkSync(batchPath);
        }
      } catch (error) {
        console.log('Note: Could not clean up temporary files:', error.message);
      }
    }, 60000);

    psProcess.unref();

    // Send completion message immediately
    ws.send(JSON.stringify({
      type: 'execution_complete',
      sessionId,
      message: `Script launched in new console window. The window will close automatically when completed.`
    }));
  }
}

// Unix (Linux/Mac) WebSocket script execution
async function handleScriptExecutionUnix(ws, sessionId, processedScript, scriptName, runInBackground = false) {
  const tempDir = os.tmpdir();
  const scriptFileName = `ps_script_${sessionId}.ps1`;
  const userScriptFileName = `ps_user_${sessionId}.ps1`;
  const shellFileName = `run_script_${sessionId}.sh`;
  const scriptPath = path.join(tempDir, scriptFileName);
  const userScriptPath = path.join(tempDir, userScriptFileName);
  const shellPath = path.join(tempDir, shellFileName);

  // Check if pwsh (PowerShell Core) is available
  const pwshAvailable = await checkCommandExists('pwsh');

  if (pwshAvailable) {
    // Write user script to a separate file to avoid template interpolation issues
    fs.writeFileSync(userScriptPath, processedScript, 'utf8');

    // Escape the path for PowerShell
    const escapedUserScriptPath = userScriptPath.replace(/'/g, "''");
    const safeScriptName = (scriptName || 'Unnamed Script').replace(/[`$"]/g, '');

    if (runInBackground) {
      // Background execution - simple wrapper without UI elements
      const psScriptBackground = `# PowerShell Script: ${safeScriptName}
# Generated by PowerShell Manager (Background Mode)
try {
    . '${escapedUserScriptPath}'
} catch {
    Write-Error "Error in ${safeScriptName}: $($_.Exception.Message)"
}
`;

      fs.writeFileSync(scriptPath, psScriptBackground, 'utf8');
      console.log('Created background PowerShell script:', scriptPath);

      // Launch pwsh in background
      const pwshProcess = spawn('pwsh', ['-NoProfile', '-File', scriptPath], {
        detached: true,
        stdio: 'ignore'
      });

      pwshProcess.unref();

      setTimeout(() => {
        try {
          if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
          if (fs.existsSync(userScriptPath)) fs.unlinkSync(userScriptPath);
        } catch (e) {}
      }, 60000);

      ws.send(JSON.stringify({
        type: 'execution_complete',
        sessionId,
        message: `Script running in background. It will close automatically when completed.`
      }));
    } else {
      // Normal execution - visible terminal window
      const psScript = `# PowerShell Script: ${safeScriptName}
# Generated by PowerShell Manager
Write-Host "===================================================" -ForegroundColor Cyan
Write-Host "PowerShell Manager - Executing: ${safeScriptName}" -ForegroundColor Cyan
Write-Host "===================================================" -ForegroundColor Cyan
Write-Host ""

try {
    # Execute user script from separate file
    . '${escapedUserScriptPath}'
    Write-Host ""
    Write-Host "=== Script execution completed successfully ===" -ForegroundColor Green
} catch {
    Write-Host ""
    Write-Host "=== Error occurred during script execution ===" -ForegroundColor Red
    Write-Host "Error: $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host ""
Write-Host "Press Enter to close this window..." -ForegroundColor Yellow
Read-Host
`;

      const shellContent = `#!/bin/bash
# PowerShell Manager - ${safeScriptName}
pwsh -NoProfile -File "${scriptPath}"
`;

      fs.writeFileSync(scriptPath, psScript, 'utf8');
      fs.writeFileSync(shellPath, shellContent, { mode: 0o755, encoding: 'utf8' });

      console.log('Created PowerShell script:', scriptPath);
      console.log('Created shell launcher:', shellPath);

      const terminalProcess = launchInTerminal(shellPath, scriptName);

      setTimeout(() => {
        try {
          if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath);
          if (fs.existsSync(userScriptPath)) fs.unlinkSync(userScriptPath);
          if (fs.existsSync(shellPath)) fs.unlinkSync(shellPath);
        } catch (e) {}
      }, 60000);

      if (terminalProcess) {
        terminalProcess.unref();
      }

      ws.send(JSON.stringify({
        type: 'execution_complete',
        sessionId,
        message: `Script launched with PowerShell Core. The window will close when completed.`
      }));
    }
  } else {
    // Fallback: convert PowerShell script to bash
    const bashScript = convertPowerShellToBash(processedScript, scriptName);

    fs.writeFileSync(shellPath, bashScript, { mode: 0o755, encoding: 'utf8' });

    console.log('Created bash script (converted from PS):', shellPath);

    if (runInBackground) {
      // Run bash script in background
      const bashProcess = spawn('bash', [shellPath], {
        detached: true,
        stdio: 'ignore'
      });

      bashProcess.unref();

      setTimeout(() => {
        try {
          if (fs.existsSync(shellPath)) fs.unlinkSync(shellPath);
        } catch (e) {}
      }, 60000);

      ws.send(JSON.stringify({
        type: 'execution_complete',
        sessionId,
        message: `Script running in background (converted to bash - pwsh not available).`
      }));
    } else {
      const terminalProcess = launchInTerminal(shellPath, scriptName);

      setTimeout(() => {
        try {
          if (fs.existsSync(shellPath)) fs.unlinkSync(shellPath);
        } catch (e) {}
      }, 60000);

      if (terminalProcess) {
        terminalProcess.unref();
      }

      ws.send(JSON.stringify({
        type: 'execution_complete',
        sessionId,
        message: `Script launched (converted to bash - pwsh not available). Some PowerShell features may not work.`
      }));
    }
  }
}

// AutoHotkey / sxhkd script handlers
async function runAHKScriptInternal(scriptId, scriptContent, scriptName, ws = null) {
  try {
    // Replace path aliases before execution
    const processedScript = replacePathAliases(scriptContent);

    // Check if script is already running
    if (runningAHKScripts.has(scriptId)) {
      const msg = `Script "${scriptName}" is already running. Stop it first.`;
      console.log(msg);
      if (ws) {
        ws.send(JSON.stringify({
          type: 'error',
          message: msg
        }));
      }
      return;
    }

    if (isLinux) {
      // Linux: sxhkd fragment-based approach
      await runSxhkdFragment(scriptId, processedScript, scriptName, ws);
    } else {
      // Windows: AutoHotkey approach
      const ahkPath = findAutoHotkeyExecutable();

      if (!ahkPath) {
        const msg = 'AutoHotkey executable not found. Install AutoHotkey or set AUTOHOTKEY_PATH to the executable.';
        console.error(msg);
        if (ws) {
          ws.send(JSON.stringify({
            type: 'error',
            message: msg
          }));
        }
        return;
      }

      // Create temporary script file
      const tempDir = os.tmpdir();
      const scriptFileName = `ahk_script_${scriptId}.ahk`;
      const scriptPath = path.join(tempDir, scriptFileName);

      fs.writeFileSync(scriptPath, processedScript, 'utf8');
      console.log('Created AutoHotkey script:', scriptPath);

      const ahkProcess = spawn(ahkPath, [scriptPath], {
        detached: false,
        stdio: 'ignore'
      });

      runningAHKScripts.set(scriptId, {
        process: ahkProcess,
        scriptPath: scriptPath
      });

      ahkProcess.on('exit', (code) => {
        console.log(`AutoHotkey script ${scriptName} exited with code ${code}`);
        runningAHKScripts.delete(scriptId);

        try {
          if (fs.existsSync(scriptPath)) {
            fs.unlinkSync(scriptPath);
          }
        } catch (error) {
          console.log('Could not clean up script file:', error.message);
        }

        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'ahk_stop',
            scriptId: scriptId,
            message: `Script "${scriptName}" has stopped.`
          }));
        }
      });

      if (ws) {
        ws.send(JSON.stringify({
          type: 'ahk_start',
          scriptId: scriptId,
          message: `Script "${scriptName}" started successfully.`
        }));
      }
    }

  } catch (error) {
    console.error('Error running script:', error);
    if (ws) {
      ws.send(JSON.stringify({
        type: 'error',
        message: `Failed to run script: ${error.message}`
      }));
    }
  }
}

async function handleAHKRun(ws, data) {
  const { scriptId, script, scriptName } = data;
  await runAHKScriptInternal(scriptId, script, scriptName, ws);
}

async function handleAHKStop(ws, data) {
  const { scriptId, scriptName } = data;

  try {
    const scriptInfo = runningAHKScripts.get(scriptId);

    if (!scriptInfo) {
      ws.send(JSON.stringify({
        type: 'error',
        message: `Script "${scriptName}" is not running.`
      }));
      return;
    }

    if (isLinux) {
      // Linux: remove fragment and reload sxhkd
      try {
        if (scriptInfo.fragmentPath && fs.existsSync(scriptInfo.fragmentPath)) {
          fs.unlinkSync(scriptInfo.fragmentPath);
        }
      } catch (error) {
        console.log('Could not clean up fragment file:', error.message);
      }

      runningAHKScripts.delete(scriptId);
      reloadOrStartSxhkd(ws);
    } else {
      // Windows: kill the AutoHotkey process
      scriptInfo.process.kill();

      try {
        if (fs.existsSync(scriptInfo.scriptPath)) {
          fs.unlinkSync(scriptInfo.scriptPath);
        }
      } catch (error) {
        console.log('Could not clean up script file:', error.message);
      }

      runningAHKScripts.delete(scriptId);
    }

    ws.send(JSON.stringify({
      type: 'ahk_stop',
      scriptId: scriptId,
      message: `Script "${scriptName}" stopped successfully.`
    }));

  } catch (error) {
    console.error('Error stopping script:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to stop script: ${error.message}`
    }));
  }
}

function handleAHKStatus(ws) {
  const runningScriptIds = Array.from(runningAHKScripts.keys());
  
  ws.send(JSON.stringify({
    type: 'ahk_status',
    running: runningScriptIds
  }));
}

function handleSaveData(ws, data) {
  const { dataType, content } = data;
  try {
    if (dataType === 'paths') {
      fs.writeFileSync(GLOBAL_PATHS_FILE, JSON.stringify(content, null, 2), 'utf8');
      console.log('Saved global paths');
    } else {
      const scriptsFile = getScriptsFilePath();
      let allData = {};
      if (fs.existsSync(scriptsFile)) {
        allData = readJsonFileSync(scriptsFile);
      }
      
      allData[dataType] = content;
      fs.writeFileSync(scriptsFile, JSON.stringify(allData, null, 2), 'utf8');
      console.log(`Saved ${dataType} to workspace "${settings.currentWorkspace}"`);
    }
    
    ws.send(JSON.stringify({
      type: 'save_success',
      dataType,
      message: `Successfully saved ${dataType} to disk`
    }));
  } catch (error) {
    console.error('Error saving data:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to save data: ${error.message}`
    }));
  }
}

function handleLoadData(ws) {
  try {
    const scriptsFile = getScriptsFilePath();
    let allData = {};
    
    if (fs.existsSync(scriptsFile)) {
      allData = readJsonFileSync(scriptsFile);
    }
    
    // Always include global paths
    allData.paths = getGlobalPaths();

    ws.send(JSON.stringify({
      type: 'load_data',
      content: allData,
      workspace: settings.currentWorkspace
    }));
    console.log(`Sent data for workspace "${settings.currentWorkspace}" to client (including global paths)`);
  } catch (error) {
    console.error('Error loading data:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to load data: ${error.message}`
    }));
  }
}

function handleListWorkspaces(ws) {
  try {
    const workspaces = fs.readdirSync(WORKSPACES_DIR)
      .filter(file => fs.statSync(path.join(WORKSPACES_DIR, file)).isDirectory());
    
    ws.send(JSON.stringify({
      type: 'workspace_list',
      workspaces,
      current: settings.currentWorkspace
    }));
  } catch (error) {
    console.error('Error listing workspaces:', error);
  }
}

function handleCreateWorkspace(ws, data) {
  const { name } = data;
  if (!name) return;
  
  try {
    const wsDir = path.join(WORKSPACES_DIR, name);
    if (!fs.existsSync(wsDir)) {
      fs.mkdirSync(wsDir, { recursive: true });
      console.log(`Created workspace: ${name}`);
      handleListWorkspaces(ws);
    } else {
      ws.send(JSON.stringify({ type: 'error', message: 'Workspace already exists' }));
    }
  } catch (error) {
    console.error('Error creating workspace:', error);
  }
}

function handleSwitchWorkspace(ws, data) {
  const { name } = data;
  if (!name) return;
  
  try {
    const wsDir = path.join(WORKSPACES_DIR, name);
    if (fs.existsSync(wsDir)) {
      settings.currentWorkspace = name;
      fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
      console.log(`Switched to workspace: ${name}`);
      
      // Notify client and send new data
      ws.send(JSON.stringify({
        type: 'workspace_switched',
        workspace: name
      }));
      handleLoadData(ws);
    }
  } catch (error) {
    console.error('Error switching workspace:', error);
  }
}

function handleDeleteWorkspace(ws, data) {
  const { name } = data;
  if (!name || name === DEFAULT_WS_NAME) return;

  try {
    const wsDir = path.join(WORKSPACES_DIR, name);
    if (fs.existsSync(wsDir)) {
      // Simple recursive delete
      fs.rmSync(wsDir, { recursive: true, force: true });
      console.log(`Deleted workspace: ${name}`);

      if (settings.currentWorkspace === name) {
        settings.currentWorkspace = DEFAULT_WS_NAME;
        fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2), 'utf8');
      }

      handleListWorkspaces(ws);
    }
  } catch (error) {
    console.error('Error deleting workspace:', error);
  }
}

// Secret management handlers
function handleLoadSecrets(ws) {
  try {
    const keys = getSecretKeys();
    const values = getSecretValues();

    // Merge keys with their values
    const secrets = keys.map(keyObj => ({
      key: keyObj.key,
      description: keyObj.description || '',
      value: values[keyObj.key] || ''
    }));

    ws.send(JSON.stringify({
      type: 'secrets_data',
      secrets: secrets
    }));
    console.log(`Sent ${secrets.length} secrets to client`);
  } catch (error) {
    console.error('Error loading secrets:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to load secrets: ${error.message}`
    }));
  }
}

function handleAddSecretKey(ws, data) {
  const { key, description } = data;

  if (!key) {
    ws.send(JSON.stringify({ type: 'error', message: 'Secret key name is required' }));
    return;
  }

  try {
    const keys = getSecretKeys();

    // Check if key already exists
    if (keys.some(k => k.key === key)) {
      ws.send(JSON.stringify({ type: 'error', message: 'Secret key already exists' }));
      return;
    }

    // Add new key
    keys.push({ key, description: description || '' });
    saveSecretKeys(keys);

    // Initialize empty value for the key
    const values = getSecretValues();
    values[key] = '';
    saveSecretValues(values);

    console.log(`Added secret key: ${key}`);
    ws.send(JSON.stringify({
      type: 'secret_key_added',
      message: `Secret key "${key}" added successfully`
    }));
  } catch (error) {
    console.error('Error adding secret key:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to add secret key: ${error.message}`
    }));
  }
}

function handleSaveSecretValue(ws, data) {
  const { key, value } = data;

  if (!key) {
    ws.send(JSON.stringify({ type: 'error', message: 'Secret key is required' }));
    return;
  }

  try {
    const values = getSecretValues();
    values[key] = value || '';
    saveSecretValues(values);

    console.log(`Saved value for secret: ${key}`);
    ws.send(JSON.stringify({
      type: 'secret_saved',
      message: `Secret "${key}" saved successfully`
    }));
  } catch (error) {
    console.error('Error saving secret value:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to save secret: ${error.message}`
    }));
  }
}

function handleDeleteSecretKey(ws, data) {
  const { key } = data;

  if (!key) {
    ws.send(JSON.stringify({ type: 'error', message: 'Secret key is required' }));
    return;
  }

  try {
    // Remove from keys file
    let keys = getSecretKeys();
    keys = keys.filter(k => k.key !== key);
    saveSecretKeys(keys);

    // Remove from values file
    const values = getSecretValues();
    delete values[key];
    saveSecretValues(values);

    console.log(`Deleted secret key: ${key}`);
    ws.send(JSON.stringify({
      type: 'secret_deleted',
      message: `Secret "${key}" deleted successfully`
    }));
  } catch (error) {
    console.error('Error deleting secret key:', error);
    ws.send(JSON.stringify({
      type: 'error',
      message: `Failed to delete secret: ${error.message}`
    }));
  }
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('Shutting down server...');

  if (isLinux) {
    // Linux: stop sxhkd daemon and clean up fragments
    stopSxhkdDaemon();
    for (const [scriptId, scriptInfo] of runningAHKScripts.entries()) {
      try {
        if (scriptInfo.fragmentPath && fs.existsSync(scriptInfo.fragmentPath)) {
          fs.unlinkSync(scriptInfo.fragmentPath);
        }
      } catch (error) {
        console.log(`Could not clean up fragment for ${scriptId}:`, error.message);
      }
    }
    try {
      if (fs.existsSync(SXHKD_COMPOSED_CONFIG)) fs.unlinkSync(SXHKD_COMPOSED_CONFIG);
    } catch (e) { /* ignore */ }
  } else {
    // Windows: stop all running AutoHotkey scripts
    for (const [scriptId, scriptInfo] of runningAHKScripts.entries()) {
      try {
        scriptInfo.process.kill();
        if (fs.existsSync(scriptInfo.scriptPath)) {
          fs.unlinkSync(scriptInfo.scriptPath);
        }
      } catch (error) {
        console.log(`Could not stop script ${scriptId}:`, error.message);
      }
    }
  }

  runningAHKScripts.clear();

  for (const [fileName, program] of ahkPrograms) {
    try {
      program.kill();
    } catch (e) {
      console.log(`Could not stop ${fileName}:`, e.message);
    }
  }
  ahkPrograms.clear();

  server.close(() => {
    console.log('Server shut down');
    process.exit(0);
  });
});

function startAutoStartScripts() {
  console.log('Checking for auto-start scripts...');
  const scriptsFile = getScriptsFilePath();
  if (fs.existsSync(scriptsFile)) {
    try {
      const scriptsData = readJsonFileSync(scriptsFile);
      const hotkeyScripts = scriptsData['hotkey-scripts'] || {};
      
      let count = 0;
      for (const [id, script] of Object.entries(hotkeyScripts)) {
        if (script.autoStart) {
          const scriptContent = isLinux ? (script.contentLinux || '') : script.content;
          if (!scriptContent || !scriptContent.trim()) {
            console.log(`Skipping auto-start for "${script.name}" (${id}): no content for this platform.`);
            continue;
          }
          console.log(`Auto-starting script: ${script.name} (${id})`);
          runAHKScriptInternal(id, scriptContent, script.name);
          count++;
        }
      }
      console.log(`Started ${count} auto-start scripts.`);
    } catch (e) {
      console.error('Error starting auto-start scripts:', e);
    }
  } else {
    console.log('No scripts file found for current workspace.');
  }
}

// The app's own AutoHotkey programs in user_data. They run as long as the backend.
const ahkPrograms = new Map();

function startAhkProgram(fileName, description) {
  const programPath = path.join(__dirname, '..', 'user_data', fileName);
  if (!fs.existsSync(programPath)) {
    console.log('AutoHotkey program not found at:', programPath);
    return;
  }

  const ahkPath = findAutoHotkeyExecutable();
  if (!ahkPath) {
    console.log(`Cannot start ${fileName}: AutoHotkey executable not found.`);
    return;
  }

  console.log(`Starting ${fileName} (${description})...`);
  const program = spawn(ahkPath, [programPath], {
    cwd: path.dirname(programPath),
    detached: false,
    stdio: 'ignore'
  });
  ahkPrograms.set(fileName, program);

  program.on('exit', (code) => {
    console.log(`${fileName} exited with code ${code}`);
    ahkPrograms.delete(fileName);
  });

  program.on('error', (err) => {
    console.error(`Failed to start ${fileName}:`, err.message);
    ahkPrograms.delete(fileName);
  });
}

server.listen(PORT, LOOPBACK_HOST, () => {
  console.log('===================================================');
  console.log(`PowerShell Backend Service running on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log('API Endpoint /api/read-files is READY');
  console.log('===================================================');
  
  // On Linux, clean up stale sxhkd fragments from previous crashes
  if (isLinux) {
    cleanupStaleSxhkdFragments();
  }

  // Start auto-start scripts after server is up
  startAutoStartScripts();

  if (isWindows) {
    startAhkProgram('launcher_gui.ahk', 'Ctrl+F4');
    startAhkProgram('window_hotkeys.ahk', 'Ctrl+Alt+H/J/K/L');
  }
});
