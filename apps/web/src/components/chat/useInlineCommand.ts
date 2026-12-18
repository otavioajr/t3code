import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  type TerminalBufferState,
} from "@t3tools/client-runtime/state/terminal";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  terminalOutputPlainText,
} from "@t3tools/shared/terminalOutput";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { use } from "react";
import { terminalContextRecord } from "../../lib/composerContextRecords";
import { formatTerminalContextReference } from "../../lib/terminalContext";
import { newMessageId, randomUUID } from "../../lib/utils";
import { readProject, readThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { threadEnvironment } from "../../state/threads";

export interface CommandTarget {
  thread: ScopedThreadRef;
  messageId: string;
  offset: number;
}

interface CommandRun {
  status: "running" | "sending" | "sent" | "cancelled" | "failed" | "unsent";
  text: string;
  truncated: boolean;
  exitCode: number | null;
  cancel?: () => void;
  terminalId?: string;
}

const available = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    if (!environmentId) return false;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    return (
      get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
        .terminalCommand === true &&
      sessionHasScope(session, AuthTerminalReadScope) &&
      sessionHasScope(session, AuthTerminalOperateScope) &&
      sessionHasScope(session, AuthOrchestrationOperateScope)
    );
  }),
);

const runs = Atom.family((_key: string) =>
  Atom.make<CommandRun | null>(null).pipe(Atom.setIdleTTL(10 * 60_000)),
);

export function useInlineCommand(target: CommandTarget | undefined, command: string) {
  const registry = use(RegistryContext);
  const enabled = useAtomValue(available(target?.thread.environmentId ?? null));
  const atom = runs(
    target
      ? JSON.stringify([
          target.thread.environmentId,
          target.thread.threadId,
          target.messageId,
          target.offset,
          command,
        ])
      : "",
  );
  const run = useAtomValue(atom);
  const start =
    target && enabled ? () => execute(registry, atom, target.thread, command) : undefined;
  return { run, start };
}

function createOutputReader() {
  let cursor = INITIAL_TERMINAL_OUTPUT_CURSOR;
  let screen = EMPTY_TERMINAL_OUTPUT;
  return (buffer: TerminalBufferState) => {
    const update = readTerminalOutputUpdate(buffer.output, cursor);
    cursor = update.cursor;
    if (update.type !== "none") {
      const base = update.type === "reset" ? EMPTY_TERMINAL_OUTPUT : screen;
      screen = appendTerminalOutput(base, update.data, 16_384);
    }
    return {
      text: terminalOutputPlainText(screen.text).trimEnd(),
      truncated: screen.truncated || (buffer.output.chunks[0]?.startOffset ?? 0) > 0,
      exitCode: buffer.exitCode,
    };
  };
}

async function execute(
  registry: AtomRegistry.AtomRegistry,
  atom: ReturnType<typeof runs>,
  ref: ScopedThreadRef,
  command: string,
) {
  const { threadId, environmentId } = ref;
  const previous = registry.get(atom);
  if (
    previous?.status === "running" ||
    previous?.status === "sending" ||
    !registry.get(available(environmentId))
  )
    return;
  const empty = { text: "", truncated: false, exitCode: null };
  const thread = readThreadShell(ref);
  const project = thread && readProject(scopeProjectRef(environmentId, thread.projectId));
  if (!thread || !project) {
    registry.set(atom, { ...empty, status: "failed" });
    return;
  }
  const location = { project: { cwd: project.workspaceRoot }, worktreePath: thread.worktreePath };
  const terminalId = randomUUID();
  const input = { threadId, terminalId };
  // The click owns this subscription. Virtualizing the row must neither interrupt nor replay it.
  using _mounted = { [Symbol.dispose]: registry.mount(atom) };
  const controller = new AbortController();
  const cancel = () => controller.abort();
  registry.set(atom, { ...empty, status: "running", cancel });
  const opened = await runAtomCommand(registry, terminalEnvironment.open, {
    environmentId,
    input: {
      ...input,
      command,
      cwd: projectScriptCwd(location),
      worktreePath: thread.worktreePath,
      env: projectScriptRuntimeEnv(location),
      cols: 120,
      rows: 30,
    },
  });
  if (opened._tag === "Failure") {
    registry.set(atom, { ...empty, status: "failed" });
    return;
  }
  const generation = opened.value.sessionGeneration;
  const observe = terminalEnvironment.observe({ environmentId, input });
  const outputOf = createOutputReader();
  let latest: ReturnType<typeof outputOf> = empty;
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const completed = await new Promise<boolean>((resolve) => {
    if (controller.signal.aborted) return resolve(false);
    controller.signal.addEventListener("abort", () => resolve(false), { once: true });
    unsubscribe = registry.subscribe(
      observe,
      (result) => {
        if (result._tag === "Failure") return resolve(false);
        if (result._tag !== "Success" || !result.value.version) return;
        const buffer = result.value;
        if (
          !generation ||
          buffer.sessionGeneration !== generation ||
          buffer.status === "error" ||
          buffer.status === "closed"
        )
          return resolve(false);
        if (buffer.status === "exited") {
          latest = outputOf(buffer);
          resolve(true);
          return;
        }
        if (timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          const current = registry.get(observe);
          if (current._tag !== "Success" || current.value.sessionGeneration !== generation) return;
          latest = outputOf(current.value);
          registry.set(atom, { ...latest, status: "running", terminalId, cancel });
        }, 80);
      },
      { immediate: true },
    );
  });
  unsubscribe?.();
  clearTimeout(timer);
  void runAtomCommand(registry, terminalEnvironment.close, {
    environmentId,
    input: { ...input, deleteHistory: true },
  });
  if (!completed || controller.signal.aborted) {
    registry.set(atom, { ...latest, status: controller.signal.aborted ? "cancelled" : "failed" });
    return;
  }
  registry.set(atom, { ...latest, status: "sending" });
  const current = readThreadShell(ref);
  if (
    !current ||
    current.projectId !== thread.projectId ||
    !registry.get(available(environmentId))
  ) {
    registry.set(atom, { ...latest, status: "unsent" });
    return;
  }
  const result = [
    "$ " + (command.length > 8192 ? command.slice(0, 8192) + "…" : command),
    latest.truncated ? "[Earlier output omitted]" : "",
    latest.text,
    "Exit code " + (latest.exitCode ?? "unknown"),
  ]
    .filter(Boolean)
    .join("\n");
  const context = {
    id: terminalId,
    terminalId,
    threadId,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Label in the context record sent to the agent.
    terminalLabel: "Terminal",
    createdAt: new Date().toISOString(),
    lineStart: 1,
    lineEnd: result.split("\n").length,
    text: result,
  };
  const text = formatTerminalContextReference(context);
  const sent = await runAtomCommand(registry, threadEnvironment.startTurn, {
    environmentId,
    input: {
      threadId,
      message: {
        messageId: newMessageId(),
        role: "user",
        text,
        attachments: [],
        context: { version: 1, records: [terminalContextRecord(context)] },
      },
      runtimeMode: current.runtimeMode,
      interactionMode: current.interactionMode,
      dispatchMode: "queue",
    },
  });
  registry.set(atom, { ...latest, status: sent._tag === "Success" ? "sent" : "unsent" });
}
