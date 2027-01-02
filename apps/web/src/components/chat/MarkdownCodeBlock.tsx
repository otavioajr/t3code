import { isInlineCommand } from "@t3tools/client-runtime/inline-command-fences";
import { inlineCommandStatus } from "@t3tools/client-runtime/state/inline-command";
import { INLINE_CODE_POSITION_PATTERN } from "@t3tools/shared/markdownLinks";
import { useGT, useMessages } from "gt-react";
import { SquareIcon, PlayIcon, WrapTextIcon, CheckIcon, CopyIcon } from "lucide-react";
import { toHtml } from "hast-util-to-html";
import React, { use, useEffect, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../hooks/useSettings";
import type { DiffThemeName } from "../../lib/diffRendering";
import {
  createIncrementalHighlightedDocument,
  highlightCodeToHast,
} from "../../lib/incrementalHighlighting";
import { LRUCache } from "../../lib/lruCache";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";
import { cn } from "../../lib/utils";
import {
  hasSpecificPierreIconForFileName,
  syntheticFileNameForLanguageId,
} from "../../pierre-icons";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { HighlightedCodeLines } from "./HighlightedCodeLines";
import {
  createHighlightCacheKey,
  estimateHighlightedSize,
  extractFenceLanguage,
  highlighterLanguageOf,
} from "./MarkdownCodeBlock.logic";
import { reportMarkdownActionFailure } from "./markdownActionFailure";
import { useRightPanelStore } from "../../rightPanelStore";
import { useInlineCommand, type CommandTarget } from "./useInlineCommand";
import { PierreEntryIcon } from "./PierreEntryIcon";

const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_MEMORY_BYTES = 50 * 1024 * 1024;

const highlightedCodeCache = new LRUCache<string>(
  MAX_HIGHLIGHT_CACHE_ENTRIES,
  MAX_HIGHLIGHT_CACHE_MEMORY_BYTES,
);

const THREAD_FIND_IGNORE_PROPS = {
  "data-thread-find-ignore": "",
} as React.HTMLAttributes<HTMLDivElement>;

export function MarkdownCodeBlockFrame({
  as: Wrapper = "div",
  language,
  fenceTitle,
  theme,
  wrapped = true,
  title,
  actions,
  headerProps,
  children,
}: {
  as?: React.ElementType;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  wrapped?: boolean;
  title?: React.ReactNode;
  actions?: React.ReactNode;
  headerProps?: React.HTMLAttributes<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return (
    <Wrapper
      dir="ltr"
      className="chat-markdown-codeblock my-[0.65rem] text-start overflow-clip [overflow-clip-margin:border-box] rounded-lg border border-border/70 bg-secondary leading-snug dark:border-transparent dark:bg-input/32"
      data-language={language}
      data-wrap={wrapped ? "true" : "false"}
    >
      <div
        {...headerProps}
        className={cn(
          "chat-markdown-codeblock-header flex items-center justify-between gap-2 pt-1.5 pr-1.5 pb-0 pl-3 select-none",
          headerProps?.className,
        )}
      >
        {title ?? (
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-2xs">
            <MarkdownCodeBlockTitleContent
              fenceTitle={fenceTitle}
              language={language}
              theme={theme}
            />
          </span>
        )}
        {actions}
      </div>
      {children}
    </Wrapper>
  );
}

function MarkdownCodeBlockTitleContent({
  fenceTitle,
  language,
  theme,
}: {
  fenceTitle: string | null;
  language: string;
  theme: "light" | "dark";
}) {
  const gt = useGT();
  if (fenceTitle) {
    const filePath = fenceTitle.replace(INLINE_CODE_POSITION_PATTERN, "");
    return (
      <>
        <PierreEntryIcon pathValue={filePath} kind="file" theme={theme} className="size-3.5" />
        <span dir="ltr" className="truncate">
          {fenceTitle}
        </span>
      </>
    );
  }

  const fileName = syntheticFileNameForLanguageId(language);
  if (!hasSpecificPierreIconForFileName(fileName)) {
    return <span className="truncate">{language}</span>;
  }
  return (
    <SharedTooltipTrigger
      label={language}
      render={
        <span
          className="inline-flex shrink-0 rounded-sm"
          aria-label={gt`Language: ${{ language }}`}
        />
      }
    >
      <PierreEntryIcon pathValue={fileName} kind="file" theme={theme} className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

export function MarkdownCodeBlock({
  code,
  language,
  fenceTitle,
  theme,
  onRunShellCommand,
  commandTarget,
  isStreaming,
  viewToggle,
  canWrap = true,
  diagram = false,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  commandTarget?: CommandTarget | undefined;
  onRunShellCommand?: ((command: string) => void) | undefined;
  isStreaming: boolean;
  viewToggle?: ReactNode;
  canWrap?: boolean;
  diagram?: boolean;
  children: ReactNode;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard({
    timeout: 1200,
    onError: (cause) =>
      reportMarkdownActionFailure(
        {
          operation: "copy-code-block",
          language,
          ...(fenceTitle ? { fenceTitle } : {}),
        },
        cause,
      ),
  });
  const defaultWrapped = useClientSettings((settings) => settings.wordWrap);
  const [wrapOverride, setWrapOverride] = useState<boolean | null>(null);
  const wrapped = wrapOverride ?? defaultWrapped;
  const wrapLabel = wrapped ? gt`Disable line wrap` : gt`Wrap lines`;
  const copyLabel = copied ? gt`Copied` : gt`Copy code`;
  const command = code.trim();
  const canRun = onRunShellCommand !== undefined && !isStreaming && isInlineCommand(language, code);

  const { run, start, withMessage } = useInlineCommand(canRun ? commandTarget : undefined, command);
  const runLabel = run?.cancel
    ? gt`Stop without sending output`
    : start
      ? withMessage
        ? gt`Run and send message with output`
        : gt`Run and send output to the agent`
      : gt`Run in terminal`;
  const handleCopy = () => copyToClipboard(code.endsWith("\n") ? code.slice(0, -1) : code);

  const copyButton = (
    <SharedTooltipTrigger
      label={copyLabel}
      render={
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          onClick={handleCopy}
          aria-label={copyLabel}
        />
      }
    >
      {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
    </SharedTooltipTrigger>
  );

  if (diagram) {
    return (
      <div className="my-[0.65rem] border border-transparent" data-language={language}>
        <div className="flex items-center justify-end gap-0.5 pt-1.5 pr-1.5 select-none">
          {viewToggle}
          {copyButton}
        </div>
        {children}
      </div>
    );
  }

  return (
    <MarkdownCodeBlockFrame
      language={language}
      fenceTitle={fenceTitle}
      theme={theme}
      wrapped={canWrap && wrapped}
      headerProps={{
        ...THREAD_FIND_IGNORE_PROPS,
        // In the timeline the header sticks below the top fade. ::before hides the code scrolling
        // through that gap, in the color a surface sets as --code-block-backdrop. ::after redraws
        // the block's top edge, which ::before covers.
        className: canWrap
          ? cn(
              "sticky top-0 z-10 border-inherit bg-code in-[.messages-timeline-scroll.topbar-scroll-fade]:top-(--workspace-titlebar-scroll-fade-height)",
              "before:absolute before:-inset-x-px before:-top-(--workspace-titlebar-scroll-fade-height) before:bottom-0 before:-z-1 before:hidden before:bg-(--code-block-backdrop,var(--background)) in-[.messages-timeline-scroll.topbar-scroll-fade]:before:block",
              "after:absolute after:-inset-x-px after:-top-px after:bottom-0 after:-z-1 after:hidden after:rounded-t-lg after:border after:border-b-0 after:border-inherit after:bg-code in-[.messages-timeline-scroll.topbar-scroll-fade]:after:block",
            )
          : undefined,
      }}
      actions={
        <span
          className="flex items-center gap-0.5"
          role="toolbar"
          aria-label={gt`Code block actions`}
        >
          {canWrap ? (
            <SharedTooltipTrigger
              label={wrapLabel}
              render={
                <Button
                  type="button"
                  variant={wrapped ? "secondary" : "ghost-muted"}
                  size="icon-xs"
                  aria-pressed={wrapped}
                  onClick={() => setWrapOverride(!wrapped)}
                  aria-label={wrapLabel}
                />
              }
            >
              <WrapTextIcon className="size-3" />
            </SharedTooltipTrigger>
          ) : null}
          {canRun ? (
            <SharedTooltipTrigger
              label={runLabel}
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-xs"
                  disabled={run?.status === "sending" || run?.status === "stopping"}
                  onClick={run?.cancel ?? start ?? (() => onRunShellCommand(command))}
                  aria-label={runLabel}
                />
              }
            >
              {run?.cancel ? <SquareIcon className="size-3" /> : <PlayIcon className="size-3" />}
            </SharedTooltipTrigger>
          ) : null}
          {viewToggle}
          {copyButton}
        </span>
      }
    >
      {children}
      {run && commandTarget ? (
        <InlineCommandOutput run={run} target={commandTarget} withMessage={withMessage} />
      ) : null}
    </MarkdownCodeBlockFrame>
  );
}

function InlineCommandOutput({
  run,
  target,
  withMessage,
}: {
  withMessage: boolean;
  run: NonNullable<ReturnType<typeof useInlineCommand>["run"]>;
  target: CommandTarget;
}) {
  const gt = useGT();
  const output = React.useRef<HTMLDivElement>(null);
  const follow = React.useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow new output until the reader scrolls up
  React.useLayoutEffect(() => {
    const element = output.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  });
  const label = useMessages()(inlineCommandStatus(run));
  const terminalId = run.terminalId;
  return (
    <div className="mt-1 border-t border-border/60 bg-background/40 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
        <span
          role="status"
          className={cn(
            (run.status === "failed" || run.status === "unsent" || run.partial === "unsent") &&
              "text-destructive",
          )}
        >
          {label}
        </span>
        {run.exitCode !== null ? (
          <span
            className={cn("font-mono", run.exitCode !== 0 && "text-destructive")}
          >{gt`Exit code ${{ code: run.exitCode }}`}</span>
        ) : null}
        {terminalId ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => useRightPanelStore.getState().openTerminal(target.thread, terminalId)}
          >{gt`Open terminal`}</Button>
        ) : null}
      </div>
      {run.message ? (
        <div className="mt-1.5 mb-2 flex flex-col gap-0.5 border-l-2 border-border pl-2">
          <span className="text-muted-foreground">{gt`Message with output`}</span>
          <span
            className="max-h-16 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
            dir="auto"
          >
            {run.message}
          </span>
        </div>
      ) : null}
      {run.truncated ? (
        <div className="mt-1 text-muted-foreground">{gt`Earlier output not shown`}</div>
      ) : null}
      {run.text ? (
        <div
          ref={output}
          aria-label={gt`Terminal output`}
          className="mt-1.5 max-h-64 overflow-auto font-mono whitespace-pre-wrap [overflow-wrap:anywhere]"
          onScroll={(event) => {
            const element = event.currentTarget;
            follow.current = element.scrollHeight - element.clientHeight - element.scrollTop <= 8;
          }}
        >
          {run.text}
        </div>
      ) : null}
      {run.sendPartial && run.stopAndSend ? (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={run.partial === "sending"}
            onClick={run.sendPartial}
          >
            {gt`Send partial output`}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={run.partial === "sending"}
            onClick={run.stopAndSend}
          >
            {gt`Stop and send`}
          </Button>
          {withMessage ? (
            <span className="text-muted-foreground">{gt`Includes your draft`}</span>
          ) : null}
        </div>
      ) : null}
      {run.showHint && !run.partial ? (
        <p className="mt-1 text-muted-foreground">{gt`You can send the output so far without stopping the command.`}</p>
      ) : null}
    </div>
  );
}

interface SuspenseShikiCodeBlockProps {
  className: string | undefined;
  code: string;
  themeName: DiffThemeName;
  isStreaming: boolean;
}

export function SuspenseShikiCodeBlock({
  className,
  code,
  themeName,
  isStreaming,
}: SuspenseShikiCodeBlockProps) {
  const [hasStreamed, setHasStreamed] = useState(isStreaming);
  if (isStreaming && !hasStreamed) setHasStreamed(true);
  const language = highlighterLanguageOf(extractFenceLanguage(className));
  const cacheKey = createHighlightCacheKey(code, language, themeName);
  // Once lines are mounted individually, keep that renderer when streaming
  // finishes so switching to cached HTML cannot clear an existing selection.
  const cachedHighlightedHtml =
    !isStreaming && !hasStreamed ? highlightedCodeCache.get(cacheKey) : null;

  if (cachedHighlightedHtml != null) {
    return (
      <div
        className="chat-markdown-shiki"
        dangerouslySetInnerHTML={{ __html: cachedHighlightedHtml }}
      />
    );
  }

  return (
    <UncachedShikiCodeBlock
      code={code}
      language={language}
      themeName={themeName}
      cacheKey={cacheKey}
      isStreaming={isStreaming}
      preserveLines={isStreaming || hasStreamed}
    />
  );
}

interface UncachedShikiCodeBlockProps {
  code: string;
  language: string;
  themeName: DiffThemeName;
  cacheKey: string;
  isStreaming: boolean;
  preserveLines: boolean;
}

function UncachedShikiCodeBlock({
  code,
  language,
  themeName,
  cacheKey,
  isStreaming,
  preserveLines,
}: UncachedShikiCodeBlockProps) {
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const incrementalHighlight = preserveLines
    ? createIncrementalHighlightedDocument(highlighter, language, themeName)
    : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes the incremental Shiki highlighter when it is replaced or the block unmounts
  useEffect(() => () => incrementalHighlight?.dispose(), [incrementalHighlight]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the tokenizer the last render used once the fence is closed; no dependencies, since a later code change creates another
  useEffect(() => {
    if (!isStreaming) incrementalHighlight?.dispose();
  });
  const highlighted = (() => {
    const result = (() => {
      try {
        if (incrementalHighlight) return incrementalHighlight(code);
        return preserveLines
          ? highlightCodeToHast(highlighter, code, language, themeName)
          : highlighter.codeToHtml(code, { lang: language, theme: themeName });
      } catch (error) {
        console.warn(
          `Code highlighting failed for language "${language}", falling back to plain text.`,
          error instanceof Error ? error.message : error,
        );
        return preserveLines
          ? highlightCodeToHast(highlighter, code, "text", themeName)
          : highlighter.codeToHtml(code, { lang: "text", theme: themeName });
      }
    })();
    // A finished block is cached for the next mount; a streaming one is still changing.
    if (!isStreaming) {
      const highlightedHtml = typeof result === "string" ? result : toHtml(result);
      highlightedCodeCache.set(
        cacheKey,
        highlightedHtml,
        estimateHighlightedSize(highlightedHtml, cacheKey),
      );
    }
    return result;
  })();

  return typeof highlighted === "string" ? (
    <div className="chat-markdown-shiki" dangerouslySetInnerHTML={{ __html: highlighted }} />
  ) : (
    <div className="chat-markdown-shiki">
      <HighlightedCodeLines root={highlighted} />
    </div>
  );
}
