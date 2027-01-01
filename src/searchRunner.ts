import { ChildProcess, execFile, spawn } from "child_process";
import * as path from "path";
import { promisify } from "util";
import { normalizeSearchEventPath } from "./searchRoots";
import { DEFAULT_FORMAT_SPECS } from "./shared/formats";
import type { FormatSpec, SearchEvent, SearchRequest } from "./shared/types";

const execFileAsync = promisify(execFile);

/**
 * Query supported formats and extensions from the resolved `dripgrep` binary
 * (`--type-list --json`), falling back cleanly for older binaries.
 */
export async function querySupportedFormats(
  command: string
): Promise<FormatSpec[]> {
  try {
    const { stdout } = await execFileAsync(command, ["--type-list", "--json"], {
      timeout: 3000,
    });
    const parsed: unknown = JSON.parse(stdout);
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every(
        (item) =>
          item &&
          typeof item === "object" &&
          typeof (item as FormatSpec).id === "string" &&
          typeof (item as FormatSpec).label === "string" &&
          Array.isArray((item as FormatSpec).extensions)
      )
    ) {
      return parsed as FormatSpec[];
    }
  } catch {
    // Ignore errors from older binaries without `--type-list` and use fallback.
  }
  return [...DEFAULT_FORMAT_SPECS];
}

export interface BuildArgsOptions {
  maxMatchesPerFile?: number;
  threads?: number;
  noText?: boolean;
  allTypes?: boolean;
  searchZip?: boolean;
  searchHidden?: boolean;
}

/**
 * Build CLI arguments for spawning `dripgrep --json`.
 */
export function buildArgs(
  request: SearchRequest,
  searchRoots: string[],
  options: BuildArgsOptions = {}
): string[] {
  const args: string[] = ["--json"];

  if (!request.matchCase) {
    args.push("-i");
  }

  if (request.mode === "where") {
    const colGlob = (request.whereColumn ?? "").trim();
    const val = request.whereValue ?? "";
    args.push(`--where=${colGlob}:${val}`);
  } else {
    if (!request.useRegex) {
      args.push("-F");
    }

    if (request.matchWholeWord) {
      args.push("-w");
    }

    if (request.scope === "schema") {
      args.push("--schema-only");
    } else if (request.scope === "values") {
      args.push("--values-only");
    } else if (request.scope === "metadata") {
      args.push("--metadata-only");
    }

    if (request.allTypes ?? options.allTypes) {
      args.push("--all-types");
    }
  }

  const cols = request.columns
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  for (const col of cols) {
    args.push(`--column=${col}`);
  }

  const maxMatches = request.maxMatchesPerFile ?? options.maxMatchesPerFile;
  if (typeof maxMatches === "number" && Number.isFinite(maxMatches) && maxMatches >= 1) {
    args.push("-m", String(Math.floor(maxMatches)));
  }

  if (request.respectGitignore) {
    args.push("--respect-gitignore");
  }

  if (request.searchHidden ?? options.searchHidden) {
    args.push("--hidden");
  }

  if (request.fileGlobs) {
    const globs = request.fileGlobs
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean);
    for (const glob of globs) {
      args.push(`--glob=${glob}`);
    }
  }

  if (request.noText ?? options.noText) {
    args.push("--no-text");
  }

  if (request.searchZip ?? options.searchZip) {
    args.push("-z");
  }

  for (const t of request.includeTypes ?? []) {
    args.push(`--type=${t}`);
  }
  for (const t of request.excludeTypes ?? []) {
    args.push(`--type-not=${t}`);
  }

  if (typeof options.threads === "number" && Number.isFinite(options.threads) && options.threads >= 1) {
    args.push("-j", String(Math.floor(options.threads)));
  }

  if (request.mode === "where") {
    args.push("--", ...searchRoots);
  } else {
    args.push("--", request.pattern, ...searchRoots);
  }
  return args;
}

export interface SearchRunCallbacks {
  onEvents: (searchId: number, events: SearchEvent[]) => void;
  onDone: (result: {
    searchId: number;
    exitCode: number | null;
    durationMs: number;
    cancelled: boolean;
    stderr: string;
  }) => void;
  onError: (searchId: number, message: string) => void;
}

/**
 * Format a process spawn error with actionable guidance for permission blocks
 * (such as Windows AppLocker/WDAC/antivirus `EPERM`, macOS Gatekeeper, or POSIX missing `+x`).
 */
export function formatSpawnError(
  command: string,
  err: unknown,
  platform: NodeJS.Platform = process.platform
): string {
  const msg = err instanceof Error ? err.message : String(err);
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? typeof (err as NodeJS.ErrnoException).code === "string"
        ? (err as NodeJS.ErrnoException).code
        : undefined
      : undefined;

  const base = `Failed to spawn ${command}: ${msg}`;
  const isPermissionError =
    code === "EPERM" || code === "EACCES" || /\b(EPERM|EACCES)\b/.test(msg);

  if (!isPermissionError) {
    return base;
  }

  if (platform === "win32") {
    return `${base}\nWindows security policy (AppLocker/WDAC) or antivirus may be blocking the bundled unsigned binary. Try placing dripgrep.exe in an allowlisted folder and setting \`dripgrep.binaryPath\`, running via VS Code Remote/WSL, or unchecking local formats in Formats ▾ for live DB search only.`;
  }

  if (platform === "darwin") {
    return `${base}\nmacOS Gatekeeper, security policies, or missing execute permissions may be blocking the bundled unsigned binary. Try clearing quarantine (\`xattr -d com.apple.quarantine\`) or checking \`chmod +x\`, allowing it in System Settings → Privacy & Security, setting \`dripgrep.binaryPath\`, or unchecking local formats in Formats ▾ for live DB search only.`;
  }

  return `${base}\nCheck execute permissions (\`chmod +x\`) or security policies for this binary, or set \`dripgrep.binaryPath\` in Settings.`;
}

function prefixStderr(base: string, stderr?: string): string {
  const trimmed = stderr?.trim();
  return trimmed ? `${trimmed}\n${base}` : base;
}

/**
 * Format a signal-terminated child process error with actionable guidance for
 * OS-level kills such as macOS Gatekeeper/AMFI `SIGKILL`.
 */
export function formatSignalTerminationError(
  command: string,
  signal: NodeJS.Signals,
  stderr?: string,
  platform: NodeJS.Platform = process.platform
): string {
  const base = prefixStderr(`${command} was terminated by signal ${signal}.`, stderr);

  if (platform === "darwin" && signal === "SIGKILL") {
    return `${base}\nmacOS Gatekeeper or code-signature enforcement (AMFI) may have killed the bundled unsigned binary. Try clearing quarantine (\`xattr -d com.apple.quarantine\`), allowing it in System Settings → Privacy & Security, setting \`dripgrep.binaryPath\`, or unchecking local formats in Formats ▾ for live DB search only.`;
  }

  if (signal === "SIGKILL") {
    return `${base}\nThe OS, a security policy, or an out-of-memory killer may have terminated the process. Check system logs, or set \`dripgrep.binaryPath\` in Settings.`;
  }

  return base;
}

/**
 * Format an unexpected non-zero exit code error (excluding standard search
 * exit codes 0, 1, and stderr-reported 2) with platform-specific hints.
 */
export function formatUnexpectedExitError(
  command: string,
  code: number,
  stderr?: string,
  platform: NodeJS.Platform = process.platform
): string {
  const base = prefixStderr(`${command} exited unexpectedly with code ${code}.`, stderr);

  if (platform === "win32" && (code < 0 || code >= 0xc0000000)) {
    return `${base}\nWindows antivirus, security policy, or a missing runtime DLL may have blocked the bundled binary. Try placing dripgrep.exe in an allowlisted folder and setting \`dripgrep.binaryPath\`, running via VS Code Remote/WSL, or unchecking local formats in Formats ▾ for live DB search only.`;
  }

  return base;
}

const FLUSH_INTERVAL_MS = 25;
const FLUSH_BATCH_SIZE = 50;
const MAX_STDERR_BYTES = 64 * 1024;
const VALID_SEARCH_EVENT_TYPES = new Set(["begin", "match", "warning", "end"]);

function isSearchEvent(value: unknown): value is SearchEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.type === "string" &&
    VALID_SEARCH_EVENT_TYPES.has(obj.type) &&
    typeof obj.path === "string"
  );
}

/**
 * Spawns `dripgrep --json`, parses streaming NDJSON events across chunk
 * boundaries, batches UI notifications, and cleanly cancels prior runs.
 */
export class SearchRunner {
  private runToken = 0;
  private activeChild: ChildProcess | null = null;

  public start(
    command: string,
    args: string[],
    searchId: number,
    callbacks: SearchRunCallbacks,
    cwd?: string
  ): void {
    this.cancel();
    const myToken = ++this.runToken;
    const isStale = (): boolean => this.runToken !== myToken;

    const startedAt = Date.now();
    const eventBaseDir = cwd ? path.resolve(cwd) : process.cwd();
    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err: unknown) {
      callbacks.onError(searchId, formatSpawnError(command, err));
      return;
    }

    this.activeChild = child;

    let stdoutBuffer = "";
    let stderrBuffer = "";
    let stderrTruncated = false;
    let pendingEvents: SearchEvent[] = [];
    let flushTimer: NodeJS.Timeout | null = null;
    let settled = false;

    const flush = (): void => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (pendingEvents.length === 0) return;
      if (isStale()) {
        pendingEvents = [];
        return;
      }
      const batch = pendingEvents;
      pendingEvents = [];
      callbacks.onEvents(searchId, batch);
    };

    const scheduleFlush = (): void => {
      if (pendingEvents.length >= FLUSH_BATCH_SIZE) {
        flush();
        return;
      }
      if (!flushTimer) {
        flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
      }
    };

    const processLine = (rawLine: string): void => {
      const line = rawLine.trim();
      if (!line) return;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!isSearchEvent(parsed)) {
          return;
        }
        pendingEvents.push(normalizeSearchEventPath(parsed, eventBaseDir));
      } catch {
        // Ignore non-JSON noise if any; stderr captures diagnostics.
      }
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (isStale()) {
        return;
      }
      stdoutBuffer += chunk;
      let nlIdx = stdoutBuffer.indexOf("\n");
      while (nlIdx !== -1) {
        processLine(stdoutBuffer.slice(0, nlIdx));
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        nlIdx = stdoutBuffer.indexOf("\n");
      }
      scheduleFlush();
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderrTruncated) return;
      const remaining = MAX_STDERR_BYTES - stderrBuffer.length;
      if (remaining <= 0) {
        stderrBuffer += "\n… (stderr truncated)";
        stderrTruncated = true;
        return;
      }
      if (chunk.length <= remaining) {
        stderrBuffer += chunk;
      } else {
        stderrBuffer += `${chunk.slice(0, remaining)}\n… (stderr truncated)`;
        stderrTruncated = true;
      }
    });

    child.on("error", (err: Error) => {
      if (settled) return;
      settled = true;
      if (flushTimer) clearTimeout(flushTimer);
      if (this.activeChild === child) {
        this.activeChild = null;
      }
      if (isStale()) {
        callbacks.onDone({
          searchId,
          exitCode: null,
          durationMs: Date.now() - startedAt,
          cancelled: true,
          stderr: stderrBuffer.trim(),
        });
        return;
      }
      callbacks.onError(searchId, formatSpawnError(command, err));
    });

    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      if (this.activeChild === child) {
        this.activeChild = null;
      }
      const cancelled = isStale();
      if (!cancelled && stdoutBuffer.trim()) {
        processLine(stdoutBuffer);
        stdoutBuffer = "";
      }
      flush();
      const trimmedStderr = stderrBuffer.trim();
      if (!cancelled && signal) {
        callbacks.onError(
          searchId,
          formatSignalTerminationError(command, signal, trimmedStderr)
        );
        return;
      }
      if (!cancelled && code !== null && code !== 0 && code !== 1 && (code !== 2 || !trimmedStderr)) {
        callbacks.onError(
          searchId,
          formatUnexpectedExitError(command, code, trimmedStderr)
        );
        return;
      }
      callbacks.onDone({
        searchId,
        exitCode: code,
        durationMs: Date.now() - startedAt,
        cancelled,
        stderr: trimmedStderr,
      });
    });
  }

  public cancel(): void {
    this.runToken += 1;

    const child = this.activeChild;
    this.activeChild = null;
    if (!child || child.killed) return;

    try {
      child.kill("SIGTERM");
    } catch {
      return;
    }

    const forceKillTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already exited.
        }
      }
    }, 500);
    forceKillTimer.unref();
  }

  public dispose(): void {
    this.cancel();
  }
}
