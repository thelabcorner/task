/**
 * Lifecycle gate for on-demand history replay. Uses existing native history
 * queries; never starts an interval or subscribes to a second sampler.
 * A slow IPC response arriving after suspend/unmount or a newer restore
 * cannot overwrite a more recent history generation.
 */
export function createEvidenceReplayGate<T>(
  read: () => Promise<T>,
  commit: (observations:T) => void,
) {
  let live = true;
  let epoch = 0;
  let suspended = false;
  const wake = () => {
    if (!live || suspended) return;
    const mine = ++epoch;
    void read().then(value => {
      if (live && !suspended && mine === epoch) commit(value);
    }).catch(() => {
      // Transient history read failure never prevents ordinary live samples.
    });
  };
  return {
    wake,
    suspend() { if(live) { suspended=true; epoch++; } },
    resume() { if(live) { suspended=false; wake(); } },
    close() { live=false; epoch++; },
  };
}

/** Probe compact, source-evidence-only history once per keeper. Only a
 * genuinely unregistered command uses the older full Flight Recorder frames;
 * native permission and transport failures propagate unchanged. */
export function createDeviceEvidenceReader<T>(
  invoke: (command: string, args: {sequence:number;limit:number}) => Promise<T>,
  limit = 180,
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 360)
    throw new RangeError("Invalid device evidence replay window");
  let compactSupported = true;
  const args = {sequence:0, limit};
  const isMissingCommand = (failure: unknown): boolean => {
    const message = String(failure);
    return /(?:unknown|unrecognized|not found|not registered).*command|command.*(?:unknown|unrecognized|not found|not registered)/i.test(message)
      || /unknown ipc command/i.test(message);
  };
  return async (): Promise<T> => {
    if (compactSupported) {
      try {
        return await invoke("get_device_evidence_since", args);
      } catch (failure) {
        if (!isMissingCommand(failure)) throw failure;
        compactSupported = false;
      }
    }
    return invoke("get_history_since", args);
  };
}
