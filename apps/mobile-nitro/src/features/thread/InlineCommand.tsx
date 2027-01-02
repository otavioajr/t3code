import { useAtomValue } from "@effect/atom-react";
import {
  type CommandTarget,
  createInlineCommandAtoms,
  inlineCommandStatus,
} from "@t3tools/client-runtime/state/inline-command";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { ScrollView, ScrollViewContent, Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { terminalEnvironment } from "../../state/terminal.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { RowButton } from "../../ui/Button.tsx";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { prepareCommandDraft } from "./Composer.tsx";

const inline = createInlineCommandAtoms({
  environmentSession,
  serverEnvironment,
  terminalEnvironment,
  threadEnvironment,
  environmentProjects,
  environmentThreadShells,
  randomUUID,
});

// Leave room for the native header's Wrap and Copy buttons at the largest code font size.
const PLAY_LAYOUT = {
  position: "absolute",
  top: 0,
  right: 72,
  width: 40,
  height: 36,
  alignItems: "center",
  justifyContent: "center",
} as const;

export function InlineCommand({
  target,
  command,
}: {
  readonly target: CommandTarget;
  readonly command: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { monoFont } = useAppearanceTypography();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const enabled = useAtomValue(inline.available(target.thread.environmentId));
  const run = useAtomValue(inline.runAtom(target, command));
  if (!enabled && !run) return null;

  const start = async () => {
    const reserve = prepareCommandDraft(target.thread);
    const title = m(msg("Run command"));
    const choice = await showAlert(
      title,
      m(msg("Run the command in this thread’s terminal and send the output to the agent?")) +
        "\n\n" +
        command,
      [
        { title: m(msg("Cancel")), style: "cancel" },
        ...(reserve ? [{ title: m(msg("Run with draft")) }] : []),
        { title },
      ],
    );
    if (choice === 1 && reserve) {
      const draft = reserve();
      if (draft) await inline.start(appAtomRegistry, target, command, draft);
      else await showAlert(m(msg("Draft changed")), m(msg("Try again.")));
    } else if (choice === (reserve ? 2 : 1)) {
      await inline.start(appAtomRegistry, target, command);
    }
  };
  const disabled =
    (!enabled && !run?.cancel) || run?.status === "sending" || run?.status === "stopping";
  const failed = run?.status === "failed" || run?.status === "unsent" || run?.partial === "unsent";
  const terminalId = run?.terminalId;
  return (
    <>
      <Pressable
        accessibilityTitle={
          run?.cancel
            ? m(msg("Stop without sending output"))
            : m(msg("Run and send output to the agent"))
        }
        layout={PLAY_LAYOUT}
        disabled={disabled}
        onPress={run?.cancel ?? start}
      >
        <Icon
          name={run?.cancel ? "stop.fill" : "play.fill"}
          size={13}
          color={run?.cancel ? theme.danger : disabled ? theme.muted : theme.primaryText}
        />
      </Pressable>
      {run ? (
        <View
          layout={{ gap: 6, padding: 10, marginTop: 4 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Text fontSize={13} color={failed ? theme.danger : theme.secondary}>
              {m(inlineCommandStatus(run))}
            </Text>
            {run.exitCode !== null ? (
              <Text fontSize={12} color={run.exitCode === 0 ? theme.muted : theme.danger}>
                {m(msg`Exit code ${{ code: run.exitCode }}`)}
              </Text>
            ) : null}
            {terminalId && enabled ? (
              <RowButton
                label={m(msg("Open terminal"))}
                onPress={() => navigation.push("ThreadTerminal", { ...target.thread, terminalId })}
              />
            ) : null}
          </View>
          {run.message ? (
            <View layout={{ gap: 2 }}>
              <Text fontSize={12} color={theme.muted}>
                {m(msg("Message with output"))}
              </Text>
              <Text fontSize={13} color={theme.foreground} numberOfLines={3}>
                {run.message}
              </Text>
            </View>
          ) : null}
          {run.truncated ? (
            <Text fontSize={12} color={theme.muted}>
              {m(msg("Earlier output not shown"))}
            </Text>
          ) : null}
          {run.text ? (
            <ScrollView isNestedScrollingEnabled layout={{ flex: undefined, maxHeight: 220 }}>
              <ScrollViewContent>
                <Text
                  font={monoFont}
                  fontSize={12}
                  lineHeight={17}
                  color={theme.foreground}
                  numberOfLines={0}
                >
                  {run.text}
                </Text>
              </ScrollViewContent>
            </ScrollView>
          ) : null}
          {run.sendPartial && run.stopAndSend ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap" }}>
              <RowButton
                label={m(msg("Send partial output"))}
                disabled={run.partial === "sending"}
                onPress={run.sendPartial}
                primary
              />
              <RowButton
                label={m(msg("Stop and send"))}
                disabled={run.partial === "sending"}
                onPress={run.stopAndSend}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </>
  );
}
