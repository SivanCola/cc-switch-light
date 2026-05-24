import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Archive,
  BookOpen,
  CheckCircle2,
  CircleOff,
  Copy,
  GripVertical,
  History,
  Loader2,
  Paperclip,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { AppSwitcher } from "@/components/AppSwitcher";
import { FullScreenPanel } from "@/components/common/FullScreenPanel";
import { ProviderIcon } from "@/components/ProviderIcon";
import { ProviderActions } from "@/components/providers/ProviderActions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AppId } from "@/lib/api";

type LightAppId = "claude" | "codex";
type View = "providers" | "launchers" | "extensions" | "proxy";
type SheetKind = "provider" | "launcher" | "mcp" | "skill";

interface ProviderProfile {
  id: string;
  app: LightAppId;
  name: string;
  protocol: string;
  baseUrl: string;
  defaultModel: string;
  modelMap: Record<string, string>;
  secretRef: string;
  headers: Record<string, string>;
  enabled: boolean;
}

interface LaunchProfile {
  id: string;
  app: LightAppId;
  name: string;
  providerProfileId: string;
  launcherName: string;
  mcpServerIds: string[];
  skillIds: string[];
  proxyMode: "profile-proxy" | "direct";
}

interface McpServer {
  id: string;
  name: string;
  config: unknown;
}

interface SkillEntry {
  id: string;
  name: string;
  directory: string;
}

interface LightState {
  configDir: string;
  dataPath: string;
  binDir: string;
  data: {
    version: number;
    providerProfiles: ProviderProfile[];
    launchProfiles: LaunchProfile[];
    extensionRegistry: {
      mcpServers: McpServer[];
      skills: SkillEntry[];
    };
  };
  proxy: {
    running: boolean;
    listenUrl: string;
  };
  cli: {
    claude?: string;
    codex?: string;
  };
}

interface EditorSheet {
  kind: SheetKind;
  title: string;
}

const visibleApps = {
  claude: true,
  "claude-desktop": false,
  codex: true,
  gemini: false,
  opencode: false,
  openclaw: false,
  hermes: false,
};

const views: Array<{ id: View; label: string; icon: typeof Wrench }> = [
  { id: "providers", label: "Providers", icon: Wrench },
  { id: "launchers", label: "Launchers", icon: Terminal },
  { id: "extensions", label: "MCP & Skills", icon: Paperclip },
  { id: "proxy", label: "Proxy", icon: History },
];

const emptyProvider = (app: LightAppId): ProviderProfile => ({
  id: `${app}-${Date.now()}`,
  app,
  name: app === "claude" ? "Anthropic direct" : "OpenAI direct",
  protocol: app === "claude" ? "anthropic" : "openai-compatible",
  baseUrl:
    app === "claude"
      ? "https://api.anthropic.com"
      : "https://api.openai.com/v1",
  defaultModel: app === "claude" ? "claude-sonnet-4-6" : "gpt-5.4",
  modelMap: {},
  secretRef: app === "claude" ? "${ANTHROPIC_API_KEY}" : "${OPENAI_API_KEY}",
  headers: {},
  enabled: true,
});

const emptyLauncher = (
  app: LightAppId,
  providerProfileId: string,
): LaunchProfile => ({
  id: `${app}-launcher-${Date.now()}`,
  app,
  name: app === "claude" ? "Claude main" : "Codex main",
  providerProfileId,
  launcherName: app === "claude" ? "claude-light" : "codex-light",
  mcpServerIds: [],
  skillIds: [],
  proxyMode: "profile-proxy",
});

const providerPresetsFor = (
  app: LightAppId,
): Array<{ id: string; label: string; profile: ProviderProfile }> => {
  if (app === "claude") {
    return [
      {
        id: "claude-env",
        label: "Claude API via ENV",
        profile: {
          ...emptyProvider("claude"),
          id: "claude-env",
          name: "Claude API via ENV",
        },
      },
      {
        id: "anthropic-direct",
        label: "Anthropic direct",
        profile: {
          ...emptyProvider("claude"),
          id: "anthropic-direct",
          name: "Anthropic direct",
          secretRef: "${ANTHROPIC_AUTH_TOKEN}",
        },
      },
    ];
  }

  return [
    {
      id: "codex-openai-env",
      label: "OpenAI via ENV",
      profile: {
        ...emptyProvider("codex"),
        id: "codex-openai-env",
        name: "Codex OpenAI via ENV",
      },
    },
    {
      id: "openai-compatible",
      label: "OpenAI compatible",
      profile: {
        ...emptyProvider("codex"),
        id: "openai-compatible",
        name: "OpenAI compatible",
      },
    },
  ];
};

const fallbackState = (): LightState => {
  const claudeProvider = {
    ...emptyProvider("claude"),
    id: "claude-env",
    name: "Claude API via ENV",
  };
  const codexProvider = {
    ...emptyProvider("codex"),
    id: "codex-openai-env",
    name: "Codex OpenAI via ENV",
  };

  return {
    configDir: "~/.cc-switch-light",
    dataPath: "~/.cc-switch-light/profiles.json",
    binDir: "~/.cc-switch-light/bin",
    data: {
      version: 1,
      providerProfiles: [claudeProvider, codexProvider],
      launchProfiles: [
        {
          ...emptyLauncher("claude", claudeProvider.id),
          id: "claude-default",
          name: "Claude default",
        },
        {
          ...emptyLauncher("codex", codexProvider.id),
          id: "codex-default",
          name: "Codex default",
        },
      ],
      extensionRegistry: {
        mcpServers: [],
        skills: [],
      },
    },
    proxy: { running: false, listenUrl: "http://127.0.0.1:15721" },
    cli: {},
  };
};

const cloneProvider = (profile: ProviderProfile): ProviderProfile => ({
  ...profile,
  modelMap: { ...profile.modelMap },
  headers: { ...profile.headers },
});

const cloneLauncher = (profile: LaunchProfile): LaunchProfile => ({
  ...profile,
  mcpServerIds: [...profile.mcpServerIds],
  skillIds: [...profile.skillIds],
});

const toId = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

function App() {
  const [state, setState] = useState<LightState | null>(null);
  const [activeApp, setActiveApp] = useState<LightAppId>("claude");
  const [currentView, setCurrentView] = useState<View>("providers");
  const [selectedProviderId, setSelectedProviderId] = useState("");
  const [selectedLauncherId, setSelectedLauncherId] = useState("");
  const [providerDraft, setProviderDraft] = useState<ProviderProfile>(
    emptyProvider("claude"),
  );
  const [launcherDraft, setLauncherDraft] = useState<LaunchProfile>(
    emptyLauncher("claude", ""),
  );
  const [mcpName, setMcpName] = useState("filesystem");
  const [mcpDraft, setMcpDraft] = useState(
    '{\n  "command": "npx",\n  "args": ["-y", "@modelcontextprotocol/server-filesystem"]\n}',
  );
  const [skillDirectory, setSkillDirectory] = useState("");
  const [sheet, setSheet] = useState<EditorSheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const providers = useMemo(
    () =>
      state?.data.providerProfiles.filter((item) => item.app === activeApp) ??
      [],
    [activeApp, state?.data.providerProfiles],
  );
  const launchers = useMemo(
    () =>
      state?.data.launchProfiles.filter((item) => item.app === activeApp) ?? [],
    [activeApp, state?.data.launchProfiles],
  );
  const mcpServers = state?.data.extensionRegistry.mcpServers ?? [];
  const skills = state?.data.extensionRegistry.skills ?? [];
  const selectedProvider =
    providers.find((item) => item.id === selectedProviderId) ?? providers[0];
  const selectedLauncher =
    launchers.find((item) => item.id === selectedLauncherId) ?? launchers[0];

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    if (sheet?.kind === "provider" && !selectedProviderId) return;

    const nextProvider = providers[0];
    if (
      !selectedProviderId ||
      !providers.some((item) => item.id === selectedProviderId)
    ) {
      setSelectedProviderId(nextProvider?.id ?? "");
      setProviderDraft(
        nextProvider ? cloneProvider(nextProvider) : emptyProvider(activeApp),
      );
    }
  }, [activeApp, providers, selectedProviderId, sheet?.kind]);

  useEffect(() => {
    const nextLauncher = launchers[0];
    if (
      !selectedLauncherId ||
      !launchers.some((item) => item.id === selectedLauncherId)
    ) {
      setSelectedLauncherId(nextLauncher?.id ?? "");
      setLauncherDraft(
        nextLauncher
          ? cloneLauncher(nextLauncher)
          : emptyLauncher(activeApp, providers[0]?.id ?? ""),
      );
    }
  }, [activeApp, launchers, providers, selectedLauncherId]);

  async function refresh() {
    try {
      setState(await invoke<LightState>("get_light_state"));
    } catch {
      setState(fallbackState());
    }
  }

  async function runAction(
    action: () => Promise<string | void>,
    close = false,
  ) {
    setBusy(true);
    setMessage("");
    try {
      const result = await action();
      await refresh();
      if (close) setSheet(null);
      setMessage(result ?? "已保存");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function switchApp(app: AppId) {
    if (app !== "claude" && app !== "codex") return;
    setActiveApp(app);
    setSheet(null);
  }

  function openProvider(profile?: ProviderProfile) {
    setProviderDraft(
      profile ? cloneProvider(profile) : emptyProvider(activeApp),
    );
    setSelectedProviderId(profile?.id ?? "");
    setSheet({
      kind: "provider",
      title: profile ? "编辑 Provider" : "新增 Provider",
    });
  }

  function openLauncher(profile?: LaunchProfile) {
    setLauncherDraft(
      profile
        ? cloneLauncher(profile)
        : emptyLauncher(activeApp, providers[0]?.id ?? ""),
    );
    setSelectedLauncherId(profile?.id ?? "");
    setSheet({
      kind: "launcher",
      title: profile ? "编辑 Launcher" : "新增 Launcher",
    });
  }

  function primaryAction() {
    if (currentView === "providers") openProvider();
    if (currentView === "launchers") openLauncher();
    if (currentView === "extensions") {
      setSheet({ kind: "mcp", title: "新增 MCP Server" });
    }
    if (currentView === "proxy") {
      void toggleProxy();
    }
  }

  async function toggleProxy() {
    await runAction(async () => {
      if (state?.proxy.running) {
        await invoke("stop_profile_proxy");
        return "Proxy 已停止";
      }
      await invoke("start_profile_proxy");
      return "Proxy 已启动";
    });
  }

  async function copyText(text: string) {
    await navigator.clipboard?.writeText(text);
    setMessage("已复制");
  }

  return (
    <main className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <section className="flex min-h-0 w-full flex-col overflow-hidden">
        <header
          className="grid min-h-[116px] grid-cols-[minmax(220px,1fr)_auto_minmax(220px,1fr)] items-center gap-6 px-[50px] pb-5 pt-[34px]"
          data-tauri-drag-region
        >
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="truncate text-[26px] font-bold tracking-normal text-blue-500">
              CC Switch
            </h1>
            <button
              className="no-drag grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => setCurrentView("proxy")}
              title="设置"
              type="button"
            >
              <Settings className="h-5 w-5" />
            </button>
          </div>

          <div className="no-drag inline-flex items-center justify-self-center gap-3">
            <AppSwitcher
              activeApp={activeApp}
              onSwitch={switchApp}
              visibleApps={visibleApps}
            />
            <div className="inline-flex gap-1 rounded-xl bg-muted p-1">
              {views.map((view) => {
                const Icon = view.icon;
                return (
                  <button
                    className={cn(
                      "grid h-8 w-10 place-items-center rounded-md text-muted-foreground transition-all duration-200 hover:bg-background/50 hover:text-foreground",
                      currentView === view.id &&
                        "bg-background text-foreground shadow-sm",
                    )}
                    key={view.id}
                    onClick={() => setCurrentView(view.id)}
                    title={view.label}
                    type="button"
                  >
                    <Icon className="h-5 w-5" />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="no-drag inline-flex items-center justify-end gap-3">
            <button
              className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              disabled={busy}
              onClick={() => void refresh()}
              title="刷新"
              type="button"
            >
              <RefreshCw className={cn("h-5 w-5", busy && "animate-spin")} />
            </button>
            <button
              className="grid h-10 w-10 place-items-center rounded-full bg-orange-500 text-white shadow-lg shadow-orange-500/30 transition-all duration-200 hover:bg-orange-600 active:scale-95 disabled:opacity-60"
              disabled={busy}
              onClick={primaryAction}
              title={primaryTitle()}
              type="button"
            >
              {currentView === "proxy" && state?.proxy.running ? (
                <CircleOff className="h-5 w-5" />
              ) : currentView === "proxy" ? (
                <Play className="h-5 w-5" />
              ) : (
                <Plus className="h-6 w-6" />
              )}
            </button>
          </div>
        </header>

        <section className="min-h-0 flex-1 overflow-y-auto px-[54px] pb-10">
          {currentView === "providers" && renderProviders()}
          {currentView === "launchers" && renderLaunchers()}
          {currentView === "extensions" && renderExtensions()}
          {currentView === "proxy" && renderProxy()}
        </section>
      </section>

      {sheet && renderSheet()}
      {message && (
        <div className="fixed bottom-7 left-1/2 z-50 -translate-x-1/2 rounded-full bg-zinc-900 px-5 py-3 text-sm font-medium text-white shadow-xl dark:bg-zinc-100 dark:text-zinc-950">
          {message}
        </div>
      )}
    </main>
  );

  function primaryTitle() {
    if (currentView === "providers") return "新增 Provider";
    if (currentView === "launchers") return "新增 Launcher";
    if (currentView === "extensions") return "新增 MCP";
    return state?.proxy.running ? "停止代理" : "启动代理";
  }

  function renderProviders() {
    if (providers.length === 0) {
      return (
        <EmptyState
          action="新增 Provider"
          icon={<Wrench className="h-6 w-6" />}
          onAction={() => openProvider()}
          title="暂无 Provider"
        />
      );
    }

    return (
      <div className="space-y-5">
        {providers.map((profile) => {
          const isCurrent = profile.id === selectedProvider?.id;
          const relatedLaunchers = launchers.filter(
            (launcher) => launcher.providerProfileId === profile.id,
          );
          return (
            <article
              className={cn(
                "group relative overflow-hidden rounded-xl border border-border bg-card p-4 text-card-foreground transition-all duration-300 hover:border-border-active hover:shadow-sm",
                isCurrent && "border-blue-500/60 shadow-sm shadow-blue-500/10",
              )}
              key={profile.id}
              onClick={() => setSelectedProviderId(profile.id)}
            >
              <div
                className={cn(
                  "pointer-events-none absolute inset-0 bg-gradient-to-r from-blue-500/10 to-transparent transition-opacity duration-500",
                  isCurrent ? "opacity-100" : "opacity-0",
                )}
              />
              <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-1 items-center gap-2">
                  <button
                    aria-label="排序"
                    className="-ml-1.5 shrink-0 cursor-grab p-1.5 text-muted-foreground/50 transition-colors hover:text-muted-foreground"
                    type="button"
                  >
                    <GripVertical className="h-4 w-4" />
                  </button>
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-muted transition-transform duration-300 group-hover:scale-105">
                    <ProviderIcon
                      icon={profile.app === "claude" ? "claude" : "openai"}
                      name={profile.name}
                      size={20}
                    />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex min-h-7 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold leading-none">
                        {profile.name}
                      </h2>
                      <Badge>{profile.protocol}</Badge>
                      {!profile.enabled && <Badge muted>Disabled</Badge>}
                    </div>
                    <button
                      className="block max-w-[560px] truncate text-left text-sm text-blue-500 hover:underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        void copyText(profile.baseUrl);
                      }}
                      type="button"
                    >
                      {profile.baseUrl}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-6">
                  <div className="hidden min-w-[190px] text-right text-sm text-muted-foreground md:block">
                    <div className="truncate font-medium text-foreground">
                      {profile.defaultModel}
                    </div>
                    <div>{relatedLaunchers.length} launcher</div>
                  </div>
                  <div
                    className="flex flex-shrink-0 items-center gap-1.5 opacity-0 pointer-events-none group-hover:opacity-100 group-focus-within:opacity-100 group-hover:pointer-events-auto group-focus-within:pointer-events-auto transition-opacity duration-200"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <ProviderActions
                      appId={activeApp}
                      isCurrent={isCurrent}
                      canDelete={!isCurrent}
                      onSwitch={() => setSelectedProviderId(profile.id)}
                      onEdit={() => openProvider(profile)}
                      onDuplicate={() =>
                        void runAction(async () => {
                          await invoke("save_provider_profile", {
                            profile: {
                              ...cloneProvider(profile),
                              id: `${profile.id}-copy-${Date.now()}`,
                              name: `${profile.name} Copy`,
                            },
                          });
                          return "已复制 Provider";
                        })
                      }
                      onDelete={() => {
                        if (
                          !window.confirm(
                            "删除 Provider 会移除引用它的 Launcher，是否继续？",
                          )
                        )
                          return;
                        void runAction(async () => {
                          await invoke("delete_provider_profile", {
                            id: profile.id,
                          });
                        });
                      }}
                    />
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  function renderLaunchers() {
    if (launchers.length === 0) {
      return (
        <EmptyState
          action="新增 Launcher"
          icon={<Terminal className="h-6 w-6" />}
          onAction={() => openLauncher()}
          title="暂无 Launcher"
        />
      );
    }

    return (
      <div className="space-y-5">
        {launchers.map((launcher) => {
          const provider = providers.find(
            (item) => item.id === launcher.providerProfileId,
          );
          const isCurrent = launcher.id === selectedLauncher?.id;
          const path = `${state?.binDir}/${launcher.launcherName}`;
          return (
            <article
              className={cn(
                "group relative overflow-hidden rounded-xl border border-border bg-card p-4 text-card-foreground transition-all duration-300 hover:border-border-active hover:shadow-sm",
                isCurrent && "border-blue-500/60 shadow-sm shadow-blue-500/10",
              )}
              key={launcher.id}
              onClick={() => setSelectedLauncherId(launcher.id)}
            >
              <div
                className={cn(
                  "pointer-events-none absolute inset-0 bg-gradient-to-r from-blue-500/10 to-transparent transition-opacity duration-500",
                  isCurrent ? "opacity-100" : "opacity-0",
                )}
              />
              <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-1 items-center gap-2">
                  <button
                    aria-label="排序"
                    className="-ml-1.5 shrink-0 cursor-grab p-1.5 text-muted-foreground/50 transition-colors hover:text-muted-foreground"
                    type="button"
                  >
                    <GripVertical className="h-4 w-4" />
                  </button>
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-muted transition-transform duration-300 group-hover:scale-105">
                    <Terminal className="h-5 w-5 text-blue-500" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex min-h-7 flex-wrap items-center gap-2">
                      <h2 className="truncate text-base font-semibold leading-none">
                        {launcher.name}
                      </h2>
                      <Badge>{launcher.launcherName}</Badge>
                      {launcher.proxyMode === "profile-proxy" && (
                        <Badge>需要路由</Badge>
                      )}
                    </div>
                    <button
                      className="block max-w-[620px] truncate text-left text-sm text-blue-500 hover:underline"
                      onClick={(event) => {
                        event.stopPropagation();
                        void copyText(path);
                      }}
                      type="button"
                    >
                      {path}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-6">
                  <div className="hidden min-w-[210px] text-right text-sm text-muted-foreground md:block">
                    <div className="truncate font-medium text-foreground">
                      {provider?.name ?? "未绑定 Provider"}
                    </div>
                    <div>
                      MCP {launcher.mcpServerIds.length} · Skills{" "}
                      {launcher.skillIds.length}
                    </div>
                  </div>
                  <CardActions>
                    <button
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-500 px-3 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-blue-600 disabled:opacity-60"
                      disabled={busy}
                      onClick={(event) => {
                        event.stopPropagation();
                        void runAction(async () => {
                          const generatedPath = await invoke<string>(
                            "generate_launcher",
                            { profileId: launcher.id },
                          );
                          return `已生成 ${generatedPath}`;
                        });
                      }}
                      type="button"
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                      生成
                    </button>
                    <button
                      className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation();
                        openLauncher(launcher);
                      }}
                      title="编辑"
                      type="button"
                    >
                      <Pencil className="h-5 w-5" />
                    </button>
                    <button
                      className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation();
                        void copyText(
                          `${state?.proxy.listenUrl}/${activeApp}/${launcher.id}`,
                        );
                      }}
                      title="复制代理地址"
                      type="button"
                    >
                      <Copy className="h-5 w-5" />
                    </button>
                    <button
                      className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500"
                      onClick={(event) => {
                        event.stopPropagation();
                        if (!window.confirm("删除这个 Launcher？")) return;
                        void runAction(async () => {
                          await invoke("delete_launch_profile", {
                            id: launcher.id,
                          });
                        });
                      }}
                      title="删除"
                      type="button"
                    >
                      <Trash2 className="h-5 w-5" />
                    </button>
                  </CardActions>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  function renderExtensions() {
    return (
      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-xl border border-border bg-card p-4">
          <PanelHeader
            action="新增 MCP"
            icon={<Paperclip className="h-5 w-5" />}
            onAction={() => setSheet({ kind: "mcp", title: "新增 MCP Server" })}
            title="MCP Servers"
          />
          <div className="mt-4 space-y-3">
            {mcpServers.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                还没有 MCP Server。
              </p>
            ) : (
              mcpServers.map((server) => (
                <CompactRow
                  key={server.id}
                  meta={server.id}
                  onDelete={() =>
                    void runAction(async () => {
                      await invoke("delete_mcp_server", { id: server.id });
                    })
                  }
                  title={server.name}
                />
              ))
            )}
          </div>
        </section>

        <section className="rounded-xl border border-border bg-card p-4">
          <PanelHeader
            action="新增 Skill"
            icon={<BookOpen className="h-5 w-5" />}
            onAction={() => setSheet({ kind: "skill", title: "新增 Skill" })}
            title="Skills"
          />
          <div className="mt-4 space-y-3">
            {skills.length === 0 ? (
              <p className="text-sm text-muted-foreground">还没有 Skill。</p>
            ) : (
              skills.map((skill) => (
                <CompactRow
                  key={skill.id}
                  meta={skill.directory}
                  onDelete={() =>
                    void runAction(async () => {
                      await invoke("delete_skill_entry", { id: skill.id });
                    })
                  }
                  title={skill.name}
                />
              ))
            )}
          </div>
        </section>
      </div>
    );
  }

  function renderProxy() {
    const routes = launchers.map((launcher) => ({
      ...launcher,
      url: `${state?.proxy.listenUrl}/${activeApp}/${launcher.id}`,
    }));

    return (
      <div className="space-y-5">
        <article
          className={cn(
            "relative overflow-hidden rounded-xl border border-border bg-card p-4 text-card-foreground transition-all duration-300",
            state?.proxy.running &&
              "border-emerald-500/60 shadow-sm shadow-emerald-500/10",
          )}
        >
          <div
            className={cn(
              "pointer-events-none absolute inset-0 bg-gradient-to-r from-emerald-500/10 to-transparent transition-opacity duration-500",
              state?.proxy.running ? "opacity-100" : "opacity-0",
            )}
          />
          <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-lg border border-border bg-muted">
                {state?.proxy.running ? (
                  <CheckCircle2 className="h-6 w-6 text-emerald-500" />
                ) : (
                  <CircleOff className="h-6 w-6 text-muted-foreground" />
                )}
              </div>
              <div>
                <h2 className="text-base font-semibold">
                  {state?.proxy.running
                    ? "Profile Proxy Running"
                    : "Profile Proxy Stopped"}
                </h2>
                <button
                  className="mt-1 text-sm text-blue-500 hover:underline"
                  onClick={() =>
                    state?.proxy.listenUrl &&
                    void copyText(state.proxy.listenUrl)
                  }
                  type="button"
                >
                  {state?.proxy.listenUrl}
                </button>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                className="inline-flex h-9 items-center gap-2 rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-600 disabled:opacity-60"
                disabled={busy}
                onClick={() => void toggleProxy()}
                type="button"
              >
                {state?.proxy.running ? "停止代理" : "启动代理"}
              </button>
              <button
                className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-background px-4 text-sm font-medium transition-colors hover:bg-muted"
                disabled={busy}
                onClick={() =>
                  void runAction(async () => {
                    const paths = await invoke<string[]>(
                      "generate_all_launchers",
                    );
                    return `已生成 ${paths.length} 个启动入口`;
                  })
                }
                type="button"
              >
                <Archive className="h-4 w-4" />
                生成全部
              </button>
            </div>
          </div>
        </article>

        <div className="space-y-3">
          {routes.map((route) => (
            <CompactRow
              key={route.id}
              meta={route.url}
              onCopy={() => void copyText(route.url)}
              title={route.name}
            />
          ))}
        </div>
      </div>
    );
  }

  function renderSheet() {
    if (!sheet) return null;
    const currentSheet = sheet;

    if (currentSheet.kind === "provider") {
      return (
        <FullScreenPanel
          isOpen={true}
          title={currentSheet.title}
          onClose={() => setSheet(null)}
          footer={
            <>
              <Button
                variant="outline"
                onClick={() => setSheet(null)}
                className="border-border/20 hover:bg-accent hover:text-accent-foreground"
              >
                取消
              </Button>
              <Button
                type="submit"
                form="provider-form"
                disabled={busy}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="mr-2 h-4 w-4" />
                {selectedProviderId ? "保存" : "新增"}
              </Button>
            </>
          }
        >
          {renderProviderForm()}
        </FullScreenPanel>
      );
    }

    return (
      <div className="fixed inset-0 z-40 grid place-items-center bg-black/30 p-6">
        <section className="w-full max-w-xl rounded-xl border border-border bg-background p-5 shadow-2xl">
          <div className="mb-5 flex items-center justify-between">
            <h2 className="text-lg font-semibold">{currentSheet.title}</h2>
            <button
              className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={() => setSheet(null)}
              type="button"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          {currentSheet.kind === "launcher" && renderLauncherForm()}
          {currentSheet.kind === "mcp" && renderMcpForm()}
          {currentSheet.kind === "skill" && renderSkillForm()}
        </section>
      </div>
    );
  }

  function renderProviderForm() {
    return (
      <form
        id="provider-form"
        className="space-y-6"
        onSubmit={(event) => {
          event.preventDefault();
          void runAction(async () => {
            const profile =
              !selectedProviderId &&
              providers.some((item) => item.id === providerDraft.id)
                ? { ...providerDraft, id: `${providerDraft.id}-${Date.now()}` }
                : providerDraft;
            await invoke("save_provider_profile", { profile });
          }, true);
        }}
      >
        <section className="space-y-3">
          <div className="flex justify-center">
            <button
              type="button"
              className="flex h-20 w-20 cursor-pointer items-center justify-center rounded-xl border-2 border-muted bg-muted/30 p-3 transition-colors hover:border-primary hover:bg-muted/50"
              title="Provider 图标"
            >
              <ProviderIcon
                icon={providerDraft.app === "claude" ? "claude" : "openai"}
                name={providerDraft.name || "Provider"}
                size={48}
              />
            </button>
          </div>

          <div className="space-y-3">
            <span className="text-sm font-medium">Provider 预设</span>
            <div className="flex flex-wrap gap-2">
              {providerPresetsFor(activeApp).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setProviderDraft(preset.profile)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors",
                    providerDraft.id === preset.profile.id
                      ? "bg-blue-500 text-white dark:bg-blue-600"
                      : "bg-accent text-muted-foreground hover:bg-accent/80",
                  )}
                >
                  <ProviderIcon
                    icon={preset.profile.app === "claude" ? "claude" : "openai"}
                    name={preset.profile.name}
                    size={14}
                  />
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setProviderDraft(emptyProvider(activeApp))}
                className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/80"
              >
                自定义
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              选择预设后可继续调整下方字段。
            </p>
          </div>
        </section>

        <section className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="名称">
              <Input
                onChange={(event) =>
                  setProviderDraft((current) => ({
                    ...current,
                    name: event.target.value,
                    id:
                      selectedProviderId ||
                      toId(event.target.value) ||
                      current.id,
                  }))
                }
                value={providerDraft.name}
              />
            </Field>
            <Field label="ID">
              <Input
                onChange={(event) =>
                  setProviderDraft((current) => ({
                    ...current,
                    id: toId(event.target.value) || current.id,
                  }))
                }
                value={providerDraft.id}
              />
            </Field>
          </div>

          <Field label="网站 / Base URL">
            <Input
              onChange={(event) =>
                setProviderDraft((current) => ({
                  ...current,
                  baseUrl: event.target.value,
                }))
              }
              value={providerDraft.baseUrl}
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="协议">
              <Input
                onChange={(event) =>
                  setProviderDraft((current) => ({
                    ...current,
                    protocol: event.target.value,
                  }))
                }
                value={providerDraft.protocol}
              />
            </Field>
            <Field label="默认模型">
              <Input
                onChange={(event) =>
                  setProviderDraft((current) => ({
                    ...current,
                    defaultModel: event.target.value,
                  }))
                }
                value={providerDraft.defaultModel}
              />
            </Field>
          </div>

          <Field label="Secret ref">
            <Input
              onChange={(event) =>
                setProviderDraft((current) => ({
                  ...current,
                  secretRef: event.target.value,
                }))
              }
              value={providerDraft.secretRef}
            />
          </Field>

          <label className="flex items-center gap-2 text-sm">
            <input
              checked={providerDraft.enabled}
              onChange={(event) =>
                setProviderDraft((current) => ({
                  ...current,
                  enabled: event.target.checked,
                }))
              }
              type="checkbox"
            />
            启用 Provider
          </label>
        </section>
      </form>
    );
  }

  function renderLauncherForm() {
    return (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void runAction(async () => {
            await invoke("save_launch_profile", { profile: launcherDraft });
          }, true);
        }}
      >
        <Field label="名称">
          <Input
            onChange={(event) =>
              setLauncherDraft((current) => ({
                ...current,
                name: event.target.value,
                id:
                  selectedLauncherId || toId(event.target.value) || current.id,
              }))
            }
            value={launcherDraft.name}
          />
        </Field>
        <Field label="启动命令名">
          <Input
            onChange={(event) =>
              setLauncherDraft((current) => ({
                ...current,
                launcherName: event.target.value,
              }))
            }
            value={launcherDraft.launcherName}
          />
        </Field>
        <Field label="Provider">
          <select
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            onChange={(event) =>
              setLauncherDraft((current) => ({
                ...current,
                providerProfileId: event.target.value,
              }))
            }
            value={launcherDraft.providerProfileId}
          >
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </Field>
        <PickerGroup
          items={mcpServers.map((server) => ({
            id: server.id,
            name: server.name,
            checked: launcherDraft.mcpServerIds.includes(server.id),
          }))}
          label="MCP"
          onToggle={(id) =>
            setLauncherDraft((current) => ({
              ...current,
              mcpServerIds: current.mcpServerIds.includes(id)
                ? current.mcpServerIds.filter((item) => item !== id)
                : [...current.mcpServerIds, id],
            }))
          }
        />
        <PickerGroup
          items={skills.map((skill) => ({
            id: skill.id,
            name: skill.name,
            checked: launcherDraft.skillIds.includes(skill.id),
          }))}
          label="Skills"
          onToggle={(id) =>
            setLauncherDraft((current) => ({
              ...current,
              skillIds: current.skillIds.includes(id)
                ? current.skillIds.filter((item) => item !== id)
                : [...current.skillIds, id],
            }))
          }
        />
        <FormActions />
      </form>
    );
  }

  function renderMcpForm() {
    return (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void runAction(async () => {
            const config = JSON.parse(mcpDraft) as unknown;
            const id = toId(mcpName);
            await invoke("save_mcp_server", {
              server: { id, name: mcpName, config },
            });
          }, true);
        }}
      >
        <Field label="名称">
          <Input
            onChange={(event) => setMcpName(event.target.value)}
            value={mcpName}
          />
        </Field>
        <Field label="配置 JSON">
          <textarea
            className="min-h-40 w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
            onChange={(event) => setMcpDraft(event.target.value)}
            value={mcpDraft}
          />
        </Field>
        <FormActions />
      </form>
    );
  }

  function renderSkillForm() {
    return (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void runAction(async () => {
            const id = toId(
              skillDirectory.split("/").filter(Boolean).pop() ?? "skill",
            );
            await invoke("save_skill_entry", {
              skill: {
                id,
                name: id,
                directory: skillDirectory,
              },
            });
          }, true);
        }}
      >
        <Field label="Skill 目录">
          <Input
            onChange={(event) => setSkillDirectory(event.target.value)}
            placeholder="~/.cc-switch/skills/name"
            value={skillDirectory}
          />
        </Field>
        <FormActions />
      </form>
    );
  }
}

function Badge({
  children,
  muted,
}: {
  children: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold",
        muted
          ? "bg-muted text-muted-foreground"
          : "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300",
      )}
    >
      {children}
    </span>
  );
}

function CardActions({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center gap-1">{children}</div>;
}

function EmptyState({
  action,
  icon,
  onAction,
  title,
}: {
  action: string;
  icon: React.ReactNode;
  onAction: () => void;
  title: string;
}) {
  return (
    <div className="grid min-h-[220px] place-items-center rounded-xl border border-dashed border-border bg-card p-8 text-center">
      <div>
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-xl bg-muted text-muted-foreground">
          {icon}
        </div>
        <h2 className="text-base font-semibold">{title}</h2>
        <button
          className="mt-4 inline-flex h-9 items-center gap-2 rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-600"
          onClick={onAction}
          type="button"
        >
          <Plus className="h-4 w-4" />
          {action}
        </button>
      </div>
    </div>
  );
}

function PanelHeader({
  action,
  icon,
  onAction,
  title,
}: {
  action: string;
  icon: React.ReactNode;
  onAction: () => void;
  title: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">{icon}</span>
        <h2 className="text-base font-semibold">{title}</h2>
      </div>
      <button
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm transition-colors hover:bg-muted"
        onClick={onAction}
        type="button"
      >
        <Plus className="h-4 w-4" />
        {action}
      </button>
    </div>
  );
}

function CompactRow({
  meta,
  onCopy,
  onDelete,
  title,
}: {
  meta: string;
  onCopy?: () => void;
  onDelete?: () => void;
  title: string;
}) {
  return (
    <article className="flex items-center justify-between gap-4 rounded-xl border border-border bg-card p-4">
      <div className="min-w-0">
        <h3 className="truncate text-sm font-semibold">{title}</h3>
        <p className="mt-1 truncate text-sm text-muted-foreground">{meta}</p>
      </div>
      <div className="flex items-center gap-1">
        {onCopy && (
          <button
            className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={onCopy}
            type="button"
          >
            <Copy className="h-4 w-4" />
          </button>
        )}
        {onDelete && (
          <button
            className="rounded-md p-2 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500"
            onClick={onDelete}
            type="button"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
      </div>
    </article>
  );
}

function Field({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) {
  return (
    <label className="block space-y-2 text-sm font-medium">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Input({
  onChange,
  placeholder,
  value,
}: {
  onChange: React.ChangeEventHandler<HTMLInputElement>;
  placeholder?: string;
  value: string;
}) {
  return (
    <input
      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
      onChange={onChange}
      placeholder={placeholder}
      value={value}
    />
  );
}

function PickerGroup({
  items,
  label,
  onToggle,
}: {
  items: Array<{ id: string; name: string; checked: boolean }>;
  label: string;
  onToggle: (id: string) => void;
}) {
  if (items.length === 0) return null;

  return (
    <div className="space-y-2">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex flex-wrap gap-2">
        {items.map((item) => (
          <label
            className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm"
            key={item.id}
          >
            <input
              checked={item.checked}
              onChange={() => onToggle(item.id)}
              type="checkbox"
            />
            {item.name}
          </label>
        ))}
      </div>
    </div>
  );
}

function FormActions() {
  return (
    <div className="flex justify-end gap-2 pt-2">
      <button
        className="inline-flex h-9 items-center rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-600"
        type="submit"
      >
        保存
      </button>
    </div>
  );
}

export default App;
