import { Injectable } from '@nestjs/common';
import { spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from 'node:child_process';

@Injectable()
export class DevinPrintRunner {
  spawn(executable: string, args: string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams {
    return spawn(executable, args, options);
  }

  async killTree(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (process.platform !== 'win32') {
      // The child leads its own process group (spawned detached), so this also reaches its MCP servers.
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      return;
    }
    if (!child.pid) return;
    await new Promise<void>((resolve, reject) => {
      const killer = this.spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true });
      killer.once('error', () => reject(new Error('DEVIN_PRINT_KILL_FAILED')));
      killer.once('close', (code) => {
        if (code === 0 || child.exitCode !== null || child.signalCode !== null) resolve();
        else reject(new Error('DEVIN_PRINT_KILL_FAILED'));
      });
    });
  }

  /**
   * Starts reaping the processes the CLI leaves behind; the promise settles (never rejects) once they are killed.
   * `devin -p` runs a `devin acp` child that starts the user's MCP servers. When Devin exits they survive as orphans
   * and keep its stdout pipe open, and by then the intermediate parent is gone. On Windows a watcher therefore
   * records the descendant tree while Devin runs and, after it exits, kills recorded processes that are still the
   * same process (pid and creation time match). On POSIX the child leads its own process group.
   */
  startReaper(child: ChildProcessWithoutNullStreams): Promise<void> {
    const pid = child.pid;
    if (!pid) return Promise.resolve();
    if (process.platform !== 'win32') {
      return new Promise<void>((resolve) => {
        const reap = () => { try { process.kill(-pid, 'SIGKILL'); } catch { /* group already gone */ } resolve(); };
        if (child.exitCode !== null || child.signalCode !== null) reap();
        else child.once('exit', reap);
      });
    }
    return new Promise<void>((resolve) => {
      const watcher = this.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', reaperScript(pid)],
        { shell: false, windowsHide: true });
      watcher.stdin.end();
      watcher.stdout.resume();
      watcher.stderr.resume();
      watcher.once('error', () => resolve());
      watcher.once('close', () => resolve());
    });
  }
}

/** PowerShell: record descendants of `root` every 1.5 s while it lives, then kill the recorded survivors. */
function reaperScript(root: number): string {
  return [
    `$root = ${root}; $seen = @{}`,
    'function Update-Seen {',
    '  $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate',
    '  $parents = @($root) + @($seen.Keys | ForEach-Object { [int]$_ })',
    '  do { $added = 0',
    '    foreach ($p in $all) { $k = [string]$p.ProcessId',
    '      if (-not $seen.ContainsKey($k) -and $p.ProcessId -ne $root -and $parents -contains [int]$p.ParentProcessId) {',
    '        $seen[$k] = $p.CreationDate; $parents += [int]$p.ProcessId; $added++ } }',
    '  } while ($added -gt 0)',
    '}',
    'while (Get-Process -Id $root -ErrorAction SilentlyContinue) { Update-Seen; Start-Sleep -Milliseconds 1500 }',
    'Update-Seen',
    'foreach ($k in @($seen.Keys)) {',
    '  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$k"',
    '  if ($p -and $p.CreationDate -eq $seen[$k]) { taskkill /PID $k /T /F 2>$null | Out-Null }',
    '}',
  ].join('\n');
}
