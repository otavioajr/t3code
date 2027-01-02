import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { scopeProjectRef, scopedThreadKey } from "../environment/scoped.ts";
import { runAtomCommand } from "./runtime.ts";
import {
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  type TerminalBufferState,
} from "./terminal.ts";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import { type EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { projectScriptCwd, projectScriptRuntimeEnv } from "@t3tools/shared/projectScripts";
import {
  appendTerminalOutput,
  EMPTY_TERMINAL_OUTPUT,
  terminalOutputPlainText,
} from "@t3tools/shared/terminalOutput";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-i18n";
import { collectInlineContextIds } from "../composerEditor/inlineContextReferences.ts";
import { pastedSecretReferenceFiles } from "../secretRequest.ts";
import type { createEnvironmentProjectAtoms } from "./projectEntities.ts";
import type { createServerEnvironmentAtoms } from "./server.ts";
import type { createEnvironmentSessionAtoms } from "./session.ts";
import type { createTerminalEnvironmentAtoms } from "./terminal.ts";
import type { createThreadEnvironmentAtoms } from "./threadCommands.ts";
import type { createEnvironmentThreadShellAtoms } from "./threadShell.ts";
import {
  formatTerminalContextReference,
  terminalContextRecord,
  type TerminalContextDraft,
} from "./terminalContext.ts";

export interface CommandTarget {
  thread: ScopedThreadRef;
  messageId: string;
  offset: number | string;
}

export interface CommandRun {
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

interface LiveCommand {
  terminalId: string;
  command: string;
  snapshot: () => TerminalContextDraft | null;
}

export const activeCommands = Atom.family((_key: string) =>
  Atom.make<{ commands: readonly LiveCommand[]; selected: LiveCommand | null }>({
    commands: [],
    selected: null,
  }),
);

export interface InlineCommandDraft {
  take: (terminalId: string) => string;
  settle: (status: "sent" | "restore", terminalId: string) => string;
}

export function isInlineCommandPrompt(text: string) {
  return (
    !!text.trim() &&
    !text.trimStart().startsWith("/") &&
    !collectInlineContextIds(text).length &&
    !pastedSecretReferenceFiles(text).length
  );
}

export function inlineCommandStatus(run: CommandRun) {
  return {
    running:
      run.partial === "sending"
        ? msg("Sending…")
        : run.partial === "unsent"
          ? msg("Could not send output")
          : run.partial === "sent"
            ? msg("Partial output sent · Still running")
            : msg("Running…"),
    stopping: msg("Stopping…"),
    sending: msg("Sending…"),
    sent: msg("Output sent to the agent"),
    cancelled: msg("Cancelled"),
    failed: run.terminalId ? msg("Failed to stop background work.") : msg("Could not run command"),
    unsent: msg("Could not send output"),
  }[run.status];
}

function schedule(update: () => void, delay: number) {
  return Effect.runCallback(Effect.delay(Effect.sync(update), delay));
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

export function createInlineCommandAtoms({
  environmentSession,
  serverEnvironment,
  terminalEnvironment,
  threadEnvironment,
  environmentProjects,
  environmentThreadShells,
  randomUUID,
}: {
  environmentSession: Pick<ReturnType<typeof createEnvironmentSessionAtoms>, "sessionStateAtom">;
  serverEnvironment: Pick<ReturnType<typeof createServerEnvironmentAtoms>, "configValueAtom">;
  terminalEnvironment: Pick<
    ReturnType<typeof createTerminalEnvironmentAtoms>,
    "open" | "observe" | "close"
  >;
  threadEnvironment: Pick<ReturnType<typeof createThreadEnvironmentAtoms>, "startTurn">;
  environmentProjects: Pick<ReturnType<typeof createEnvironmentProjectAtoms>, "projectAtom">;
  environmentThreadShells: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "threadShellAtom"
  >;
  randomUUID: () => string;
}) {
  const available = Atom.family((environmentId: EnvironmentId | null) =>
    Atom.make((get) => {
      if (!environmentId) return false;
      const session = get(environmentSession.sessionStateAtom(environmentId));
      return (
        get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
          .terminalCommand === true &&
        session._tag === "Success" &&
        sessionGrantsScope(session.value, AuthTerminalReadScope) &&
        sessionGrantsScope(session.value, AuthTerminalOperateScope) &&
        sessionGrantsScope(session.value, AuthOrchestrationOperateScope)
      );
    }),
  );

  const runs = Atom.family((_key: string) =>
    Atom.make<CommandRun | null>(null).pipe(Atom.setIdleTTL(10 * 60_000)),
  );

  const runAtom = (target: CommandTarget | undefined, command: string) =>
    runs(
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
  async function start(
    registry: AtomRegistry.AtomRegistry,
    target: CommandTarget,
    command: string,
    draft?: InlineCommandDraft,
  ) {
    const atom = runAtom(target, command);
    const ref = target.thread;
    const readThreadShell = (thread: ScopedThreadRef) =>
      registry.get(environmentThreadShells.threadShellAtom(thread));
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
    const project =
      thread &&
      registry.get(
        environmentProjects.projectAtom(scopeProjectRef(environmentId, thread.projectId)),
      );
    if (!thread || !project) {
      registry.set(atom, { ...empty, status: "failed" });
      return;
    }
    const location = { project: { cwd: project.workspaceRoot }, worktreePath: thread.worktreePath };
    const terminalId = randomUUID();
    const input = { threadId, terminalId };
    // The click owns this subscription. Virtualizing the row must neither interrupt nor replay it.
    const commands = activeCommands(scopedThreadKey(ref));
    const unmountRun = registry.mount(atom);
    const unmountCommands = registry.mount(commands);
    try {
      type EndReason = "exited" | "stopped" | "cancelled" | "failed";
      let resolve!: (reason: EndReason) => void;
      const done = new Promise<EndReason>((complete) => {
        resolve = complete;
      });
      let ended = false;
      const finish = (reason: EndReason) => {
        if (ended) return;
        ended = true;
        resolve(reason);
      };
      const cancel = () => finish("cancelled");
      let message = draft?.take(terminalId) ?? "";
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
        draft?.settle("restore", terminalId);
        registry.set(atom, { ...empty, status: ended ? "cancelled" : "failed" });
        return;
      }
      const generation = opened.value.sessionGeneration;
      const observe = terminalEnvironment.observe({ environmentId, input });
      const outputOf = createOutputReader();
      let latest: ReturnType<typeof outputOf> = empty;
      let timer: ReturnType<typeof schedule> | undefined;
      let showHint = false;
      let partial: CommandRun["partial"];
      let pending: Promise<void> | undefined;

      const canSend = () =>
        readThreadShell(ref)?.projectId === thread.projectId &&
        registry.get(available(environmentId));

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
          createdAt: DateTime.formatIso(DateTime.nowUnsafe()),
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
              messageId: MessageId.make(randomUUID()),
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
        message = draft?.take(terminalId) ?? "";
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
          message = draft?.settle(sent ? "sent" : "restore", terminalId) ?? "";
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
          timer = schedule(() => {
            timer = undefined;
            if (readLive()) publish();
          }, 80);
        },
        { immediate: true },
      );
      const hint = schedule(() => {
        showHint = true;
        publish();
      }, 30_000);
      const entry = { terminalId, command, snapshot };
      if (!ended)
        registry.update(commands, (state) => ({
          ...state,
          commands: [...state.commands, entry],
        }));
      const reason = await done;
      unsubscribe();
      timer?.();
      hint();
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
        draft?.settle("restore", terminalId);
        registry.set(atom, { ...latest, status: "failed", terminalId });
        return;
      }
      if (reason === "failed" || reason === "cancelled") {
        draft?.settle("restore", terminalId);
        registry.set(atom, { ...latest, status: reason });
        return;
      }
      const status =
        reason === "stopped" ? "Stopped by user" : "Exit code " + (latest.exitCode ?? "unknown");
      const sent = await send(makeContext(status), message);
      draft?.settle(sent ? "sent" : "restore", terminalId);
      registry.set(atom, { ...latest, status: sent ? "sent" : "unsent" });
    } finally {
      unmountCommands();
      unmountRun();
    }
  }
  return { available, runAtom, start };
}
