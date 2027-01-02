import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createInlineCommandAtoms,
  type CommandTarget,
} from "@t3tools/client-runtime/state/inline-command";
import { use } from "react";
import { updateCommandPrompt } from "../../composerDraftStore";
import { randomUUID } from "../../lib/utils";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { threadEnvironment, environmentThreadShells } from "../../state/threads";
import { commandDraftReady, takeCommandDraft } from "./inlineCommandDraft";

export type { CommandTarget } from "@t3tools/client-runtime/state/inline-command";

const inline = createInlineCommandAtoms({
  environmentSession,
  serverEnvironment,
  terminalEnvironment,
  threadEnvironment,
  environmentProjects,
  environmentThreadShells,
  randomUUID,
});

export function useInlineCommand(target: CommandTarget | undefined, command: string) {
  const registry = use(RegistryContext);
  const enabled = useAtomValue(inline.available(target?.thread.environmentId ?? null));
  const run = useAtomValue(inline.runAtom(target, command));
  const start =
    target && enabled
      ? () => {
          return inline.start(registry, target, command, {
            take: (terminalId) => takeCommandDraft(registry, target.thread, terminalId),
            settle: (status, terminalId) => updateCommandPrompt(target.thread, terminalId, status),
          });
        }
      : undefined;
  const withMessage = useAtomValue(commandDraftReady(target ? scopedThreadKey(target.thread) : ""));
  return { run, start, withMessage };
}
