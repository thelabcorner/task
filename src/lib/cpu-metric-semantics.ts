/**
 * Exact, build-scoped CPU metric semantics for Task presentation.
 *
 * Task measures three distinct CPU facts and never relabels one as another:
 *
 * - CPU time: kernel/user processor-time delta normalized by elapsed time
 *   and all logical processors.
 * - Cycle percentage: process CycleTime delta normalized by an NT
 *   ThreadCycleTime reference-clock delta and all logical processors.
 * - PDH Utility: machine-wide Windows `% Processor Utility`, sampled by an
 *   independent PDH worker.
 *
 * Compatibility statements below are scoped to the inspected Windows Task
 * Manager binary 10.0.22621.6133 on Windows 11 23H2. The snapshot carries no
 * Windows build field, so these notes describe that inspected binary only;
 * they are not a claim about the current host build or any later release.
 */

export const CPU_TIME_SYSTEM_DETAIL =
  "Kernel + user processor-time delta divided by elapsed time and all " +
  "logical processors. Normalized time-based CPU workload, not " +
  "frequency-adjusted Processor Utility.";

/**
 * Per-process CPU-time presentation for the Processes table.
 *
 * The inspected 23H2 Task Manager time path is clamped to 99.0 and writes
 * 0.0 when no baseline has advanced. Task intentionally differs: it does not
 * clamp, and it shows an em dash until a valid second sample exists.
 */
export const CPU_TIME_PROCESS_DETAIL =
  "Task's normalized CPU-time basis: kernel + user delta divided by elapsed " +
  "time and all logical processors. The inspected Windows 11 23H2 Task " +
  "Manager (10.0.22621.6133) time path clamps to 99.0% and publishes 0.0% " +
  "when no baseline has advanced; Task does not clamp and shows — until a " +
  "valid baseline exists. Compare only with a matching per-process time metric and interval, " +
  "CPU column, never with a grouped Processes row.";

/**
 * Per-process cycle presentation.
 *
 * On the inspected 23H2 binary this arithmetic backs the `Cycle` column.
 * That binary exposes no per-PID `CPU Utility` column; PDH Processor Utility
 * is a separate machine-wide counter and is never substituted here.
 */
export const CPU_CYCLE_DETAIL =
  "Task Manager `Cycle` basis on the inspected Windows 11 23H2 binary " +
  "(10.0.22621.6133): process CycleTime delta / NT ThreadCycleTime " +
  "reference-clock delta / logical processors. Uses the recovered previous pre-query " +
  "to current post-query timing; older Task versions used midpoints. GUI parity remains unverified. This is not CPU Utility: " +
  "that binary exposes no per-PID CPU Utility column, and PDH " +
  "% Processor Utility is a separate machine-wide counter. The cycle path " +
  "is unclamped; Task shows — when unavailable or regressed, where that " +
  "binary writes 0.0%.";

/**
 * Machine-wide PDH Utility presentation. There is no validated per-process
 * or per-logical-CPU Utility mapping in Task, and none is invented here.
 */
export const CPU_UTILITY_DETAIL =
  "Frequency-adjusted machine-wide Windows PDH % Processor Utility, " +
  "sampled by a nonblocking PDH worker requested on native sampler ticks. Task does not invent a " +
  "per-logical-CPU or per-process Utility value. The inspected Windows 11 " +
  "23H2 Task Manager (10.0.22621.6133) exposed per-process CPU, CPU time, " +
  "and Cycle columns, not a per-PID CPU Utility column; any Task Manager " +
  "comparison must be build-specific and must never treat a grouped row as " +
  "a same-PID reading. Unmeasured points stay gaps and are never shown as " +
  "0 percent.";
