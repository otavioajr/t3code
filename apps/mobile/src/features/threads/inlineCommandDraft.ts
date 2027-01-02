import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isInlineCommandPrompt,
  type InlineCommandDraft,
} from "@t3tools/client-runtime/state/inline-command";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { appAtomRegistry } from "../../state/atom-registry";
import { hasComposerDraftOperations } from "../../state/composerDraftOperations";
import {
  composerContextImportsAtom,
  composerDraftsAtom,
  composerDraftsLoadedAtom,
  reserveComposerCommandPrompt,
} from "../../state/use-composer-drafts";

interface CommandEditor {
  readonly owner: object;
  readonly ready: () => boolean;
  readonly flush: () => Promise<boolean> | undefined;
}

const editors = new Map<string, CommandEditor>();

export function registerCommandEditor(key: string, editor: CommandEditor) {
  editors.set(key, editor);
  return () => {
    if (editors.get(key) === editor) editors.delete(key);
  };
}

export async function prepareCommandDraft(thread: ScopedThreadRef) {
  const key = scopedThreadKey(thread);
  const owner = editors.get(key)?.owner;
  if (!owner) return null;
  const read = async () => {
    const editor = editors.get(key);
    if (editor?.owner !== owner || !editor.ready() || !(await editor.flush())) return null;
    const current = editors.get(key);
    const draft = appAtomRegistry.get(composerDraftsAtom)[key];
    if (
      current?.owner !== owner ||
      !current.ready() ||
      !appAtomRegistry.get(composerDraftsLoadedAtom) ||
      appAtomRegistry.get(composerContextImportsAtom)[key] ||
      hasComposerDraftOperations(key) ||
      !draft ||
      draft.attachments.length ||
      draft.context ||
      draft.freshContext ||
      draft.consultAdvisor ||
      !isInlineCommandPrompt(draft.text)
    )
      return null;
    return draft;
  };
  const offered = await read();
  if (!offered) return null;
  return async () => {
    const confirmed = await read();
    if (confirmed?.text !== offered.text) return null;
    let release: ReturnType<typeof reserveComposerCommandPrompt> | undefined;
    return {
      take() {
        if (release === undefined) release = reserveComposerCommandPrompt(key, confirmed);
        return release ? confirmed.text : "";
      },
      settle(status: "sent" | "restore") {
        release?.(status);
        release = null;
        return "";
      },
    } satisfies InlineCommandDraft;
  };
}
