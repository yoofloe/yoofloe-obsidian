import { TFile, type App, type TFolder } from "obsidian";
import { currentFolder, exportKey, unchanged, verifyMailExport, type MailProof } from "./eml-cleanup-proof";
import { readCopyCheck } from "./eml-copy-check";
import { binaryDigest } from "./generated-files";

export type CleanupItem = { proof: MailProof; key: string };
export type CleanupPlan = { items: CleanupItem[]; kept: { path: string; reason: string }[] };
export type CleanupAction = "trash" | "delete";

export async function inspectOriginals(app: App, folder: TFolder, live: () => boolean, progress: (n: number) => void) {
  const { vault } = app, path = folder.path;
  const valid = () => live() && app.vault === vault && currentFolder(app, folder, path);
  const plan: CleanupPlan = { items: [], kept: [] };
  let n = 0;
  for (const source of [...folder.children]) {
    if (!valid()) throw Error("Scan interrupted");
    if (!(source instanceof TFile) || source.parent !== folder || !/\.eml$/i.test(source.name)) continue;
    if (++n % 8 === 0) { progress(n); await new Promise<void>(r => window.setTimeout(r, 0)); }
    const proof = await verifyMailExport(app, source, valid).catch(() => "Unable to verify this file.");
    if (!valid()) throw Error("Scan interrupted");
    if (typeof proof === "string") plan.kept.push({ path: source.path, reason: proof });
    else plan.items.push({ proof, key: await exportKey(proof) });
  }
  return plan;
}

function stable(app: App, proof: MailProof) {
  return unchanged(app, proof.source) && unchanged(app, proof.note) && proof.assets.every(a => unchanged(app, a));
}

// No item is selected by default. Bind the confirmation to an exact set, mode and snapshot.
export async function planRemoval(app: App, folder: TFolder, selected: CleanupItem[], action: CleanupAction, code: string,
  allowLogos: boolean, live: () => boolean) {
  const { vault } = app, base = folder.path;
  const valid = () => live() && app.vault === vault && currentFolder(app, folder, base);
  if (!selected.length || !valid() || (action !== "delete" && action !== "trash")) throw Error("Nothing selected");
  const check = action === "delete" ? await readCopyCheck(app, code, valid) : null;
  const items = [...selected];
  for (const { proof, key } of items) {
    if (!valid() || !stable(app, proof) || proof.source.file.parent !== folder || proof.omittedLogos && !allowLogos ||
        check && !await check.matches(key)) throw Error("Recheck required");
  }
  let used = false;
  return async (progress: (index: number, path: string) => void) => {
    if (used) throw Error("Already used");
    used = true;
    const problems: { path: string; reason: string }[] = [];
    let completed = 0;
    for (const { proof, key } of items) {
      if (!valid()) break;
      const path = proof.source.path;
      progress(completed + problems.length + 1, path);
      let attempted = false;
      try {
        const ready = () => valid() && stable(app, proof) && (!check || check.valid());
        if (!ready()) throw Error();
        const now = await verifyMailExport(app, proof.source.file, ready);
        if (!ready() || typeof now === "string" || now.sourceHash !== proof.sourceHash ||
            now.omittedLogos !== proof.omittedLogos || await exportKey(now) !== key ||
            check && (!await check.recheck() || !await check.matches(key))) throw Error();
        const stat = await vault.adapter.stat(path);
        if (!ready() || stat?.type !== "file" || stat.size !== proof.source.size ||
            await binaryDigest(await vault.readBinary(proof.source.file)) !== proof.sourceHash || !ready()) throw Error();
        attempted = true;
        if (action === "delete" && check) await vault.adapter.remove(path);
        else if (action === "trash") await vault.adapter.trashLocal(path);
        else throw Error();
        if (await vault.adapter.exists(path)) throw Error();
        completed++;
      } catch {
        problems.push({ path, reason: attempted ? "Removal unconfirmed. Check the original and trash before trying again." :
          "Files, settings or verification changed. Scan again." });
        if (attempted) break;
      }
    }
    return { completed, problems, untouched: items.length - completed - problems.length };
  };
}
