import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { updateCommandPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { collectInlineContextIds } from "@t3tools/client-runtime/composer-editor/inline-context-references";
export { activeCommands } from "@t3tools/client-runtime/state/inline-command";
import { hasPendingKeys } from "./pendingKeys";
import { pendingDraftWork } from "./pendingDraftWork";
import { countPreparingComposerImages } from "./preparingComposerImages";

export const commandDraftReady = Atom.family((_key: string) => Atom.make(false));

export function takeCommandDraft(
  registry: AtomRegistry.AtomRegistry,
  ref: ScopedThreadRef,
  terminalId: string,
) {
  const key = scopedThreadKey(ref);
  const store = useComposerDraftStore.getState();
  const prompt = store.getComposerDraft(ref)?.prompt;
  if (
    !registry.get(commandDraftReady(key)) ||
    !prompt ||
    collectInlineContextIds(prompt).length ||
    hasPendingKeys(key) ||
    pendingDraftWork.has(key) ||
    countPreparingComposerImages(key)
  )
    return store.commandPromptsByThreadKey[key]?.[terminalId] ?? "";
  return updateCommandPrompt(ref, terminalId, "reserve");
}
