import type { ToolContext } from "./tool-context";
import { canvasDocument, parseConcepts, parseStudy, studyInstruction, studyMarkdown, studySource, StudyRound, validateCanvas,
  type ConceptMap, type StudyItem, type StudyMode } from "./study";

const names = { cards: "Flashcards", quiz: "Quiz", glossary: "Glossary", canvas: "Concept map" };

function button(el: HTMLElement, label: string, action: () => void, primary = false): HTMLButtonElement {
  const control = el.createEl("button", { text: label, cls: primary ? "mod-cta" : "", attr: { type: "button" } });
  control.addEventListener("click", action);
  return control;
}

function practice(el: HTMLElement, items: StudyItem[], quiz: boolean, written: boolean): void {
  let round = new StudyRound(items);
  const draw = (focus = false) => {
    el.empty();
    const card = el.createDiv({ cls: "y-tools-card y-study-card" });
    const item = round.active;
    if (!item) {
      const hits = round.items.length - round.totalMissed;
      const title = card.createEl("strong", { text: quiz ? "Quiz complete" : "Deck complete", attr: { tabindex: "-1" } });
      card.createEl("p", { text: hits + " of " + round.items.length + (quiz ? " correct" : " remembered"), attr: { role: "status" } });
      const row = card.createDiv({ cls: "y-tools-row" });
      if (round.totalMissed) button(row, "Retry missed (" + round.totalMissed + ")", () => { round = round.retry(); draw(true); }, true);
      button(row, "Restart all", () => { round = new StudyRound(items); draw(true); });
      if (focus) title.focus();
      return;
    }
    const progress = card.createDiv({ cls: "y-tools-row" });
    progress.createSpan({ text: (round.index + 1) + " / " + round.items.length, cls: "y-tools-hint" });
    progress.createEl("progress", { attr: { max: round.items.length, value: round.index + 1, "aria-label": "Study progress" } });
    const prompt = card.createEl("p", { text: item.question, cls: "y-study-question", attr: { tabindex: "-1" } });
    const answer = written ? card.createEl("textarea", { cls: "y-tools-input", attr: {
      "aria-label": "Your answer", rows: "3", maxlength: "1200", placeholder: "Type an answer for local review"
    } }) : undefined;
    if (answer) card.createEl("p", { cls: "y-tools-hint", text: "Your answer stays here and clears on the next question." });
    const feedback = card.createDiv({ attr: { "aria-live": "polite" } });
    const actions = card.createDiv({ cls: "y-tools-row" });
    const next = () => {
      actions.empty();
      button(actions, round.index + 1 === round.items.length ? "See results" : "Next", () => { round.advance(); draw(true); }, true).focus();
    };
    const reveal = (choice?: string) => {
      if (round.shown) return;
      round.reveal();
      if (answer) answer.readOnly = true;
      actions.empty();
      if (choice !== undefined) {
        round.grade(choice === item.answer);
        feedback.createEl("strong", { text: round.correct ? "Correct" : "Review this one", cls: round.correct ? "y-study-hit" : "y-study-miss" });
        if (!round.correct) feedback.createEl("p", { text: "Your answer · " + choice, cls: "y-tools-hint" });
      }
      feedback.createEl("p", { text: item.answer, cls: "y-study-answer" });
      feedback.createEl("p", { text: item.explanation });
      if (quiz && !written) next();
      else {
        button(actions, "Review again", () => { round.grade(false); next(); }).focus();
        button(actions, written ? "I got it right" : "Remembered", () => { round.grade(true); next(); }, true);
      }
    };
    if (quiz && !written) {
      actions.addClass("y-study-choices");
      item.choices.forEach((choice, index) => {
        button(actions, (index + 1) + ". " + choice, () => reveal(choice));
      });
    } else button(actions, "Show answer", () => reveal(), true);
    if (focus) (answer ?? prompt).focus();
  };
  draw();
}

function previewMap(el: HTMLElement, map: ConceptMap): void {
  el.createEl("strong", { text: map.topic });
  el.createEl("p", { cls: "y-tools-hint", text: "Each branch becomes a connected group of text cards." });
  const list = el.createDiv({ cls: "y-tools-list" });
  for (const branch of map.branches) {
    const row = list.createDiv({ cls: "y-tools-card y-study-branch" });
    row.createSpan({ text: branch.relation + " → ", cls: "y-tools-hint" });
    row.createEl("strong", { text: branch.concept });
    const details = row.createEl("ul");
    for (const fact of branch.details) details.createEl("li", { text: fact });
  }
}

function previewGlossary(el: HTMLElement, items: StudyItem[]): void {
  const list = el.createDiv({ cls: "y-tools-list" });
  items.forEach((item, index) => {
    const entry = list.createEl("details", { cls: "y-tools-card" });
    entry.createEl("summary", { text: item.question });
    entry.createEl("p", { text: item.answer });
    entry.createEl("p", { cls: "y-tools-hint", text: item.explanation });
    entry.open = index === 0;
  });
}

export function renderStudy(panel: HTMLElement, ctx: ToolContext, mode: StudyMode): void {
  const isMap = mode === "canvas";
  const note = ctx.source, selected = ctx.selection;
  if (!note) {
    panel.createEl("p", { cls: "y-tools-hint", text: "Open a note or select a passage first." });
    return;
  }
  const path = note.path;
  const controls = panel.createDiv({ cls: "y-tools-row" });
  const amount = controls.createEl("select", { attr: { "aria-label": isMap ? "Maximum branches" : "Maximum items" } });
  for (const n of isMap ? [3, 5, 6] : [3, 5, 10]) {
    const label = { cards: "cards", quiz: "questions", glossary: "terms", canvas: "branches" }[mode];
    amount.createEl("option", { value: String(n), text: "Up to " + n + " " + label });
  }
  amount.value = "5";
  const format = mode === "quiz" ? controls.createEl("select", { attr: { "aria-label": "Quiz format" } }) : null;
  format?.createEl("option", { value: "choices", text: "Multiple choice" });
  format?.createEl("option", { value: "written", text: "Written answer" });
  let busy = false, saved = false;
  const generate = button(controls, "Generate", () => { void run(); }, true);
  panel.createEl("p", { cls: "y-tools-hint", text: (selected ? "Selected text" : note.path) +
    " · Review the source before sending. API charges apply." });
  const result = panel.createDiv({ cls: "y-study-result" });
  const saving = panel.createDiv({ cls: "y-tools-row" });
  const current = () => ctx.current() && panel.contains(result);
  const failure = (error: unknown) => {
    if (current()) ctx.status(error instanceof Error ? error.message : "Study materials could not be prepared.");
  };
  const lock = (value: boolean) => {
    busy = generate.disabled = amount.disabled = value;
    if (format) format.disabled = value;
    saving.querySelectorAll("button,input").forEach(control => control.toggleAttribute("disabled", value || saved));
  };

  function offerSave(document: string): void {
    saved = false;
    saving.empty();
    const suffix = isMap ? ".canvas" : ".md";
    const file = saving.createEl("input", { cls: "y-tools-input", attr: { "aria-label": "New file name", type: "text", maxlength: "128" } });
    file.value = (ctx.source?.title.slice(0, 60) || "Study") + " - " + names[mode] + suffix;
    const save = button(saving, isMap ? "Save canvas" : "Save note", () => { void persist(); });
    async function persist(): Promise<void> {
      if (!current() || busy || save.disabled) return;
      const name = file.value.trim();
      if (!name || name.startsWith(".") || /[/\\:*?"<>|]/.test(name)) {
        ctx.status("Enter a file name without a folder.");
        return;
      }
      const path = name.endsWith(suffix) ? name : name + suffix;
      lock(true);
      try {
        if (isMap) await ctx.canvas(path, document);
        else await ctx.create(path, document);
        saved = true;
      } catch (error) { failure(error); }
      finally {
        if (current()) {
          lock(false);
          if (saved) save.setText("Saved");
        }
      }
    }
  }

  async function run(): Promise<void> {
    if (!current() || busy) return;
    const count = Number(amount.value), written = format?.value === "written";
    lock(true);
    try {
      // Revalidate the selection version even on repeat generations.
      const source = await ctx.read(path);
      if (!current()) return;
      if (ctx.selection !== selected || selected && source !== selected)
        throw Error("The selection changed. Select the passage again.");
      const text = await ctx.ask(studyInstruction(mode, count, written), studySource(source), [path]);
      if (!current()) return;
      if (mode === "canvas") {
        const map = parseConcepts(text, count);
        const json = canvasDocument(map);
        validateCanvas(json);
        result.empty();
        previewMap(result, map);
        offerSave(json);
      } else {
        const items = parseStudy(text, written ? "cards" : mode, count);
        result.empty();
        if (mode === "glossary") previewGlossary(result, items);
        else practice(result, items, mode === "quiz", written);
        offerSave(studyMarkdown(items, mode));
      }
      generate.setText("Generate again");
      ctx.status("Ready. Review the content before saving.");
    } catch (error) { failure(error); }
    finally { if (current()) lock(false); }
  }
}
