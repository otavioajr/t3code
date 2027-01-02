export function isInlineCommand(language: string, code: string) {
  const command = code.trim();
  return (
    // Unlabeled fences are usually commands too.
    /^(?:text|sh|bash|zsh|fish|shell|console|terminal|powershell|pwsh|ps1|cmd|bat)$/i.test(
      language,
    ) &&
    code.endsWith("\n") &&
    command.length > 0 &&
    !command.endsWith("\\") &&
    // Control and invisible format characters (bidi overrides, zero-width) can
    // make the rendered command differ from what the terminal would receive.
    // Newlines are allowed: each line runs in order.
    !/[\p{Cc}\p{Cf}]/u.test(code.slice(0, -1).replaceAll("\n", ""))
  );
}

// A backtick fence's info string can't hold backticks, else the line is an inline code span.
const FENCE = /^ {0,3}((?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(?:(`{3,})(?=[^`]*$)|(~{3,}))/;
const CLOSING_FENCE = /^( *)(`{3,}|~{3,})[ \t]*$/;
/** `indent` is the content column of the list item a fence opened in. */
export interface OpenFence {
  readonly marker: string;
  readonly indent: number;
}

/** Tabs advance to the next multiple of four, as CommonMark measures indentation. */
function columnWidth(text: string): number {
  let column = 0;
  for (const char of text) column = char === "\t" ? column + 4 - (column % 4) : column + 1;
  return column;
}

/** A nonblank line left of a list fence's content column ends its list item, and the fence with it. */
export function fenceSurvives(line: string, fence: OpenFence | null): OpenFence | null {
  if (fence === null || fence.indent === 0 || line.trim().length === 0) return fence;
  return columnWidth(/^[ \t]*/.exec(line)![0]) < fence.indent ? null : fence;
}

/** The fence `line` opens when none is open, or `fence` itself when `line` closes it. */
export function fenceMarker(line: string, fence: OpenFence | null): OpenFence | undefined {
  if (fence === null) {
    const open = FENCE.exec(line);
    if (open === null) return undefined;
    const marker = open[2] ?? open[3]!;
    return { marker, indent: open[1] ? columnWidth(open[0].slice(0, -marker.length)) : 0 };
  }
  const close = CLOSING_FENCE.exec(line);
  return close !== null &&
    close[1]!.length <= fence.indent + 3 &&
    close[2]![0] === fence.marker[0] &&
    close[2]!.length >= fence.marker.length
    ? fence
    : undefined;
}

// Native Markdown strips trailing newlines and also reports unterminated fences as complete.
export function inlineCommandFences(markdown: string) {
  const blocks: Array<{ start: number; end: number; language: string; code: string }> = [];
  if (!markdown.includes("```") && !markdown.includes("~~~")) return blocks;
  let fence: OpenFence | null = null;
  let start = 0;
  let body = 0;
  let language = "";
  let pos = 0;
  for (const line of markdown.split("\n")) {
    fence = fenceSurvives(line, fence);
    const marker = fenceMarker(line, fence);
    const end = pos + line.length;
    if (marker && !fence) {
      start = pos;
      body = end + 1;
      language =
        line
          .slice(line.indexOf(marker.marker) + marker.marker.length)
          .trim()
          .split(/\s+/, 1)[0] ?? "";
      fence = marker;
    } else if (marker) {
      const code = markdown.slice(body, pos);
      if (markdown.startsWith(marker.marker, start) && isInlineCommand(language || "text", code)) {
        blocks.push({ start, end, language, code: code.replace(/\n+$/, "") });
      }
      fence = null;
    }
    pos = end + 1;
  }
  return blocks;
}
