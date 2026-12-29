import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { CheckIcon, TerminalIcon } from "lucide-react";
import { use, useLayoutEffect } from "react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { activeCommands, commandDraftReady } from "./inlineCommandDraft";

export function InlineCommandComposer({
  thread,
  ready,
}: {
  thread: ScopedThreadRef;
  ready: boolean;
}) {
  const gt = useGT();
  const key = scopedThreadKey(thread);
  const registry = use(RegistryContext);
  const active = activeCommands(key);
  const { commands, selected } = useAtomValue(active);
  const canTakeDraft = commandDraftReady(key);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Play can only take text from the visible thread editor, never a hidden draft behind a question or queued edit.
  useLayoutEffect(() => {
    const unmount = registry.mount(canTakeDraft);
    registry.set(canTakeDraft, ready);
    return () => {
      registry.set(canTakeDraft, false);
      unmount();
    };
  }, [canTakeDraft, ready, registry]);

  if (!commands.length) return null;
  return (
    <div className="@container mb-2 flex max-h-24 flex-wrap gap-1 overflow-y-auto">
      {commands.map((entry) => {
        const checked = selected === entry;
        return (
          <SharedTooltipTrigger
            key={entry.terminalId}
            label={entry.command}
            render={
              <Button
                type="button"
                variant={checked ? "outline" : "ghost-muted"}
                size="xs"
                aria-pressed={checked}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() =>
                  registry.update(active, (state) => ({
                    ...state,
                    selected: state.selected === entry ? null : entry,
                  }))
                }
              />
            }
          >
            {checked ? <CheckIcon /> : <TerminalIcon />}
            <span className="flex max-w-[calc(100cqw-2.5rem)] items-center gap-1.5">
              <span className="truncate">{gt`Include terminal output`}</span>
              <span className="max-w-[min(40cqw,12rem)] truncate font-mono">{entry.command}</span>
            </span>
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}
