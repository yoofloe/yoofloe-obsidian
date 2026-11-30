import { App, MarkdownView, TFile, TFolder, normalizePath, parseYaml, stringifyYaml, type Vault } from "obsidian";
import { type AgentFile, type AgentHost, type WorkJournal } from "./vault-agent";
import { vaultPath } from "./agent-policy";
import { binaryDigest, generatedCachePath, generatedPath, MAX_GENERATED_BYTES, validateGeneratedBytes } from "./generated-files";
import { VaultReviewInterrupted } from "./vault-change-review";
export function obsidianAgentHost(app: App, vault: Vault, current: () => boolean, saveJournal: (journal: WorkJournal) => Promise<void>): AgentHost {
  const guard = () => { if (!current() || app.vault !== vault) throw Error("The task stopped or the vault changed."); };
  const fileFor = (file: AgentFile): TFile => { guard(); const item = vault.getAbstractFileByPath(file.path); if (!(item instanceof TFile) || item !== file.identity) throw Error("The note was renamed or replaced."); return item; };
  const record = (file: TFile): AgentFile => ({ identity: file, path: file.path, title: file.basename, size: file.stat.size });
  const viewFor = (file: TFile) => app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view).find((view): view is MarkdownView => view instanceof MarkdownView && view.file === file && view.getMode() === "source");
  const editorFor = (file: TFile) => viewFor(file)?.editor;
  const folderPaths = (path: string) => path.split("/").reduce<string[]>((paths, part) => [...paths, paths.length ? paths[paths.length - 1] + "/" + part : part], []);
  const ensure = async (path: string) => {
    for (const name of folderPaths(path)) {
      guard(); const item = vault.getAbstractFileByPath(name); if (item && !(item instanceof TFolder)) throw Error("A folder name conflicts with a file."); if (!item) await vault.createFolder(name);
    }
  };
  const read = async (file: AgentFile) => { const item = fileFor(file), editor = editorFor(item); const value = editor ? editor.getValue() : await vault.read(item); fileFor(file); return editorFor(item)?.getValue() ?? value; };
  return {
    file: path => {
      guard();
      const item = vault.getFileByPath(path);
      return item?.path === path && item.extension.toLowerCase() === "md" ? record(item) : undefined;
    },
    files: folder => {
      guard();
      if (folder === undefined) return vault.getMarkdownFiles().map(record);
      const root = folder ? vault.getFolderByPath(folder) : vault.getRoot();
      if (!root || folder && root.path !== folder) return [];
      const notes: AgentFile[] = [];
      const visit = (directory: TFolder) => {
        for (const item of directory.children) {
          if (item instanceof TFolder) visit(item);
          else if (item instanceof TFile && item.extension.toLowerCase() === "md") notes.push(record(item));
        }
      };
      visit(root);
      return notes;
    },
    isCurrentNote: file => { try { fileFor(file); return true; } catch { return false; } },
    read: async file => { try { return await read(file); } catch { return null; } },
    async replace(file, expected, text) {
      const item = fileFor(file), view = viewFor(item), editor = view?.editor;
      if (editor && view) { if (editor.getValue() !== expected) throw Error("The note has newer unsaved edits."); editor.transaction({ changes: [{ from: { line: 0, ch: 0 }, to: editor.offsetToPos(expected.length), text }] }, "yoofloe-ai-task"); guard(); await view.save(); }
      else await vault.process(item, original => { fileFor(file); if (editorFor(item) || original !== expected) throw Error("The note changed during this task."); return text; });
      guard(); if (await read(file) !== text) throw Error("The saved edit could not be confirmed. The backup is kept; no retry was made.");
    },
    async create(path, text) {
      guard(); vaultPath(path); const normalized = normalizePath(path); if (normalized !== path || vault.getAbstractFileByPath(path)) throw Error("That filename exists or is invalid. Choose another name.");
      const file = await vault.create(path, text); guard(); if (await vault.read(file) !== text || vault.getAbstractFileByPath(path) !== file) throw Error("The created note could not be confirmed. No existing file was overwritten."); return record(file);
    },
    async createAsset(asset, path) {
      guard(); generatedPath(path); if (normalizePath(path) !== path || vault.getAbstractFileByPath(path)) throw Error("That attachment path already exists or is invalid.");
      const cached = generatedCachePath(vault.configDir, asset), stat = await vault.adapter.stat(cached);
      if (!stat || stat.type !== "file" || stat.size !== asset.bytes || stat.size > MAX_GENERATED_BYTES) throw Error("The generated result is unavailable in the local cache.");
      const bytes = await vault.adapter.readBinary(cached); validateGeneratedBytes(bytes, asset.extension);
      if (await binaryDigest(bytes) !== asset.sha256) throw Error("The cached generated file changed.");
      const slash = path.lastIndexOf("/");
      guard();
      if (vault.getAbstractFileByPath(path) || slash > 0 && !vault.getFolderByPath(path.slice(0, slash))) throw Error("The planned attachment path changed.");
      const file = await vault.createBinary(path, bytes); guard();
      if (vault.getAbstractFileByPath(path) !== file || await binaryDigest(await vault.readBinary(file)) !== asset.sha256) throw Error("The saved attachment could not be confirmed.");
    },
    async assetHash(path) {
      guard(); generatedPath(path); const file = vault.getAbstractFileByPath(path);
      if (!file) return null; if (!(file instanceof TFile) || file.stat.size > MAX_GENERATED_BYTES) return "exists";
      const value = await binaryDigest(await vault.readBinary(file)); guard(); return vault.getAbstractFileByPath(path) === file ? value : "changed";
    },
    async trashAsset(path, hash) {
      guard(); generatedPath(path); const file = vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.stat.size > MAX_GENERATED_BYTES) throw Error("The attachment changed. Its newer contents are kept.");
      const before = { ...file.stat }, diskBefore = await vault.adapter.stat(path);
      if (!diskBefore || await this.assetHash?.(path) !== hash) throw Error("The attachment changed. Its newer contents are kept.");
      const diskAfter = await vault.adapter.stat(path);
      guard(); if (vault.getAbstractFileByPath(path) !== file || !diskAfter || file.stat.mtime !== before.mtime || file.stat.size !== before.size || file.stat.ctime !== before.ctime || diskAfter.mtime !== diskBefore.mtime || diskAfter.size !== diskBefore.size || diskAfter.ctime !== diskBefore.ctime) throw Error("The attachment changed during recovery. Its newer contents are kept.");
      await app.fileManager.trashFile(file); guard(); if (vault.getAbstractFileByPath(path) === file) throw Error("Attachment recovery could not be confirmed.");
    },
    async rename(file, path, expected, verifyBeforeMove) {
      if (expected !== undefined) {
        const now = await read(file).catch(() => null);
        guard();
        if (now !== expected) throw new VaultReviewInterrupted("stale");
      }
      const item = fileFor(file);
      vaultPath(path);
      if (vault.getAbstractFileByPath(path)) {
        if (expected !== undefined) throw new VaultReviewInterrupted("stale");
        throw Error("The destination name already exists.");
      }
      // Link edits are separate, version-checked tool actions; a move never silently changes other notes.
      verifyBeforeMove?.();
      await vault.rename(item, normalizePath(path)); guard(); if (item.path !== path || vault.getAbstractFileByPath(path) !== item) throw Error("The move could not be confirmed."); file.path = item.path; file.title = item.basename;
    },
    missingFolders(path) {
      guard(); vaultPath(path, true);
      return folderPaths(path).filter(name => {
        const item = vault.getAbstractFileByPath(name);
        if (item && !(item instanceof TFolder)) throw Error("A file occupies a proposed folder path.");
        return !item;
      });
    },
    async folder(path) {
      guard(); vaultPath(path, true);
      const existing = vault.getAbstractFileByPath(path);
      if (existing instanceof TFolder) return false;
      const slash = path.lastIndexOf("/");
      if (existing || slash > 0 && !vault.getFolderByPath(path.slice(0, slash))) throw Error("A proposed folder or its parent changed.");
      await vault.createFolder(path);
      guard();
      return true;
    },
    renderProperties(expected, values) {
      const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(expected);
      const raw: unknown = match ? parseYaml(match[1]) : {};
      if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) throw Error("This note's properties are not a YAML object.");
      const frontmatter = { ...(raw as Record<string, unknown> | null), ...values };
      return "---\n" + stringifyYaml(frontmatter).trimEnd() + "\n---\n" + expected.slice(match?.[0].length ?? 0);
    },
    affected: path => { guard(); return Object.entries(app.metadataCache.resolvedLinks).filter(([, links]) => !!links[path]).map(([source]) => source); },
    async trash(file, expected) {
      if (expected !== undefined) {
        const now = await read(file).catch(() => null);
        guard();
        if (now !== expected) throw new VaultReviewInterrupted("stale");
      }
      const item = fileFor(file);
      await app.fileManager.trashFile(item);
      guard();
      if (vault.getAbstractFileByPath(file.path) === item) throw Error("Moving this note to Trash could not be confirmed.");
    },
    async backup(_path, text) {
      await ensure("Yoofloe AI/Backups"); const path = `Yoofloe AI/Backups/${crypto.randomUUID()}.md`; guard(); const file = await vault.create(path, text); guard();
      if (await vault.read(file) !== text) throw Error("The original backup could not be confirmed. The source note was not changed."); return path;
    },
    async readBackup(path) { guard(); if (!/^Yoofloe AI\/Backups\/[0-9a-f-]+\.md$/.test(path)) throw Error("Invalid backup reference."); const file = vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw Error("The backup is missing."); return await vault.read(file); },
    async persist(journal) {
      guard();
      await saveJournal(journal);
      guard();
    },
  };
}
