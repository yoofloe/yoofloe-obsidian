import { workbookTables, type ExcelJob } from "./excel-tables";
import { ExcelFailure } from "./excel-failure";
import { workbookWindows } from "./excel-large";

// The worker receives only one local workbook, its format and its output budget.
async function processWorkbook(job: ExcelJob) {
  try {
    const result = workbookTables(job);
    return result.markdown ? result : { code: "empty" };
  } catch (error) {
    // Only validated, bounded OOXML can use the reduced path. Never try to
    // bypass malformed, encrypted or unsupported package checks.
    if (job.ext !== "xlsx" || !(error instanceof ExcelFailure) ||
        error.code !== "size" && error.code !== "expanded") throw error;
    const blocks: string[] = [];
    let budget = job.budget;
    for await (const data of workbookWindows(job.data)) {
      const { markdown } = workbookTables({ ...job, data, budget });
      if (!markdown) continue;
      budget -= new TextEncoder().encode(markdown).byteLength;
      blocks.push(markdown);
    }
    return blocks.length ? { markdown: blocks.join(""), partial: false } : { code: "empty" };
  }
}

self.onmessage = (event: MessageEvent<ExcelJob>) => {
  void processWorkbook(event.data).then(output => self.postMessage(output), (error: unknown) => {
    self.postMessage({ code: error instanceof ExcelFailure ? error.code : "parse" });
  });
};
