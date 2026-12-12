import type { App } from "obsidian";

export interface ToolFile {
  path: string;
  title: string;
  size: number;
  mtime: number;
}

export interface ToolContext {
  app: App;
  source: ToolFile | null;
  selection: string;
  folder: string;
  current(): boolean;
  files(): ToolFile[];
  read(path: string): Promise<string>;
  open(path: string, line?: number): Promise<void>;
  reviewDigest?(path: string): string | undefined;
  ask(instruction: string, data: string, sources?: readonly string[], titlesOnly?: boolean): Promise<string>;
  status(message: string): void;
  create(path: string, markdown: string): Promise<void>;
  link(path: string, before: string, target: ToolFile): Promise<void>;
  replace(path: string, before: string, after: string): Promise<void>;
  move(path: string, before: string, target: string): Promise<void>;
  properties(path: string, before: string, values: Record<string, unknown>): Promise<void>;
  canvas(path: string, json: string): Promise<void>;
}
