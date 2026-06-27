import React from '@theia/core/shared/react';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget, Message } from '@theia/core/lib/browser/widgets';
import { EditorManager } from '@theia/editor/lib/browser/editor-manager';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import {
  AiCenterSettings,
  AiAssistantService,
  AiProvider,
  AiProviderProfile,
  AiWebSearchResult,
  LlamaServerStatus,
} from '../../common/protocol/ai-assistant-service';

interface AiMessage {
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
}

interface AiAction {
  readonly title: string;
  readonly detail: string;
  readonly tone: 'running' | 'done' | 'error' | 'idle';
}

interface AiConsoleState {
  provider: AiProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
  prompt: string;
  webSearch: boolean;
  busy: boolean;
  messages: AiMessage[];
  actions: AiAction[];
  providers: readonly AiProviderProfile[];
  llamaStatus?: LlamaServerStatus;
}

@injectable()
export class AiAssistantWidget extends ReactWidget {
  static readonly ID = 'ai-assistant';
  static readonly LABEL = 'Arduino AI Studio';

  @inject(AiAssistantService)
  private readonly aiService: AiAssistantService;
  @inject(EditorManager)
  private readonly editorManager: EditorManager;
  @inject(WorkspaceService)
  private readonly workspaceService: WorkspaceService;

  protected state: AiConsoleState = {
    provider: 'local',
    baseUrl: 'http://localhost:8080/v1',
    model: 'local',
    apiKey: '',
    prompt: '',
    webSearch: true,
    busy: false,
    messages: [
      {
        role: 'assistant',
        text:
          'Ready for Arduino sketches, sensors, wiring, library installs, compile errors, and local GGUF model help.',
      },
    ],
    actions: [
      {
        title: 'Getting started',
        detail:
          'Configure models, endpoints, and API keys in AI Center (menu bar). Here, pick a provider and load it for chat.',
        tone: 'idle',
      },
    ],
    providers: [],
  };

  constructor() {
    super();
    this.id = AiAssistantWidget.ID;
    this.title.label = AiAssistantWidget.LABEL;
    this.title.iconClass = 'fa fa-magic';
    this.title.closable = true;
    this.scrollOptions = undefined;
  }

  @postConstruct()
  protected init(): void {
    this.loadAiCenterSettings();
    this.refreshLlamaStatus();
  }

  protected override onActivateRequest(msg: Message): void {
    super.onActivateRequest(msg);
    this.node.querySelector<HTMLTextAreaElement>('textarea')?.focus();
  }

  protected readonly loadProvider = (): void => {
    void this.doLoadProvider();
  };

  // Pulls the active provider's endpoint, model, and API key straight from the
  // AI Center settings so the chat panel never needs its own config. When the
  // local provider is active it also boots the GGUF server chosen in AI Center.
  protected async doLoadProvider(): Promise<void> {
    await this.withBusy(async () => {
      const settings = await this.aiService.getSettings();
      const profile = settings.providers.find(
        (candidate) => candidate.id === this.state.provider
      );
      const defaults = this.providerDefaults(this.state.provider);
      const baseUrl = profile?.baseUrl || defaults.baseUrl;
      const model = profile?.defaultModel || defaults.model;
      const apiKey = profile?.apiKey || '';
      this.setState({
        providers: settings.providers,
        webSearch: settings.webSearch,
        baseUrl,
        model,
        apiKey,
      });
      if (this.state.provider === 'local') {
        await this.startLlamaServerFromSettings(settings);
        return;
      }
      const llamaStatus = await this.aiService.getLlamaServerStatus();
      this.setState({ llamaStatus });
      this.appendAction(
        profile?.label || this.state.provider,
        `Ready. Endpoint ${baseUrl}, model ${model}.`,
        'done'
      );
    });
  }

  protected async startLlamaServerFromSettings(
    settings: AiCenterSettings
  ): Promise<void> {
    if (!settings.selectedModelPath) {
      this.appendAction(
        'Local model',
        'No GGUF model selected. Pick one in AI Center > Models, then load again.',
        'error'
      );
      return;
    }
    const status = await this.aiService.startLlamaServer({
      serverPath: settings.serverPath || undefined,
      modelPath: settings.selectedModelPath,
      port: settings.llamaPort,
      runtime: settings.serverRuntime,
      contextSize: settings.contextSize,
      gpuLayers: settings.gpuLayers,
      threads: settings.threads,
      batchSize: settings.batchSize,
      extraArgs: settings.extraArgs || undefined,
      cwd: await this.workspaceRoot(),
    });
    this.setState({ baseUrl: status.baseUrl, llamaStatus: status });
    this.appendAction('Local server', `Server started at ${status.baseUrl}`, 'done');
  }

  protected async refreshLlamaStatus(): Promise<void> {
    try {
      const llamaStatus = await this.aiService.getLlamaServerStatus();
      this.setState({ llamaStatus });
    } catch {
      // The backend may still be connecting during widget construction.
    }
  }

  protected async loadAiCenterSettings(): Promise<void> {
    try {
      const settings = await this.aiService.getSettings();
      this.applyAiCenterSettings(settings);
    } catch {
      // The backend may still be connecting during widget construction.
    }
  }

  protected override render(): React.ReactNode {
    const { provider, busy, llamaStatus } = this.state;
    const isLocalProvider = provider === 'local';
    const online = isLocalProvider ? Boolean(llamaStatus?.running) : true;
    return (
      <div className="ai-assistant">
        <div className="ai-assistant-header">
          <div>
            <div className="ai-assistant-kicker">ARDUINO AI STUDIO</div>
            <div className="ai-assistant-title">Arduino AI Studio</div>
          </div>
          <div className="ai-assistant-header-controls">
            <span className={online ? 'running' : 'stopped'}>
              {online ? 'Online' : 'Offline'}
            </span>
          </div>
        </div>

        <div className="ai-assistant-config">
          <select
            aria-label="AI provider"
            value={provider}
            disabled={busy}
            onChange={(event) =>
              this.onProviderChange(event.target.value as AiProvider)
            }
          >
            {this.providerOptions().map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            className="theia-button"
            disabled={busy}
            onClick={this.loadProvider}
          >
            Load provider
          </button>
        </div>

        <div className="ai-assistant-chat">
          {this.state.messages.map((message, index) => (
            <div key={index} className={`ai-message ${message.role}`}>
              <div className="role">{message.role}</div>
              <pre>{message.text}</pre>
            </div>
          ))}
        </div>

        <div className="ai-assistant-actions">
          <div className="ai-assistant-actions-title">AI output</div>
          <div className="ai-assistant-action-list">
            {this.state.actions.map((action, index) => (
              <div key={index} className={`ai-action ${action.tone}`}>
                <div className="ai-action-title">{action.title}</div>
                <pre>{action.detail}</pre>
              </div>
            ))}
          </div>
        </div>

        <div className="ai-assistant-prompt">
          <textarea
            className="theia-input"
            value={this.state.prompt}
            disabled={busy}
            placeholder="Ask about Arduino code, sensors, wiring, or /run and /web"
            onChange={(event) =>
              this.setState({ prompt: event.currentTarget.value })
            }
            onKeyDown={this.onPromptKeyDown}
          />
          <button className="theia-button" disabled={busy} onClick={this.submit}>
            {busy ? 'Working' : 'Send'}
          </button>
        </div>
      </div>
    );
  }

  protected readonly onPromptKeyDown = (
    event: React.KeyboardEvent<HTMLTextAreaElement>
  ): void => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      this.submit();
    }
  };

  protected readonly submit = (): void => {
    this.doSubmit();
  };

  protected async doSubmit(): Promise<void> {
    const prompt = this.state.prompt.trim();
    if (!prompt) {
      return;
    }
    this.setState({ prompt: '' });
    this.append('user', prompt);
    await this.withBusy(async () => {
      if (prompt.startsWith('/run ')) {
        const command = prompt.slice('/run '.length).trim();
        this.appendAction('Command', `$ ${command}`, 'running');
        const response = await this.aiService.runCommand({
          command,
          cwd: await this.workspaceRoot(),
        });
        this.appendAction(
          `Command exited ${response.exitCode}`,
          [
            `$ ${response.command}`,
            response.stdout,
            response.stderr,
            `exitCode: ${response.exitCode}`,
          ]
            .filter(Boolean)
            .join('\n')
            .trim(),
          response.exitCode === 0 ? 'done' : 'error'
        );
        return;
      }
      if (prompt.startsWith('/web ')) {
        const query = prompt.slice('/web '.length).trim();
        this.appendAction('Web search', query, 'running');
        const response = await this.aiService.webSearch({ query });
        this.appendAction(
          'Web search',
          this.formatWebResults(response.results),
          response.results.length ? 'done' : 'idle'
        );
        this.append('assistant', this.formatWebResults(response.results));
        return;
      }
      const active = this.activeEditorContext();
      const useWebSearch = this.shouldWebSearch(prompt);
      if (useWebSearch) {
        this.appendAction('Web search', prompt, 'running');
      }
      const response = await this.aiService.complete({
        provider: this.state.provider,
        baseUrl: this.state.baseUrl,
        model: this.state.model,
        apiKey: this.state.apiKey,
        prompt,
        webSearch: useWebSearch,
        workspaceRoot: await this.workspaceRoot(),
        activeFilePath: active.path,
        activeFileContent: active.content,
      });
      if (response.webResults?.length) {
        this.appendAction('Web search', this.formatWebResults(response.webResults), 'done');
      }
      this.append('assistant', response.text);
    });
  }

  // Auto web search is opt-in per message: it only runs when the user actually
  // asks to search the web (the words "web" and "search" both appear), and only
  // if the web-search toggle from AI Center is enabled. Plain chat like "hello"
  // never triggers a search. Use the explicit "/web <query>" command to force it.
  protected shouldWebSearch(prompt: string): boolean {
    if (!this.state.webSearch) {
      return false;
    }
    const lower = prompt.toLowerCase();
    return /\bweb\b/.test(lower) && /\bsearch(es|ing|ed)?\b/.test(lower);
  }

  protected activeEditorContext(): { path?: string; content?: string } {
    const editor = this.editorManager.currentEditor?.editor;
    if (!editor) {
      return {};
    }
    return {
      path: editor.uri.path.fsPath(),
      content: editor.document.getText(),
    };
  }

  protected async workspaceRoot(): Promise<string> {
    const roots = await this.workspaceService.roots;
    return roots[0]?.resource.path.fsPath() || '';
  }

  protected onProviderChange(provider: AiProvider): void {
    const profile = this.state.providers.find(
      (candidate) => candidate.id === provider
    );
    const defaults = this.providerDefaults(provider);
    this.setState({
      provider,
      // Prefer the endpoint, model, and API key saved in AI Center > Providers
      // so switching between local, VPS, and NVIDIA carries the right settings.
      baseUrl: profile?.baseUrl || defaults.baseUrl,
      model: profile?.defaultModel || defaults.model,
      apiKey: profile?.apiKey || '',
    });
  }

  protected providerOptions(): readonly { value: AiProvider; label: string }[] {
    const fallback: readonly { value: AiProvider; label: string }[] = [
      { value: 'local', label: 'Local llama-server' },
      { value: 'vps', label: 'VPS llama-server' },
      { value: 'nvidia', label: 'NVIDIA NIM' },
    ];
    if (!this.state.providers.length) {
      return fallback;
    }
    // Surface providers enabled in AI Center first, and flag the rest so it is
    // obvious which endpoints are configured to switch to.
    const enabled = this.state.providers.filter((provider) => provider.enabled);
    const disabled = this.state.providers.filter((provider) => !provider.enabled);
    return [...enabled, ...disabled].map((provider) => ({
      value: provider.id,
      label: provider.enabled ? provider.label : `${provider.label} (off)`,
    }));
  }

  protected providerDefaults(provider: AiProvider): {
    baseUrl: string;
    model: string;
  } {
    switch (provider) {
      case 'local':
        return {
          baseUrl: 'http://localhost:8080/v1',
          model: 'local',
        };
      case 'vps':
        return {
          baseUrl: '',
          model: 'local',
        };
      case 'nvidia':
        return {
          baseUrl: 'https://integrate.api.nvidia.com/v1',
          model: 'z-ai/glm-5.1',
        };
      default:
        return { baseUrl: 'http://localhost:8080/v1', model: 'local' };
    }
  }

  protected applyAiCenterSettings(settings: AiCenterSettings): void {
    const profile = settings.providers.find(
      (candidate) => candidate.id === settings.provider
    );
    this.setState({
      provider: settings.provider,
      baseUrl: settings.baseUrl || profile?.baseUrl || '',
      model: settings.model || profile?.defaultModel || '',
      apiKey: settings.apiKey || profile?.apiKey || '',
      webSearch: settings.webSearch,
      providers: settings.providers,
    });
  }

  protected formatWebResults(results: readonly AiWebSearchResult[]): string {
    if (!results.length) {
      return 'No web results found.';
    }
    return results
      .map(
        (result, index) =>
          `${index + 1}. ${result.title}\n${result.url}\n${result.snippet}`
      )
      .join('\n\n');
  }

  protected setState(state: Partial<AiConsoleState>): void {
    this.state = { ...this.state, ...state };
    this.update();
  }

  protected async withBusy(operation: () => Promise<void>): Promise<void> {
    this.setState({ busy: true });
    try {
      await operation();
    } catch (error) {
      this.append('assistant', error instanceof Error ? error.message : String(error));
    } finally {
      this.setState({ busy: false });
    }
  }

  protected append(role: AiMessage['role'], text: string): void {
    this.setState({
      messages: [...this.state.messages, { role, text }],
    });
  }

  protected appendAction(
    title: string,
    detail: string,
    tone: AiAction['tone']
  ): void {
    this.setState({
      actions: [...this.state.actions.slice(-20), { title, detail, tone }],
    });
  }
}
