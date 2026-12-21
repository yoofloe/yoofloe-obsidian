// The same checks run for the local estimate and immediately before sending.
// Keep recovery independent of the wording of a Notice or a saved diagnostic.
const inputMessages = {
  selectionChanged: "The reference changed. Select the passage again in the note or remove the selection, then send.",
  noteChanged: "The reference changed. Refresh the whole note or remove the reference, then send.",
  review: "Review this reference. Select the text again or remove the reference before sending.",
  referenceMissing: "The reference note is unavailable. Remove the reference or reopen the note and select the text again.",
  referenceExcluded: "This reference is outside the permitted note paths. Remove the reference or select text from an allowed note.",
  referenceCredential: "A possible API key or private key was found in the reference. Remove it or select a different passage.",
  sourceMissing: "The attached note is unavailable. Choose another note or disconnect it before sending.",
  sourceExcluded: "The attached note is outside the permitted data scope. Choose another note or disconnect it before sending.",
  folders: "Check the working folder and excluded paths in Access. Use folder paths relative to this vault.",
  credential: "A possible API key or private key was found. This material was not sent. Remove it or choose other notes.",
};

export class InputIssue extends Error {
  constructor(readonly kind: keyof typeof inputMessages) { super(inputMessages[kind]); }
}
