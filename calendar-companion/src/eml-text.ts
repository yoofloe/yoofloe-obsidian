// Never pass mail markup to the browser or a Markdown renderer. Only our own formatting is active.
export function clean(value: string): string {
  return value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim();
}
export function literal(value: string): string {
  return clean(value).replace(/[&<>[\]|\x60\\*_$#{}^~%!=@]/g, c => "&#" + c.charCodeAt(0) + ";")
    .replace(/\bwww\./gi, word => word.slice(0, 3) + "&#46;")
    .replace(/^(\d+)([.)])\s/, (_, n: string, c: string) => n + (c === "." ? "&#46; " : "&#41; "))
    .replace(/^[-+]/, c => "&#" + c.charCodeAt(0) + ";")
    .replace(/:(?=\/\/|:)/g, "&#58;");
}
