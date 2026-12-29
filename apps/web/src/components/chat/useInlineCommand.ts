import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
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
} from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  terminalOutputPlainText,
} from "@t3tools/shared/terminalOutput";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { use } from "react";
import { updateCommandPrompt } from "../../composerDraftStore";
import { terminalContextRecord } from "../../lib/composerContextRecords";
import {
  formatTerminalContextReference,
  type TerminalContextDraft,
} from "../../lib/terminalContext";
import { newMessageId, randomUUID } from "../../lib/utils";
import { readProject, readThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { environmentSession, sessionHasScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { threadEnvironment } from "../../state/threads";
import { activeCommands, commandDraftReady, takeCommandDraft } from "./inlineCommandDraft";

export interface CommandTarget {
  thread: ScopedThreadRef;
  messageId: string;
  offset: number;
}

interface CommandRun {
  status: "running" | "stopping" | "sending" | "sent" | "cancelled" | "failed" | "unsent";
  text: string;
  truncated: boolean;
  exitCode: number | null;
  cancel?: () => void;
  terminalId?: string;
  message?: string;
  partial?: "sending" | "sent" | "unsent" | undefined;
  showHint?: boolean;
  sendPartial?: () => void;
  stopAndSend?: () => void;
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
  const withMessage = useAtomValue(commandDraftReady(target ? scopedThreadKey(target.thread) : ""));
  return { run, start, withMessage };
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
    previous?.status === "stopping" ||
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
  const done = Promise.withResolvers<"exited" | "stopped" | "cancelled" | "failed">();
  let ended = false;
  const finish = (reason: Parameters<typeof done.resolve>[0]) => {
    if (ended) return;
    ended = true;
    done.resolve(reason);
  };
  const cancel = () => finish("cancelled");
  let message = takeCommandDraft(registry, ref, terminalId);
  registry.set(atom, { ...empty, status: "running", cancel, message });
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
    updateCommandPrompt(ref, terminalId, "restore");
    registry.set(atom, { ...empty, status: ended ? "cancelled" : "failed" });
    return;
  }
  const generation = opened.value.sessionGeneration;
  const observe = terminalEnvironment.observe({ environmentId, input });
  const outputOf = createOutputReader();
  let latest: ReturnType<typeof outputOf> = empty;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let showHint = false;
  let partial: CommandRun["partial"];
  let pending: Promise<void> | undefined;
  const commands = activeCommands(scopedThreadKey(ref));
  using _commands = { [Symbol.dispose]: registry.mount(commands) };

  const canSend = () =>
    readThreadShell(ref)?.projectId === thread.projectId && registry.get(available(environmentId));

  const makeContext = (status: string): TerminalContextDraft => {
    const text = [
      "$ " + (command.length > 8192 ? command.slice(0, 8192) + "…" : command),
      latest.truncated ? "[Earlier output omitted]" : "",
      latest.text,
      status,
    ]
      .filter(Boolean)
      .join("\n");
    return {
      id: randomUUID(),
      terminalId,
      threadId,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- Label in the context record sent to the agent.
      terminalLabel: "Terminal",
      createdAt: new Date().toISOString(),
      lineStart: 1,
      lineEnd: text.split("\n").length,
      text,
    };
  };
  const send = async (context: TerminalContextDraft, prompt: string) => {
    const current = readThreadShell(ref);
    if (!current || !canSend()) return false;
    const sent = await runAtomCommand(registry, threadEnvironment.startTurn, {
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: [prompt, formatTerminalContextReference(context)].filter(Boolean).join("\n\n"),
          attachments: [],
          context: { version: 1, records: [terminalContextRecord(context)] },
        },
        runtimeMode: current.runtimeMode,
        interactionMode: current.interactionMode,
        dispatchMode: "queue",
      },
    });
    return sent._tag === "Success";
  };

  // Read past the display throttle so the agent gets exactly this session at click time.
  const readLive = () => {
    const current = registry.get(observe);
    if (
      ended ||
      !generation ||
      current._tag !== "Success" ||
      current.value.sessionGeneration !== generation ||
      current.value.status !== "running"
    )
      return false;
    latest = outputOf(current.value);
    return true;
  };
  const snapshot = () => (canSend() && readLive() ? makeContext("Still running") : null);
  const includeDraft = () => {
    message = takeCommandDraft(registry, ref, terminalId);
  };
  const sendPartial = () => {
    if (partial === "sending") return;
    const context = snapshot();
    if (!context) return;
    includeDraft();
    if (registry.get(commands).selected === entry) {
      registry.update(commands, (state) => ({ ...state, selected: null }));
    }
    partial = "sending";
    publish();
    pending = send(context, message).then((sent) => {
      message = updateCommandPrompt(ref, terminalId, sent ? "sent" : "restore");
      partial = sent ? "sent" : "unsent";
      publish();
    });
  };
  const stopAndSend = () => {
    if (partial === "sending" || !canSend() || !readLive()) return;
    includeDraft();
    finish("stopped");
  };
  const publish = () => {
    if (!ended)
      registry.set(atom, {
        ...latest,
        status: "running",
        terminalId,
        cancel,
        message,
        sendPartial,
        stopAndSend,
        partial,
        showHint,
      });
  };
  const unsubscribe = registry.subscribe(
    observe,
    (result) => {
      if (ended) return;
      if (result._tag === "Failure") return finish("failed");
      if (result._tag !== "Success" || !result.value.version) return;
      const buffer = result.value;
      if (
        !generation ||
        buffer.sessionGeneration !== generation ||
        buffer.status === "error" ||
        buffer.status === "closed"
      )
        return finish("failed");
      if (buffer.status === "exited") {
        latest = outputOf(buffer);
        finish("exited");
        return;
      }
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (readLive()) publish();
      }, 80);
    },
    { immediate: true },
  );
  const hint = setTimeout(() => {
    showHint = true;
    publish();
  }, 30_000);
  const entry = { terminalId, command, snapshot };
  if (!ended)
    registry.update(commands, (state) => ({
      ...state,
      commands: [...state.commands, entry],
    }));
  const reason = await done.promise;
  unsubscribe();
  clearTimeout(timer);
  clearTimeout(hint);
  registry.update(commands, (state) => ({
    commands: state.commands.filter((item) => item !== entry),
    selected: state.selected === entry ? null : state.selected,
  }));
  const closing = runAtomCommand(registry, terminalEnvironment.close, {
    environmentId,
    input: { ...input, deleteHistory: true },
  });
  // An exit may race the queue acknowledgement. Only the partial owns its claimed text.
  registry.set(atom, {
    ...latest,
    status: reason === "failed" || reason === "cancelled" ? "stopping" : "sending",
  });
  await pending;
  if (reason !== "exited" && (await closing)._tag === "Failure") {
    updateCommandPrompt(ref, terminalId, "restore");
    registry.set(atom, { ...latest, status: "failed", terminalId });
    return;
  }
  if (reason === "failed" || reason === "cancelled") {
    updateCommandPrompt(ref, terminalId, "restore");
    registry.set(atom, { ...latest, status: reason });
    return;
  }
  const status =
    reason === "stopped" ? "Stopped by user" : "Exit code " + (latest.exitCode ?? "unknown");
  const sent = await send(makeContext(status), message);
  updateCommandPrompt(ref, terminalId, sent ? "sent" : "restore");
  registry.set(atom, { ...latest, status: sent ? "sent" : "unsent" });
}
