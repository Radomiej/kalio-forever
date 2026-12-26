// Shared by kalio-cli.mjs and the desktop app (src-tauri/src/runtime_lock.rs embeds this file as text).
// Keep it free of relative imports.
import { open, readFile, rm, stat } from 'node:fs/promises';
import { uptime } from 'node:os';

const CLOCK_TOLERANCE_MS = 120_000;

/** Changes with every start of the machine; undefined where the system has no such id. */
export async function readBootId() {
  if (process.platform !== 'linux') return undefined;
  try {
    return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim() || undefined;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'EACCES') return undefined;
    throw error;
  }
}

/**
 * A process id alone proves little: after a reboot it belongs to another program, and in a container
 * every Kalio has the same one. An owner that cannot be checked counts as alive.
 */
export async function lockOwnerIsAlive(owner, lockPath) {
  const unverified = `Cannot verify runtime lock ${lockPath}; inspect it and remove the lock only after confirming Kalio is stopped.`;
  let lock;
  try {
    lock = JSON.parse(owner);
  } catch (error) {
    throw new Error(unverified, { cause: error });
  }
  const pid = lock?.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(unverified);
  // This process has not taken the lock yet, so its own id in there comes from an earlier run.
  if (pid === process.pid) return false;
  const bootId = await readBootId();
  if (bootId && typeof lock.bootId === 'string') {
    if (lock.bootId !== bootId) return false;
  } else if ((await stat(lockPath)).mtimeMs < Date.now() - uptime() * 1000 - CLOCK_TOLERANCE_MS) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM and unknown errors do not prove that the owner has exited.
    if (error?.code === 'ESRCH') return false;
    throw error;
  }
}

/** Removes a lock whose owner is gone; throws when the owner may still run. */
export async function clearStaleLock(lockPath) {
  let owner;
  try {
    owner = await readFile(lockPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  if (await lockOwnerIsAlive(owner, lockPath)) {
    throw new Error('Another Kalio runtime appears to be running: ' + owner.trim());
  }

  // Serialize recovery so a second starter cannot unlink the first starter's new lock.
  const recoveryPath = lockPath + '.recovery';
  let recovery;
  try {
    recovery = await open(recoveryPath, 'wx');
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    throw new Error(`Runtime lock recovery is already in progress. If it was interrupted, confirm Kalio is stopped before removing ${recoveryPath}.`);
  }
  try {
    await recovery.writeFile(JSON.stringify({ pid: process.pid }) + '\n');
    if (await readFile(lockPath, 'utf8') !== owner) {
      throw new Error('Runtime lock changed during recovery; retry after checking the running Kalio instance.');
    }
    await rm(lockPath);
  } finally {
    await recovery.close();
    await rm(recoveryPath, { force: true });
  }
}
