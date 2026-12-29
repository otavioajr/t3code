import { T, useGT, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  EllipsisIcon,
  InfoIcon,
  LockIcon,
  PackageIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  StoreIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type ProviderPlugin,
  type ProviderPluginsSnapshot,
} from "@t3tools/contracts/providerPlugins";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";

import { ensureLocalApi } from "../../localApi";
import { useStableCallback } from "../../hooks/useStableCallback";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { RefreshIcon } from "../ui/refresh-icon";
import { Skeleton } from "../ui/skeleton";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import {
  ADD_MARKETPLACE_TARGET,
  describePluginsFailure,
  describePluginsReadiness,
  filterPluginGroups,
  groupPluginsByMarketplace,
  marketplaceTarget,
  pluginActionTarget,
  pluginCountLabel,
  pluginTarget,
  pluginsProviderLabel,
  vanishedPluginTargets,
  type PluginAction,
  type PluginMarketplaceGroup,
  type PluginStatusFilter,
  type PluginsFailureView,
} from "./pluginsSettings.logic";

/** Providers whose plugin systems the page manages. */
const PLUGIN_DRIVERS = new Set<string>([
  ProviderDriverKind.make("claudeAgent"),
  ProviderDriverKind.make("codex"),
  ProviderDriverKind.make("grok"),
]);

interface PluginActionError {
  readonly action: PluginAction;
  readonly view: PluginsFailureView;
}

type PluginActionErrors = ReadonlyMap<string, PluginActionError>;

interface AddToAllFailure {
  readonly instance: ServerProvider;
  readonly view: PluginsFailureView;
}

/**
 * Plugins are installed into a Claude, Codex, or Grok instance on one environment. The
 * page shows one instance at a time, picked from tabs, so each opens only its own list.
 * Only marketplaces the user added are browsable; there is no catalog.
 */
export function PluginsSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const serverProviders = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const pluginInstances = (serverProviders ?? EMPTY_SERVER_PROVIDERS).filter((provider) =>
    PLUGIN_DRIVERS.has(provider.driver),
  );
  const [selection, setSelection] = useState<ProviderInstanceId | null>(null);
  const instance =
    pluginInstances.find((provider) => provider.instanceId === selection) ??
    pluginInstances.find((provider) => provider.enabled) ??
    pluginInstances[0] ??
    null;

  if (serverProviders === null) {
    return (
      <SettingsPageContainer>
        <div className="flex items-center gap-2 px-3 text-sm text-muted-foreground sm:px-4">
          <Spinner size="sm" /> <T>Loading providers</T>
        </div>
      </SettingsPageContainer>
    );
  }

  if (instance === null) {
    return (
      <SettingsPageContainer>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PlugIcon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No Claude or Codex instance</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Plugins are managed by Claude Code and Codex. Add one of them in Providers to
                install plugins on this environment.
              </T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      {pluginInstances.length > 1 ? (
        <ProviderTabs
          selected={instance.instanceId}
          instances={pluginInstances}
          onSelect={setSelection}
        />
      ) : null}
      {/* Keyed by instance: switching tabs remounts and reads that provider's list. */}
      <PluginsInstancePanel
        key={instance.instanceId}
        environmentId={environmentId}
        instance={instance}
        allInstances={pluginInstances}
      />
    </SettingsPageContainer>
  );
}

function ProviderTabs({
  selected,
  instances,
  onSelect,
}: {
  readonly selected: ProviderInstanceId;
  readonly instances: ReadonlyArray<ServerProvider>;
  readonly onSelect: (instanceId: ProviderInstanceId) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt({ context: "AI provider selector" })`Provider`}
      variant="segmented"
      className="flex-wrap"
      value={[selected]}
      onValueChange={(next) => {
        const picked = instances.find((candidate) => candidate.instanceId === next[0]);
        if (picked) onSelect(picked.instanceId);
      }}
    >
      {instances.map((candidate) => (
        <Toggle key={candidate.instanceId} value={candidate.instanceId}>
          <span className={candidate.enabled ? undefined : "opacity-60"}>
            {instanceLabel(candidate)}
          </span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

function PluginsInstancePanel({
  environmentId,
  instance,
  allInstances,
}: {
  readonly environmentId: EnvironmentId;
  readonly instance: ServerProvider;
  /** Every plugin-capable instance, for adding one marketplace to all of them. */
  readonly allInstances: ReadonlyArray<ServerProvider>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const instanceId = instance.instanceId;
  const navigate = useNavigate();
  const canManage = useAtomValue(
    serverEnvironment.addProviderPluginMarketplace.permissionAtom(environmentId),
  );
  const readiness = describePluginsReadiness(instance, messages);
  const canChange = canManage && readiness?.blocksChanges !== true;
  const listPlugins = useAtomCommand(serverEnvironment.listProviderPlugins, {
    reportFailure: false,
  });
  const addMarketplace = useAtomCommand(serverEnvironment.addProviderPluginMarketplace, {
    reportFailure: false,
  });
  const removeMarketplace = useAtomCommand(serverEnvironment.removeProviderPluginMarketplace, {
    reportFailure: false,
  });
  const updateMarketplace = useAtomCommand(serverEnvironment.updateProviderPluginMarketplace, {
    reportFailure: false,
  });
  const installPlugin = useAtomCommand(serverEnvironment.installProviderPlugin, {
    reportFailure: false,
  });
  const uninstallPlugin = useAtomCommand(serverEnvironment.uninstallProviderPlugin, {
    reportFailure: false,
  });
  const setPluginEnabled = useAtomCommand(serverEnvironment.setProviderPluginEnabled, {
    reportFailure: false,
  });
  const [snapshot, setSnapshot] = useState<ProviderPluginsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailure, setLoadFailure] = useState<PluginsFailureView | null>(null);
  const [errors, setErrors] = useState<PluginActionErrors>(() => new Map());
  const [pendingTargets, setPendingTargets] = useState<ReadonlySet<string>>(() => new Set());
  const [addToAllFailures, setAddToAllFailures] = useState<ReadonlyArray<AddToAllFailure>>([]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<PluginStatusFilter>("all");
  // Refs guard re-entry: state can lag a second click that lands before the re-render.
  const loadingRef = useRef(false);
  const pendingRef = useRef<Set<string>>(new Set());
  const snapshotRef = useRef<ProviderPluginsSnapshot | null>(null);
  // A mutation answers with a snapshot taken after it ran. A list that was in flight
  // when one landed may predate it, so that list result is dropped.
  const mutationsLandedRef = useRef(0);

  // A row that left the list takes its failure with it, so re-adding it starts clean.
  const applySnapshot = (next: ProviderPluginsSnapshot) => {
    const vanished = vanishedPluginTargets(snapshotRef.current, next);
    snapshotRef.current = next;
    setSnapshot(next);
    if (vanished.size > 0) setErrors((current) => withoutTargets(current, vanished));
  };

  // Opening the panel takes the server's last list; a refresh waits for the provider CLI.
  const requestPlugins = useStableCallback(async (fresh: boolean) => {
    const mutationsBefore = mutationsLandedRef.current;
    const result = await listPlugins({ environmentId, input: { instanceId, fresh } });
    if (result._tag === "Success") {
      if (mutationsLandedRef.current === mutationsBefore) applySnapshot(result.value);
      setLoadFailure(null);
    } else if (!isAtomCommandInterrupted(result)) {
      setLoadFailure(describePluginsFailure("load", squashAtomCommandFailure(result)));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the provider CLI's plugin list over RPC while the panel is mounted
  useEffect(() => {
    void requestPlugins(false);
  }, [requestPlugins]);

  const refreshPlugins = useStableCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    await requestPlugins(true);
    loadingRef.current = false;
    setLoading(false);
  });

  const dispatch = (
    action: PluginAction,
  ): Promise<AtomCommandResult<ProviderPluginsSnapshot, unknown>> => {
    switch (action.kind) {
      case "add-marketplace":
        return addMarketplace({ environmentId, input: { instanceId, source: action.source } });
      case "update-marketplace":
        return updateMarketplace({
          environmentId,
          input: { instanceId, marketplace: action.marketplace },
        });
      case "remove-marketplace":
        return removeMarketplace({
          environmentId,
          input: { instanceId, marketplace: action.marketplace },
        });
      case "install-plugin":
        return installPlugin({ environmentId, input: { instanceId, pluginId: action.pluginId } });
      case "uninstall-plugin":
        return uninstallPlugin({
          environmentId,
          input: { instanceId, pluginId: action.pluginId },
        });
      case "set-plugin-enabled":
        return setPluginEnabled({
          environmentId,
          input: { instanceId, pluginId: action.pluginId, enabled: action.enabled },
        });
    }
  };

  const markPending = (target: string, pending: boolean) => {
    if (pending) pendingRef.current.add(target);
    else pendingRef.current.delete(target);
    setPendingTargets(new Set(pendingRef.current));
  };

  /** Resolves true when the change landed, so the add form knows to clear its draft. */
  const runAction = async (action: PluginAction): Promise<boolean> => {
    const target = pluginActionTarget(action);
    if (pendingRef.current.has(target)) return false;
    markPending(target, true);
    const result = await dispatch(action);
    markPending(target, false);
    if (result._tag === "Success") {
      mutationsLandedRef.current += 1;
      applySnapshot(result.value);
      // A change answers with a fresh snapshot, so an earlier failed load no longer applies.
      setLoadFailure(null);
      setErrors((current) => withoutTargets(current, new Set([target])));
      return true;
    }
    if (isAtomCommandInterrupted(result)) return false;
    const view = describePluginsFailure(action.kind, squashAtomCommandFailure(result));
    setErrors((current) => new Map(current).set(target, { action, view }));
    // The change may have landed even though its answer failed, or the row may be stale.
    // Re-reading the list shows what is really installed while the failure stays visible.
    void refreshPlugins();
    return false;
  };

  /**
   * Each provider clones the repository on its own, so one can fail while the others
   * succeed; failures are listed per provider and a retry repeats the add only there.
   */
  const addToProviders = async (
    targets: ReadonlyArray<ServerProvider>,
    source: string,
  ): Promise<boolean> => {
    if (pendingRef.current.has(ADD_MARKETPLACE_TARGET)) return false;
    markPending(ADD_MARKETPLACE_TARGET, true);
    const results = await Promise.all(
      targets.map(async (target) => ({
        instance: target,
        result: await addMarketplace({
          environmentId,
          input: { instanceId: target.instanceId, source },
        }),
      })),
    );
    markPending(ADD_MARKETPLACE_TARGET, false);
    const failed = results.flatMap(({ instance: target, result }) =>
      result._tag === "Failure" && !isAtomCommandInterrupted(result)
        ? [
            {
              instance: target,
              view: describePluginsFailure("add-marketplace", squashAtomCommandFailure(result)),
            },
          ]
        : [],
    );
    setAddToAllFailures(failed);
    const own = results.find(({ instance: target }) => target.instanceId === instanceId);
    if (own?.result._tag === "Success") {
      mutationsLandedRef.current += 1;
      applySnapshot(own.result.value);
    }
    return failed.length === 0;
  };

  const readyInstances = allInstances.filter(
    (candidate) => describePluginsReadiness(candidate, messages)?.blocksChanges !== true,
  );
  const [lastAllSource, setLastAllSource] = useState<string | null>(null);
  const submitMarketplace = (source: string, toAll: boolean) => {
    if (!toAll) return runAction({ kind: "add-marketplace", source });
    setLastAllSource(source);
    return addToProviders(readyInstances, source);
  };

  // Removing a marketplace or uninstalling a plugin is hard to undo, so both ask first.
  const confirmThen = async (action: PluginAction, message: string) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(message, {
      variant: "destructive",
    });
    if (confirmed) await runAction(action);
  };

  const groups = snapshot === null ? [] : groupPluginsByMarketplace(snapshot);
  const visibleGroups = filterPluginGroups(groups, query, statusFilter);
  const installedCount = snapshot?.plugins.filter((plugin) => plugin.installed).length ?? 0;
  const availableCount = (snapshot?.plugins.length ?? 0) - installedCount;
  const addPending = pendingTargets.has(ADD_MARKETPLACE_TARGET);
  const addError = errors.get(ADD_MARKETPLACE_TARGET);
  const label = instanceLabel(instance);
  const filtering = query.trim().length > 0 || statusFilter !== "all";

  return (
    <>
      <SettingsSection
        title={label}
        description={
          snapshot === null
            ? undefined
            : gt`${{ installed: installedCount }} installed · ${{ available: availableCount }} available to install`
        }
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={loading}
            onClick={() => void refreshPlugins()}
          >
            <RefreshIcon refreshing={loading} size="xs" />
            {loading ? gt`Refreshing` : gt`Refresh`}
          </Button>
        }
      >
        {readiness ? (
          <div className="px-3 py-3 sm:px-4">
            <Alert variant={readiness.tone}>
              {readiness.tone === "info" ? <InfoIcon /> : <TriangleAlertIcon />}
              <AlertTitle>{readiness.heading}</AlertTitle>
              <AlertDescription>{readiness.message}</AlertDescription>
              <AlertAction>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    void navigate({
                      to: "/settings/providers",
                      search: { environmentId, instanceId },
                    })
                  }
                >
                  <T>Open Providers</T>
                </Button>
              </AlertAction>
            </Alert>
          </div>
        ) : null}

        {canManage ? null : (
          <div className="px-3 py-3 sm:px-4">
            <Alert variant="info">
              <InfoIcon />
              <AlertDescription>
                <T>This connection can view plugins but cannot change them.</T>
              </AlertDescription>
            </Alert>
          </div>
        )}

        {loadFailure ? (
          <div className="px-3 py-3 sm:px-4">
            <PluginsFailureAlert
              view={loadFailure}
              retrying={loading}
              onRetry={() => void refreshPlugins()}
            />
          </div>
        ) : null}

        <AddMarketplaceForm
          canChange={canChange}
          pending={addPending}
          otherProviderCount={
            readyInstances.filter((candidate) => candidate.instanceId !== instanceId).length
          }
          onSubmit={submitMarketplace}
        >
          {addError ? (
            <PluginsFailureAlert
              view={addError.view}
              retrying={addPending}
              onRetry={() => void runAction(addError.action)}
            />
          ) : null}
          {addToAllFailures.map((failure) => (
            <PluginsFailureAlert
              key={failure.instance.instanceId}
              view={{
                ...failure.view,
                heading: `${instanceLabel(failure.instance)}: ${failure.view.heading}`,
              }}
              retrying={addPending}
              onRetry={() => {
                if (lastAllSource !== null) void addToProviders([failure.instance], lastAllSource);
              }}
            />
          ))}
        </AddMarketplaceForm>
      </SettingsSection>

      <SettingsSection
        title={gt`Marketplaces`}
        variant="plain"
        headerAction={
          snapshot !== null && snapshot.plugins.length > 0 ? (
            <ToggleGroup
              aria-label={gt`Show plugins`}
              variant="segmented"
              value={[statusFilter]}
              onValueChange={(next) => {
                const picked = next[0];
                if (picked === "all" || picked === "installed" || picked === "available") {
                  setStatusFilter(picked);
                }
              }}
            >
              <Toggle value="all">{gt({ context: "filter, every plugin" })`All`}</Toggle>
              <Toggle value="installed">
                {gt({ context: "filter, installed plugins" })`Installed`}
              </Toggle>
              <Toggle value="available">
                {gt({ context: "filter, plugins not installed" })`Available`}
              </Toggle>
            </ToggleGroup>
          ) : null
        }
      >
        {snapshot !== null && snapshot.plugins.length > 0 ? (
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon aria-hidden />
            </InputGroupAddon>
            <InputGroupInput
              type="text"
              role="searchbox"
              value={query}
              aria-label={gt`Search plugins`}
              placeholder={gt`Search plugins by name or description`}
              autoComplete="off"
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) setQuery("");
              }}
            />
          </InputGroup>
        ) : null}

        {snapshot === null && loadFailure === null ? (
          <PluginsLoading driver={instance.driver} label={label} />
        ) : null}
        {snapshot !== null && groups.length === 0 ? (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <StoreIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No marketplaces yet</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Add a GitHub repository above to see the plugins it offers.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
        {filtering && groups.length > 0 && visibleGroups.length === 0 ? (
          <p className="px-1 py-6 text-center text-sm text-muted-foreground">
            <T>No plugins match this search.</T>
          </p>
        ) : null}
        {visibleGroups.map((group) => (
          <MarketplaceCard
            key={group.name}
            group={group}
            // A search opens every match; otherwise only marketplaces the user added start open.
            defaultOpen={filtering || (group.added && !group.builtIn)}
            forceOpen={filtering}
            canChange={canChange}
            pendingTargets={pendingTargets}
            errors={errors}
            onAction={(action) => void runAction(action)}
            onConfirmedAction={(action, message) => void confirmThen(action, message)}
          />
        ))}
      </SettingsSection>
    </>
  );
}

function PluginsLoading({ driver, label }: { readonly driver: string; readonly label: string }) {
  const gt = useGT();
  return (
    <div className="grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-2 text-sm">
        <Spinner size="sm" className="mt-0.5" />
        <div className="space-y-0.5">
          <p className="font-medium text-foreground">{gt`Reading plugins from ${{ label }}`}</p>
          {driver === "codex" ? (
            <p className="text-xs text-muted-foreground">
              <T>
                The first read can take up to two minutes while Codex downloads OpenAI&apos;s plugin
                catalog. Later opens are instant.
              </T>
            </p>
          ) : null}
        </div>
      </div>
      <div className="grid gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-2/3" />
      </div>
    </div>
  );
}

/**
 * The draft lives here, not in the panel, so typing re-renders this form alone and not
 * every marketplace and plugin row beneath it.
 */
function AddMarketplaceForm({
  canChange,
  pending,
  otherProviderCount,
  onSubmit,
  children,
}: {
  readonly canChange: boolean;
  readonly pending: boolean;
  /** Ready providers besides this one, which "add to every provider" also reaches. */
  readonly otherProviderCount: number;
  readonly onSubmit: (source: string, toAll: boolean) => Promise<boolean>;
  /** Failures of the last add, shown under the form. */
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [toAll, setToAll] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const source = draft.trim();
    if (!canChange || pending || source.length === 0) return;
    void onSubmit(source, toAll && otherProviderCount > 0).then((added) => {
      if (added) setDraft((current) => (current.trim() === source ? "" : current));
    });
  };
  return (
    <div className="grid gap-2.5 px-3 py-3.5 sm:px-4">
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-foreground">
          <T>Add marketplace</T>
        </p>
        <p className="text-xs text-muted-foreground">
          <T>A GitHub repository, as owner/repo or its link. Its plugins are listed once added.</T>
        </p>
      </div>
      <form className="flex w-full items-center gap-2" onSubmit={submit}>
        <div className="min-w-0 flex-1">
          {/* Read-only while adding, not disabled: a disabled input drops focus, and Enter is how users add. */}
          <Input
            font="mono"
            size="sm"
            aria-label={gt`Marketplace source`}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            placeholder={gt`owner/repo or https://github.com/owner/repo`}
            value={draft}
            disabled={!canChange}
            readOnly={pending}
            onValueChange={(value) => setDraft(value)}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          disabled={!canChange || pending || draft.trim().length === 0}
        >
          {pending ? <Spinner size="xs" /> : <PlusIcon />}
          {pending ? gt`Adding` : gt({ context: "button, adds a marketplace" })`Add`}
        </Button>
      </form>
      {otherProviderCount > 0 ? (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <Checkbox
            checked={toAll}
            disabled={!canChange || pending}
            onCheckedChange={(checked) => setToAll(checked === true)}
          />
          <T>Also add to every other provider</T>
        </label>
      ) : null}
      {children}
    </div>
  );
}

function MarketplaceCard({
  group,
  defaultOpen,
  forceOpen,
  canChange,
  pendingTargets,
  errors,
  onAction,
  onConfirmedAction,
}: {
  readonly group: PluginMarketplaceGroup;
  readonly defaultOpen: boolean;
  /** While searching, every matching marketplace stays open. */
  readonly forceOpen: boolean;
  readonly canChange: boolean;
  readonly pendingTargets: ReadonlySet<string>;
  readonly errors: PluginActionErrors;
  readonly onAction: (action: PluginAction) => void;
  readonly onConfirmedAction: (action: PluginAction, message: string) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(defaultOpen);
  const target = marketplaceTarget(group.name);
  const busy = pendingTargets.has(target);
  const error = errors.get(target);
  const controlsDisabled = !canChange || busy;
  const installed = group.plugins.filter((plugin) => plugin.installed).length;
  const source = group.builtIn
    ? gt`Built in`
    : (group.source ?? (group.added ? gt`Source not reported` : gt`No longer added`));
  return (
    <Collapsible
      open={forceOpen || open}
      onOpenChange={setOpen}
      render={<div className="overflow-hidden rounded-xl border bg-card" />}
    >
      <div className="flex min-w-0 items-center gap-2 px-3 py-2.5 sm:px-4">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2.5 text-left">
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90"
          />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate text-sm font-medium text-foreground">{group.name}</p>
              {installed > 0 ? (
                <Badge size="sm" variant="success">
                  {gt`${{ count: installed }} installed`}
                </Badge>
              ) : null}
            </div>
            <p className="truncate font-mono text-xs text-muted-foreground">
              {source}
              <span className="font-sans">
                {" · "}
                {pluginCountLabel(group.plugins.length, messages)}
              </span>
            </p>
          </div>
        </CollapsibleTrigger>
        {busy ? <Spinner size="sm" tone="muted" /> : null}
        {group.added && !group.builtIn ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Update marketplace ${{ name: group.name }}`}
                    disabled={controlsDisabled}
                    onClick={() =>
                      onAction({ kind: "update-marketplace", marketplace: group.name })
                    }
                  />
                }
              >
                <RefreshIcon refreshing={busy} size="xs" />
              </TooltipTrigger>
              <TooltipPopup>
                <T>Update marketplace</T>
              </TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Remove marketplace ${{ name: group.name }}`}
                    disabled={controlsDisabled}
                    onClick={() =>
                      onConfirmedAction(
                        { kind: "remove-marketplace", marketplace: group.name },
                        gt`Remove marketplace "${{ name: group.name }}"? Plugins installed from it may be uninstalled too.`,
                      )
                    }
                  />
                }
              >
                <Trash2Icon />
              </TooltipTrigger>
              <TooltipPopup>
                <T>Remove marketplace</T>
              </TooltipPopup>
            </Tooltip>
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="px-3 pb-3 sm:px-4">
          <PluginsFailureAlert
            view={error.view}
            retrying={busy}
            onRetry={() => onAction(error.action)}
          />
        </div>
      ) : null}

      <CollapsiblePanel>
        {group.plugins.length === 0 ? (
          <p className="border-t px-3 py-3 text-xs text-muted-foreground sm:px-4">
            <T>No plugins in this marketplace.</T>
          </p>
        ) : (
          <div className="divide-y border-t">
            {group.plugins.map((plugin) => {
              const pluginRowTarget = pluginTarget(plugin.id);
              return (
                <PluginRow
                  key={plugin.id}
                  plugin={plugin}
                  canChange={canChange}
                  busy={pendingTargets.has(pluginRowTarget)}
                  error={errors.get(pluginRowTarget)}
                  onAction={onAction}
                  onConfirmedAction={onConfirmedAction}
                />
              );
            })}
          </div>
        )}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function PluginRow({
  plugin,
  canChange,
  busy,
  error,
  onAction,
  onConfirmedAction,
}: {
  readonly plugin: ProviderPlugin;
  readonly canChange: boolean;
  readonly busy: boolean;
  readonly error: PluginActionError | undefined;
  readonly onAction: (action: PluginAction) => void;
  readonly onConfirmedAction: (action: PluginAction, message: string) => void;
}) {
  const gt = useGT();
  const controlsDisabled = !canChange || busy;
  return (
    <div className="grid gap-2 px-3 py-3 sm:px-4">
      <div className="flex min-w-0 items-start gap-3">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          <PackageIcon className="size-3.5" aria-hidden />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <p className="truncate text-sm font-medium text-foreground">{plugin.name}</p>
            {plugin.version && plugin.version !== "unknown" ? (
              <span className="font-mono text-2xs text-muted-foreground">v{plugin.version}</span>
            ) : null}
            {plugin.installed && !plugin.enabled ? (
              <Badge size="sm" variant="outline">
                <T>Off</T>
              </Badge>
            ) : null}
          </div>
          {plugin.description ? (
            <p className="line-clamp-2 text-xs text-muted-foreground">{plugin.description}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {busy ? <Spinner size="sm" tone="muted" /> : null}
          {plugin.installed ? (
            <>
              <Switch
                aria-label={gt`Enable ${{ name: plugin.name }}`}
                checked={plugin.enabled}
                disabled={controlsDisabled}
                onCheckedChange={(enabled) =>
                  onAction({ kind: "set-plugin-enabled", pluginId: plugin.id, enabled })
                }
              />
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`More actions for ${{ name: plugin.name }}`}
                      disabled={controlsDisabled}
                    />
                  }
                >
                  <EllipsisIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem
                    variant="destructive"
                    onClick={() =>
                      onConfirmedAction(
                        { kind: "uninstall-plugin", pluginId: plugin.id },
                        gt`Uninstall "${{ name: plugin.name }}"?`,
                      )
                    }
                  >
                    <Trash2Icon />
                    <T>Uninstall</T>
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </>
          ) : (
            <Button
              size="xs"
              variant="outline"
              aria-label={gt`Install ${{ name: plugin.name }}`}
              disabled={controlsDisabled}
              onClick={() => onAction({ kind: "install-plugin", pluginId: plugin.id })}
            >
              <PlusIcon />
              <T>Install</T>
            </Button>
          )}
        </div>
      </div>
      {error ? (
        <PluginsFailureAlert
          view={error.view}
          retrying={busy}
          onRetry={() => onAction(error.action)}
        />
      ) : null}
    </div>
  );
}

/** An access problem gets a lock and a warning tone, so it reads apart from a failed command. */
function PluginsFailureAlert({
  view,
  retrying,
  onRetry,
}: {
  readonly view: PluginsFailureView;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const Icon = view.needsAccess ? LockIcon : view.tone === "info" ? InfoIcon : TriangleAlertIcon;
  return (
    <Alert variant={view.tone}>
      <Icon />
      <AlertTitle>{view.heading}</AlertTitle>
      <AlertDescription>{view.message}</AlertDescription>
      {view.retryable ? (
        <AlertAction>
          <Button size="xs" variant="outline" disabled={retrying} onClick={onRetry}>
            {retrying ? gt`Retrying` : gt`Retry`}
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}

function instanceLabel(provider: ServerProvider): string {
  return provider.displayName ?? pluginsProviderLabel(provider.driver);
}

function withoutTargets(
  errors: PluginActionErrors,
  targets: ReadonlySet<string>,
): PluginActionErrors {
  if (![...targets].some((target) => errors.has(target))) return errors;
  const next = new Map(errors);
  for (const target of targets) next.delete(target);
  return next;
}
