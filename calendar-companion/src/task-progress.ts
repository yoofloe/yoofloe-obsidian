// Only compare successful, versioned tool outputs. Keep at most six references to
// existing results in memory. An intervening write or another tool ends the cycle.
export class ReadCycle {
  private recent: { result: string; round: number }[] = [];
  reset(): void { this.recent.length = 0; }
  record(name: string, result: string, round: number, interrupted: boolean): boolean {
    if (interrupted || (name !== "read_notes" && name !== "read_next")) {
      this.reset();
      return false;
    }
    const reads = this.recent;
    reads.push({ result, round });
    if (reads.length > 6) reads.shift();
    return reads.length === 6 && reads[0].result !== reads[1].result &&
      reads.slice(2).every((read, i) => read.result === reads[i].result && read.round > reads[i].round);
  }
}

interface PausedTask {
  hasPendingResponse: boolean;
  pausedForInput: boolean;
  pausedForCompaction: boolean;
  pausedForServer: boolean;
  pausedForConnection: boolean;
}

export function resumeAction(task: PausedTask, compactNext: boolean) {
  if (task.hasPendingResponse) return {
    label: "Check response", hint: "Retrieve the existing response and handle its permitted actions. No new model request."
  };
  if (compactNext) return {
    label: task.pausedForCompaction ? "Retry compaction" : "Compact context",
    hint: "Compression counts toward the limit. This task can continue with further paid requests."
  };
  if (task.pausedForInput) return {
    label: "Check input & continue", hint: "Check the input again, then continue with paid requests."
  };
  if (task.pausedForServer || task.pausedForConnection || task.pausedForCompaction) return {
    label: "Send new request", hint: "Sending again may incur additional API charges. Confirmed edits are kept."
  };
  return { label: "Continue", hint: "Continue with the original permissions. Additional API charges may apply." };
}
