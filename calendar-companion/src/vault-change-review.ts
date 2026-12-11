export type VaultChange =
  | { kind: "append" | "replace" | "selection" | "properties"; path: string; before: string; after: string }
  | { kind: "create"; path: string; after: string }
  | { kind: "rename"; path: string; target: string }
  | { kind: "folder"; path: string }
  | { kind: "asset"; path: string; name: string; bytes: number };

export type ReviewDecision = "approve" | "skip" | "superseded";
// Scoped to the pending proposal in memory. Never part of the task journal.
export interface VaultChangeReview { id: string; changes: readonly VaultChange[]; revisionDraft?: string }
export type ReviewVaultChanges = (changes: readonly VaultChange[]) => Promise<ReviewDecision>;

export class VaultReviewInterrupted extends Error {
  constructor(readonly reason: "declined" | "superseded" | "stale") {
    super(reason === "stale" ? "The proposed change is out of date. Current notes are kept. Start a new request to review an updated proposal."
      : reason === "superseded" ? "The proposed change was set aside for your new direction."
      : "Changes skipped. Your earlier confirmed work is kept.");
  }
}
