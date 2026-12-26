import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface WorkerServiceOptions {
  stateDir: string;
  hubUrl?: string;
  platform?: NodeJS.Platform;
  homeDir?: string;
  appDataDir?: string;
  execPath?: string;
  entryPath?: string;
  skipActivation?: boolean;
}

export interface WorkerServiceResult {
  platform: NodeJS.Platform;
  servicePath: string;
  shimPath?: string;
  loopScriptPath?: string;
  activated: boolean;
  message: string;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function quoteArg(value: string): string {
  return /[\s"&|<>^()]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

function quoteCmdPath(value: string): string {
  return `"${value.replaceAll('"', '')}"`;
}

function resolveServiceCommand(options: WorkerServiceOptions): {
  execPath: string;
  entryPath: string;
  args: string[];
} {
  const home = options.homeDir ?? homedir();
  const execPath = options.execPath ?? process.execPath;
  const entryPath = resolve(
    options.entryPath ?? process.argv[1] ?? join(home, '.cake-worker', 'cake-worker.mjs'),
  );
  const args = [entryPath, 'start', '--state-dir', options.stateDir];
  if (options.hubUrl) {
    args.push('--hub', options.hubUrl);
  }
  return { execPath, entryPath, args };
}

function resolveWindowsStartupDir(options: { homeDir?: string; appDataDir?: string }): string {
  const home = options.homeDir ?? homedir();
  const appData = options.appDataDir ?? process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

export function resolveWindowsLegacyServicePath(options: {
  homeDir?: string;
  appDataDir?: string;
}): string {
  return join(resolveWindowsStartupDir(options), 'cake-worker.cmd');
}

export function resolveWindowsShimPath(options: { homeDir?: string }): string {
  const home = options.homeDir ?? homedir();
  return join(home, '.cake-worker', 'bin', 'cake-worker.cmd');
}

export function resolveWindowsLoopScriptPath(options: { homeDir?: string }): string {
  const home = options.homeDir ?? homedir();
  return join(home, '.cake-worker', 'run-worker-loop.cmd');
}

export function resolveWorkerServicePath(options: {
  platform?: NodeJS.Platform;
  homeDir?: string;
  appDataDir?: string;
}): string {
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir();

  if (platform === 'win32') {
    return join(resolveWindowsStartupDir(options), 'cake-worker-silent.vbs');
  }

  if (platform === 'darwin') {
    return join(home, 'Library', 'LaunchAgents', 'dev.cake.worker.plist');
  }

  return join(home, '.config', 'systemd', 'user', 'cake-worker.service');
}

function tryExec(command: string, args: readonly string[]): boolean {
  try {
    const res = spawnSync(command, args, { stdio: 'ignore', windowsHide: true });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Installs an OS background startup service/launcher for `cake-worker start`.
 */
export function installWorkerService(options: WorkerServiceOptions): WorkerServiceResult {
  const platform = options.platform ?? process.platform;
  const servicePath = resolveWorkerServicePath({
    platform,
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.appDataDir !== undefined ? { appDataDir: options.appDataDir } : {}),
  });
  const { execPath, entryPath, args } = resolveServiceCommand(options);

  mkdirSync(dirname(servicePath), { recursive: true });
  mkdirSync(options.stateDir, { recursive: true, mode: 0o700 });

  if (platform === 'win32') {
    const homeOpts = options.homeDir !== undefined ? { homeDir: options.homeDir } : {};
    const appDataOpts = options.appDataDir !== undefined ? { appDataDir: options.appDataDir } : {};
    const shimPath = resolveWindowsShimPath(homeOpts);
    const loopScriptPath = resolveWindowsLoopScriptPath(homeOpts);
    const legacyCmdPath = resolveWindowsLegacyServicePath({ ...homeOpts, ...appDataOpts });

    mkdirSync(dirname(shimPath), { recursive: true });
    mkdirSync(dirname(loopScriptPath), { recursive: true });

    const shimContent = `@echo off\r\n${quoteCmdPath(execPath)} ${quoteCmdPath(entryPath)} %*\r\n`;
    writeFileSync(shimPath, shimContent, 'utf8');

    const hubArg = options.hubUrl ? ` --hub ${quoteCmdPath(options.hubUrl)}` : '';
    const workerCmdLine = `${quoteCmdPath(execPath)} ${quoteCmdPath(entryPath)} start --state-dir ${quoteCmdPath(options.stateDir)}${hubArg}`;
    const loopLines = [
      '@echo off',
      'setlocal',
      ':loop',
      workerCmdLine,
      'set "EXIT_CODE=%ERRORLEVEL%"',
      'if "%EXIT_CODE%"=="0" goto :eof',
      'if "%EXIT_CODE%"=="75" (',
      '  ping -n 3 127.0.0.1 >nul',
      '  goto :loop',
      ')',
      'ping -n 3 127.0.0.1 >nul',
      'goto :loop',
      '',
    ];
    writeFileSync(loopScriptPath, loopLines.join('\r\n'), 'utf8');

    const vbsLines = [
      'Dim shell',
      'Set shell = CreateObject("WScript.Shell")',
      `shell.Run """${loopScriptPath.replaceAll('"', '""')}""", 0, False`,
      '',
    ];
    writeFileSync(servicePath, vbsLines.join('\r\n'), 'utf8');

    if (existsSync(legacyCmdPath)) {
      rmSync(legacyCmdPath, { force: true });
    }

    return {
      platform,
      servicePath,
      shimPath,
      loopScriptPath,
      activated: true,
      message: `Installed Windows silent Startup launcher at ${servicePath} (shim: ${shimPath})`,
    };
  }

  if (platform === 'darwin') {
    const progArgsXml = [execPath, ...args]
      .map((arg) => `      <string>${escapeXml(arg)}</string>`)
      .join('\n');
    const stdoutLog = join(options.stateDir, 'service.log');
    const stderrLog = join(options.stateDir, 'service.err.log');
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.cake.worker</string>
  <key>ProgramArguments</key>
  <array>
${progArgsXml}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(stdoutLog)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(stderrLog)}</string>
</dict>
</plist>
`;
    if (!options.skipActivation && existsSync(servicePath)) {
      tryExec('launchctl', ['unload', '-w', servicePath]);
    }
    writeFileSync(servicePath, plist, 'utf8');
    const loaded = !options.skipActivation && tryExec('launchctl', ['load', '-w', servicePath]);
    return {
      platform,
      servicePath,
      activated: loaded,
      message: loaded
        ? `Installed and loaded macOS LaunchAgent at ${servicePath}`
        : `Installed macOS LaunchAgent at ${servicePath} (run: launchctl load -w "${servicePath}")`,
    };
  }

  const execStart = [execPath, ...args].map(quoteArg).join(' ');
  const unit = `[Unit]
Description=Cake v2 Outbound Worker
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${execStart}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
  writeFileSync(servicePath, unit, 'utf8');
  let activated = false;
  if (!options.skipActivation) {
    tryExec('systemctl', ['--user', 'daemon-reload']);
    activated = tryExec('systemctl', ['--user', 'enable', '--now', 'cake-worker.service']);
  }
  return {
    platform,
    servicePath,
    activated,
    message: activated
      ? `Installed and enabled systemd user service at ${servicePath}`
      : `Installed systemd user service at ${servicePath} (run: systemctl --user enable --now cake-worker.service)`,
  };
}

/**
 * Uninstalls the OS background startup service/launcher for `cake-worker`.
 */
export function uninstallWorkerService(options: {
  platform?: NodeJS.Platform;
  homeDir?: string;
  appDataDir?: string;
  skipActivation?: boolean;
}): WorkerServiceResult {
  const platform = options.platform ?? process.platform;
  const servicePath = resolveWorkerServicePath(options);

  if (platform === 'win32') {
    const legacyCmdPath = resolveWindowsLegacyServicePath(options);
    const hasVbs = existsSync(servicePath);
    const hasLegacyCmd = existsSync(legacyCmdPath);
    if (!hasVbs && !hasLegacyCmd) {
      return {
        platform,
        servicePath,
        activated: false,
        message: `No cake-worker service file found at ${servicePath}`,
      };
    }
    if (hasVbs) {
      rmSync(servicePath, { force: true });
    }
    if (hasLegacyCmd) {
      rmSync(legacyCmdPath, { force: true });
    }
    return {
      platform,
      servicePath,
      activated: true,
      message: `Removed cake-worker service at ${servicePath}`,
    };
  }

  if (!existsSync(servicePath)) {
    return {
      platform,
      servicePath,
      activated: false,
      message: `No cake-worker service file found at ${servicePath}`,
    };
  }

  if (!options.skipActivation) {
    if (platform === 'darwin') {
      tryExec('launchctl', ['unload', '-w', servicePath]);
    } else {
      tryExec('systemctl', ['--user', 'disable', '--now', 'cake-worker.service']);
    }
  }

  rmSync(servicePath, { force: true });

  if (!options.skipActivation && platform !== 'darwin') {
    tryExec('systemctl', ['--user', 'daemon-reload']);
  }

  return {
    platform,
    servicePath,
    activated: true,
    message: `Removed cake-worker service at ${servicePath}`,
  };
}
