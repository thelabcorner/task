/**
 * Pure contract for the Run new task dialog.
 *
 * Native `task_launch.rs` remains the authority for filesystem and elevation
 * validation. This module only normalizes the user's text into the exact IPC
 * payload and formats the explicit success receipt.
 */
export const RUN_TASK_COMMAND = "run_new_task_ex" as const;

export type RunTaskRequest = Readonly<{
  executable: string;
  arguments: string;
  workingDirectory: string | null;
  elevated: boolean;
}>;

export type LaunchOutcome = Readonly<{
  pid: number | null;
  elevated: boolean;
}>;

export type RunTaskInput = Readonly<{
  executable: string;
  arguments: string;
  workingDirectory: string;
  elevated: boolean;
}>;

export function buildRunTaskRequest(input: RunTaskInput): RunTaskRequest | null {
  const executable = input.executable.trim();
  if (!executable) return null;
  return {
    executable,
    // Argument text is intentionally not split or re-quoted here. The native
    // launcher passes it as one raw Windows command line, exactly as typed.
    arguments: input.arguments,
    workingDirectory: input.workingDirectory.trim() || null,
    elevated: input.elevated,
  };
}

export function formatLaunchNotice(
  request: Pick<RunTaskRequest, "executable">,
  outcome: LaunchOutcome,
): string {
  const pid =
    typeof outcome.pid === "number" && Number.isFinite(outcome.pid) && outcome.pid > 0
      ? ` · PID ${outcome.pid}`
      : "";
  return `${outcome.elevated ? "Elevated task started: " : "Started: "}${request.executable}${pid}`;
}

/**
 * Fast, specific pre-flight hints that mirror (never replace) the native
 * validation in task_launch.rs. Returns null when nothing is obviously wrong.
 */
export function runTaskWorkingDirectoryHint(workingDirectory: string): string | null {
  const value = workingDirectory.trim();
  if (!value) return null;
  return /^(?:[a-zA-Z]:[\\/]|\\\\)/.test(value)
    ? null
    : "The working directory must be an absolute path, such as C:\\Projects.";
}

export function runTaskExecutableHint(executable: string): string | null {
  const value = executable.trim();
  if (!value) return null;
  const inner = value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;
  return inner.includes('"')
    ? "Put arguments under Advanced; the program path cannot contain quotes."
    : null;
}

/** Whether a native error is about the working directory (so Advanced should open). */
export function isWorkingDirectoryError(message: string): boolean {
  return /working directory/i.test(message);
}
