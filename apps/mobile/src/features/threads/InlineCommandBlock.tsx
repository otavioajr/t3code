import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import {
  createInlineCommandAtoms,
  inlineCommandStatus,
  type CommandRun,
  type CommandTarget,
} from "@t3tools/client-runtime/state/inline-command";
import { useGT, useMessages } from "gt-react-native";
import { type ComponentProps, type ComponentRef, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { CodeBlockHeaderButton } from "../../native/CodeBlockFrame";
import { HighlightedCodeBlock } from "../../native/HighlightedCodeBlock";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { prepareCommandDraft } from "./inlineCommandDraft";

const inline = createInlineCommandAtoms({
  environmentSession,
  serverEnvironment,
  terminalEnvironment,
  threadEnvironment,
  environmentProjects,
  environmentThreadShells,
  randomUUID: uuidv4,
});

type CommandBlockProps = Pick<
  ComponentProps<typeof HighlightedCodeBlock>,
  "code" | "fence" | "scheme" | "textStyle" | "codeStyle"
> & { readonly target: CommandTarget };

export function InlineCommandBlock({ target, ...block }: CommandBlockProps) {
  const gt = useGT();
  const command = block.code.trim();
  const enabled = useAtomValue(inline.available(target.thread.environmentId));
  const run = useAtomValue(inline.runAtom(target, command));
  const confirmRun = async () => {
    const reserve = await prepareCommandDraft(target.thread);
    Dialog.alert(
      gt`Run command`,
      gt`Run the command in this thread’s terminal and send the output to the agent?` +
        "\n\n" +
        command,
      [
        { text: gt`Cancel`, style: "cancel" },
        ...(reserve
          ? [
              {
                text: gt`Run with draft`,
                onPress: async () => {
                  const draft = await reserve();
                  if (draft) await inline.start(appAtomRegistry, target, command, draft);
                  else Dialog.alert(gt`Draft changed`, gt`Try again.`);
                },
              },
            ]
          : []),
        { text: gt`Run command`, onPress: () => inline.start(appAtomRegistry, target, command) },
      ],
    );
  };
  const busy = run?.status === "sending" || run?.status === "stopping";
  return (
    <HighlightedCodeBlock
      {...block}
      complete
      language={block.fence || "text"}
      commandButton={
        (enabled || run?.cancel) && !busy ? (
          <CodeBlockHeaderButton
            icon={run?.cancel ? "stop.fill" : "play.fill"}
            label={
              run?.cancel ? gt`Stop without sending output` : gt`Run and send output to the agent`
            }
            textStyle={block.textStyle}
            active
            onPress={run?.cancel ?? confirmRun}
          />
        ) : null
      }
      commandOutput={
        run ? <CommandOutput run={run} target={target} textStyle={block.textStyle} /> : null
      }
    />
  );
}

function CommandOutput({
  run,
  target,
  textStyle,
}: {
  run: CommandRun;
  target: CommandTarget;
  textStyle: NativeMarkdownTextStyle;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const terminalId = run.terminalId;
  const output = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = useRef(true);
  const secondary = { color: textStyle.mutedColor, fontSize: textStyle.fontSize * 0.85 };
  return (
    <View style={[styles.result, { borderTopColor: textStyle.dividerColor }]}>
      <View style={styles.row}>
        <Text accessibilityLiveRegion="polite" style={secondary}>
          {resolve(inlineCommandStatus(run))}
        </Text>
        {run.exitCode !== null ? (
          <Text style={secondary}>{gt`Exit code ${{ code: run.exitCode }}`}</Text>
        ) : null}
        {terminalId ? (
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() => {
              void navigation.navigate("ThreadTerminal", { ...target.thread, terminalId });
            }}
          >
            <Text style={{ color: textStyle.linkColor }}>{gt`Open terminal`}</Text>
          </Pressable>
        ) : null}
      </View>
      {run.message ? (
        <Text numberOfLines={3} style={secondary}>
          {run.message}
        </Text>
      ) : null}
      {run.truncated ? <Text style={secondary}>{gt`Earlier output not shown`}</Text> : null}
      {run.text ? (
        <ScrollView
          ref={output}
          scrollEventThrottle={100}
          nestedScrollEnabled
          style={styles.output}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            follow.current = contentSize.height - contentOffset.y - layoutMeasurement.height <= 8;
          }}
          onContentSizeChange={() => {
            if (follow.current) output.current?.scrollToEnd({ animated: false });
          }}
        >
          <Text
            selectable
            style={{
              fontFamily: textStyle.monoFontFamily,
              color: textStyle.codeColor,
              fontSize: textStyle.fontSize * 0.9,
            }}
          >
            {run.text}
          </Text>
        </ScrollView>
      ) : null}
      {run.sendPartial && run.stopAndSend ? (
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            disabled={run.partial === "sending"}
            onPress={run.sendPartial}
            style={styles.button}
          >
            <Text style={{ color: textStyle.linkColor }}>{gt`Send partial output`}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={run.partial === "sending"}
            onPress={run.stopAndSend}
            style={styles.button}
          >
            <Text style={{ color: textStyle.linkColor }}>{gt`Stop and send`}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  result: { borderTopWidth: StyleSheet.hairlineWidth, padding: 12, gap: 6 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 4 },
  output: { maxHeight: 200 },
  button: { minHeight: 40, justifyContent: "center" },
});
