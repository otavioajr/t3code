import { draftPromptPreview } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import {
  formatTerminalContextReference,
  normalizeTerminalContextText,
  type TerminalContextReferenceSource,
  type TerminalContextSelection,
} from "@t3tools/client-runtime/state/terminal-context";
export {
  formatTerminalContextReference,
  normalizeTerminalContextText,
  formatTerminalContextLabel,
  type TerminalContextDraft,
  type TerminalContextReferenceSource,
  type TerminalContextSelection,
} from "@t3tools/client-runtime/state/terminal-context";
import { msg } from "gt-react";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import type { MessageResolver } from "~/i18n/messages";

const INLINE_TERMINAL_CONTEXT_PLACEHOLDER = "\uFFFC";

function hasTerminalContextText(context: { text: string }): boolean {
  return normalizeTerminalContextText(context.text).length > 0;
}

export function isTerminalContextExpired(context: { text: string }): boolean {
  return !hasTerminalContextText(context);
}

export function filterTerminalContextsWithText<T extends { text: string }>(
  contexts: ReadonlyArray<T>,
): T[] {
  return contexts.filter((context) => hasTerminalContextText(context));
}

export function terminalContextDisplayLabel(
  {
    terminalLabel,
    lineStart,
    lineEnd,
  }: Pick<TerminalContextSelection, "terminalLabel" | "lineStart" | "lineEnd">,
  resolve: MessageResolver,
): string {
  return lineStart === lineEnd
    ? resolve(msg`${{ terminalLabel }} line ${{ lineStart }}`)
    : resolve(msg`${{ terminalLabel }} lines ${{ lineStart }}-${{ lineEnd }}`);
}

export function terminalContextDisplayLabels(
  contexts: ReadonlyArray<TerminalContextReferenceSource>,
  resolve: MessageResolver,
): ReadonlyMap<string, string> {
  return new Map(
    contexts.map((context) => [
      toKindScopedComposerContextId("terminal", context.id),
      terminalContextDisplayLabel(context, resolve),
    ]),
  );
}

/** An unsent draft's row text, its terminal chips named in the user's language. */
export function composerDraftPreview(
  draft: {
    readonly prompt: string;
    readonly terminalContexts: ReadonlyArray<TerminalContextReferenceSource>;
  },
  resolve: MessageResolver,
): string {
  const terminalLabels = terminalContextDisplayLabels(draft.terminalContexts, resolve);
  return draftPromptPreview(
    draft.prompt,
    (reference) =>
      (reference.kind === "terminal" ? terminalLabels.get(reference.contextId) : undefined) ??
      reference.label,
  );
}

export function migrateLegacyTerminalContextPlaceholders(
  prompt: string,
  contexts: ReadonlyArray<TerminalContextReferenceSource>,
): string {
  if (!prompt.includes(INLINE_TERMINAL_CONTEXT_PLACEHOLDER)) return prompt;
  let index = 0;
  return prompt.replaceAll(INLINE_TERMINAL_CONTEXT_PLACEHOLDER, () => {
    const context = contexts[index];
    index += 1;
    return context ? formatTerminalContextReference(context) : "";
  });
}
