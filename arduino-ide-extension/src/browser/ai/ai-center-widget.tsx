import React from '@theia/core/shared/react';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog/file-dialog-service';
import {
  AiAssistantService,
  AiCenterSettings,
  AiLocalModel,
  AiProvider,
  AiProviderProfile,
  AiRemoteModel,
  AiServerRuntime,
  LlamaServerStatus,
} from '../../common/protocol/ai-assistant-service';

type AiCenterTab = 'settings' | 'models' | 'providers';

interface AiCenterState {
  tab: AiCenterTab;
  settings?: AiCenterSettings;
  models: readonly AiLocalModel[];
  // Fetched model lists keyed by provider id, so each provider keeps its own
  // catalog once its endpoint is loaded.
  providerModels: { [providerId: string]: readonly AiRemoteModel[] };
  // The provider whose model list is currently being fetched, for per-card
  // loading state without freezing the whole panel.
  modelsBusyProvider?: AiProvider;
  providers: readonly AiProviderProfile[];
  llamaStatus?: LlamaServerStatus;
  busy: boolean;
  status: string;
}

@injectable()
export class AiCenterWidget extends ReactWidget {
  static readonly ID = 'ai-center';
  static readonly LABEL = 'AI Center';

  @inject(AiAssistantService)
  private readonly aiService: AiAssistantService;

  @inject(FileDialogService)
  private readonly fileDialogService: FileDialogService;

  protected state: AiCenterState = {
    tab: 'settings',
    models: [],
    providerModels: {},
    providers: [],
    busy: false,
    status: 'Ready',
  };

  constructor() {
    super();
    this.id = AiCenterWidget.ID;
    this.title.label = AiCenterWidget.LABEL;
    this.title.iconClass = 'fa fa-sliders';
    this.title.closable = true;
    this.scrollOptions = undefined;
  }

  @postConstruct()
  protected init(): void {
    void this.load();
  }

  openSettings(): void {
    this.setState({ tab: 'settings' });
  }

  openModels(): void {
    this.setState({ tab: 'models' });
  }

  openProviders(): void {
    this.setState({ tab: 'providers' });
  }

  protected override render(): React.ReactNode {
    const settings = this.state.settings;
    return (
      <div className="ai-center">
        <div className="ai-center-header">
          <div>
            <div className="ai-center-kicker">AI CENTER</div>
            <div className="ai-center-title">Models, providers, runtime</div>
          </div>
          <div className="ai-center-status">{this.state.status}</div>
        </div>
        <div className="ai-center-tabs">
          {this.tabButton('settings', 'Settings')}
          {this.tabButton('models', 'Models')}
          {this.tabButton('providers', 'Providers')}
        </div>
        {!settings ? (
          <div className="ai-center-loading">Loading AI Center...</div>
        ) : (
          <div className="ai-center-body">
            {this.state.tab === 'settings' && this.renderSettings(settings)}
            {this.state.tab === 'models' && this.renderModels(settings)}
            {this.state.tab === 'providers' && this.renderProviders(settings)}
          </div>
        )}
      </div>
    );
  }

  protected renderSettings(settings: AiCenterSettings): React.ReactNode {
    return (
      <>
        <section className="ai-center-section">
          <h3>Active model</h3>
          <div className="ai-center-grid">
            {this.selectField(
              'Provider',
              settings.provider,
              this.state.providers.map((provider) => ({
                value: provider.id,
                label: provider.label,
              })),
              (value) => this.applyProvider(value as AiProvider)
            )}
            {this.textField('Base URL', settings.baseUrl, (baseUrl) =>
              this.patchSettings({ baseUrl })
            )}
            {this.textField('Model', settings.model, (model) =>
              this.patchSettings({ model })
            )}
            {this.passwordField('API key', settings.apiKey || '', (apiKey) =>
              this.patchSettings({ apiKey })
            )}
          </div>
        </section>

        <section className="ai-center-section">
          <h3>Local server</h3>
          <div className="ai-center-grid">
            {this.selectField(
              'Server type',
              settings.serverRuntime,
              [
                { value: 'cpu', label: 'CPU only' },
                { value: 'vulkan', label: 'Vulkan GPU' },
                { value: 'tensor', label: 'GPU with tensor/flash attention' },
              ],
              (serverRuntime) =>
                this.patchSettings({
                  serverRuntime: serverRuntime as AiServerRuntime,
                  gpuLayers: serverRuntime === 'cpu' ? 0 : settings.gpuLayers,
                })
            )}
            {this.numberField('Port', settings.llamaPort, (llamaPort) =>
              this.patchSettings({ llamaPort })
            )}
            {this.numberField('Context', settings.contextSize, (contextSize) =>
              this.patchSettings({ contextSize })
            )}
            {this.numberField('GPU layers', settings.gpuLayers, (gpuLayers) =>
              this.patchSettings({ gpuLayers })
            )}
            {this.numberField('Threads', settings.threads, (threads) =>
              this.patchSettings({ threads })
            )}
            {this.numberField('Batch size', settings.batchSize, (batchSize) =>
              this.patchSettings({ batchSize })
            )}
            {this.textField('Server path', settings.serverPath || '', (serverPath) =>
              this.patchSettings({ serverPath })
            )}
            {this.textField('Extra args', settings.extraArgs || '', (extraArgs) =>
              this.patchSettings({ extraArgs })
            )}
          </div>
          <div className="ai-center-actions-row">
            <button
              className="theia-button"
              disabled={this.state.busy}
              onClick={this.startServer}
            >
              Start server
            </button>
            <button
              className="theia-button secondary"
              disabled={this.state.busy}
              onClick={this.stopServer}
            >
              Stop server
            </button>
            <span className="ai-center-status">
              {this.state.llamaStatus?.running
                ? `Running at ${this.state.llamaStatus.baseUrl}`
                : 'Stopped'}
            </span>
          </div>
        </section>

        <section className="ai-center-section">
          <h3>Generation</h3>
          <div className="ai-center-grid">
            {this.numberField('Temperature', settings.temperature, (temperature) =>
              this.patchSettings({ temperature })
            )}
            {this.numberField('Top P', settings.topP, (topP) =>
              this.patchSettings({ topP })
            )}
            {this.numberField('Top K', settings.topK, (topK) =>
              this.patchSettings({ topK })
            )}
            {this.numberField(
              'Repeat penalty',
              settings.repeatPenalty,
              (repeatPenalty) => this.patchSettings({ repeatPenalty })
            )}
            {this.numberField('Max tokens', settings.maxTokens, (maxTokens) =>
              this.patchSettings({ maxTokens })
            )}
            <label className="ai-center-check">
              <input
                type="checkbox"
                checked={settings.webSearch}
                onChange={(event) =>
                  this.patchSettings({ webSearch: event.currentTarget.checked })
                }
              />
              Web search in Auto mode
            </label>
          </div>
        </section>
        <div className="ai-center-actions-row">
          <button className="theia-button" disabled={this.state.busy} onClick={this.save}>
            Save settings
          </button>
        </div>
      </>
    );
  }

  protected renderModels(settings: AiCenterSettings): React.ReactNode {
    return (
      <>
        <section className="ai-center-section">
          <h3>Local GGUF models</h3>
          <div className="ai-center-actions-row">
            <button
              className="theia-button"
              disabled={this.state.busy}
              onClick={this.scanDefaultModelRoots}
            >
              Scan PC
            </button>
            <button
              className="theia-button secondary"
              disabled={this.state.busy}
              onClick={this.scanSelectedFolder}
            >
              Scan folder
            </button>
          </div>
          <div className="ai-model-list">
            {this.state.models.map((model) => (
              <button
                key={model.path}
                className={`ai-model-row ${
                  model.path === settings.selectedModelPath ? 'selected' : ''
                }`}
                onClick={() => this.selectModel(model)}
              >
                <span>
                  <strong>{model.metadata?.name || model.name}</strong>
                  <small>{model.path}</small>
                </span>
                <span>{this.modelBadges(model).join(' / ')}</span>
              </button>
            ))}
          </div>
        </section>
      </>
    );
  }

  protected renderProviders(settings: AiCenterSettings): React.ReactNode {
    return (
      <section className="ai-center-section">
        <h3>Providers</h3>
        <p className="ai-center-hint">
          Enter a provider&apos;s API key, then click <strong>Load models</strong>{' '}
          to fetch its model list and pick the one to use. Local and VPS
          providers don&apos;t need a key.
        </p>
        <div className="ai-provider-list">
          {settings.providers.map((provider) => this.renderProviderCard(provider))}
        </div>
        <div className="ai-center-actions-row">
          <button className="theia-button" disabled={this.state.busy} onClick={this.save}>
            Save providers
          </button>
        </div>
      </section>
    );
  }

  protected renderProviderCard(provider: AiProviderProfile): React.ReactNode {
    const isLocal = provider.id === 'local' || provider.id === 'vps';
    const canLoad = isLocal || provider.id === 'nvidia' || Boolean(provider.apiKey);
    const loading = this.state.modelsBusyProvider === provider.id;
    const models = this.state.providerModels[provider.id] || [];
    const listId = `ai-models-${provider.id}`;
    const selectedModel = provider.defaultModel || '';
    return (
      <div key={provider.id} className="ai-provider-card">
        <label className="ai-center-check">
          <input
            type="checkbox"
            checked={provider.enabled}
            onChange={(event) =>
              this.patchProvider(provider.id, {
                enabled: event.currentTarget.checked,
              })
            }
          />
          {provider.label}
        </label>
        {this.textField('Endpoint', provider.baseUrl, (baseUrl) =>
          this.patchProvider(provider.id, { baseUrl })
        )}
        <label className="ai-center-field">
          <span>API key</span>
          <input
            className="theia-input"
            type="password"
            value={provider.apiKey || ''}
            onChange={(event) =>
              this.patchProvider(provider.id, { apiKey: event.currentTarget.value })
            }
            onBlur={() => {
              // Auto-load the catalog as soon as a key is entered, so the model
              // dropdown fills in without an extra click.
              if (!isLocal && provider.apiKey && !models.length && !loading) {
                this.fetchProviderModels(provider.id);
              }
            }}
          />
        </label>
        <label className="ai-center-field">
          <span>Model</span>
          <div className="ai-center-model-row">
            {models.length ? (
              <select
                className="theia-input"
                value={selectedModel}
                onChange={(event) =>
                  this.patchProvider(provider.id, {
                    defaultModel: event.currentTarget.value,
                  })
                }
              >
                {!models.some((model) => model.id === selectedModel) ? (
                  <option value={selectedModel}>{selectedModel || 'Select a model'}</option>
                ) : null}
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.label && model.label !== model.id ? `${model.label} — ${model.id}` : model.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="theia-input"
                value={selectedModel}
                list={listId}
                placeholder={
                  canLoad ? 'Load models, then pick' : 'Set the API key to load models'
                }
                onChange={(event) =>
                  this.patchProvider(provider.id, {
                    defaultModel: event.currentTarget.value,
                  })
                }
              />
            )}
            <button
              className="theia-button secondary"
              disabled={this.state.busy || loading || !canLoad}
              onClick={() => this.fetchProviderModels(provider.id)}
              title={
                canLoad
                  ? 'Fetch the full model list from this provider'
                  : 'Set the API key first'
              }
            >
              {loading ? 'Loading…' : 'Load models'}
            </button>
          </div>
          <datalist id={listId}>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label && model.label !== model.id ? model.label : ''}
              </option>
            ))}
          </datalist>
          <small className="ai-center-hint">
            {loading
              ? 'Fetching models…'
              : models.length
              ? `${models.length} models — type to filter`
              : canLoad
              ? 'Click Load models'
              : 'Set the API key to load models'}
          </small>
        </label>
        <div className="ai-provider-meta">
          {provider.openAiCompatible ? 'OpenAI-compatible' : 'Native API'}
          {provider.apiKeyEnv ? ` / ${provider.apiKeyEnv}` : ''}
        </div>
      </div>
    );
  }

  protected fetchProviderModels(providerId: AiProvider): void {
    const provider = this.state.settings?.providers.find(
      (candidate) => candidate.id === providerId
    );
    if (!provider) {
      return;
    }
    this.setState({
      modelsBusyProvider: providerId,
      status: `Fetching models from ${provider.label}...`,
    });
    void (async () => {
      try {
        const response = await this.aiService.listRemoteModels({
          provider: providerId,
          baseUrl: provider.baseUrl || undefined,
          apiKey: provider.apiKey || undefined,
        });
        this.setState({
          providerModels: {
            ...this.state.providerModels,
            [providerId]: response.models,
          },
          modelsBusyProvider: undefined,
          status: `Loaded ${response.models.length} models for ${provider.label}`,
        });
      } catch (error) {
        this.setState({
          modelsBusyProvider: undefined,
          status: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  }

  protected tabButton(tab: AiCenterTab, label: string): React.ReactNode {
    return (
      <button
        className={this.state.tab === tab ? 'active' : ''}
        onClick={() => this.setState({ tab })}
      >
        {label}
      </button>
    );
  }

  protected textField(
    label: string,
    value: string,
    onChange: (value: string) => void
  ): React.ReactNode {
    return (
      <label className="ai-center-field">
        <span>{label}</span>
        <input
          className="theia-input"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </label>
    );
  }

  protected passwordField(
    label: string,
    value: string,
    onChange: (value: string) => void
  ): React.ReactNode {
    return (
      <label className="ai-center-field">
        <span>{label}</span>
        <input
          className="theia-input"
          type="password"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </label>
    );
  }

  protected numberField(
    label: string,
    value: number,
    onChange: (value: number) => void
  ): React.ReactNode {
    return (
      <label className="ai-center-field">
        <span>{label}</span>
        <input
          className="theia-input"
          type="number"
          value={value}
          onChange={(event) => onChange(Number(event.currentTarget.value))}
        />
      </label>
    );
  }

  protected selectField(
    label: string,
    value: string,
    options: readonly { value: string; label: string }[],
    onChange: (value: string) => void
  ): React.ReactNode {
    return (
      <label className="ai-center-field">
        <span>{label}</span>
        <select value={value} onChange={(event) => onChange(event.currentTarget.value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  protected modelBadges(model: AiLocalModel): string[] {
    const metadata = model.metadata;
    return [
      metadata?.architecture,
      metadata?.quantization,
      metadata?.contextLength ? `${metadata.contextLength} ctx` : undefined,
      metadata?.thinking ? 'thinking' : undefined,
      this.formatBytes(model.sizeBytes),
    ].filter((badge): badge is string => Boolean(badge));
  }

  protected formatBytes(bytes: number): string {
    const gib = bytes / 1024 / 1024 / 1024;
    return `${gib.toFixed(gib >= 10 ? 1 : 2)} GB`;
  }

  protected applyProvider(providerId: AiProvider): void {
    const provider = this.state.settings?.providers.find(
      (candidate) => candidate.id === providerId
    );
    if (!provider) {
      return;
    }
    this.patchSettings({
      provider: provider.id,
      baseUrl: provider.baseUrl,
      model: provider.defaultModel,
      apiKey: provider.apiKey,
    });
  }

  protected selectModel(model: AiLocalModel): void {
    this.patchSettings({
      selectedModelPath: model.path,
      model: model.metadata?.name || model.name.replace(/\.gguf$/i, ''),
      provider: 'local',
      baseUrl: 'http://localhost:8080/v1',
    });
    this.setState({ status: `Selected ${model.name}` });
  }

  protected patchProvider(
    providerId: AiProvider,
    patch: Partial<AiProviderProfile>
  ): void {
    const settings = this.state.settings;
    if (!settings) {
      return;
    }
    this.patchSettings({
      providers: settings.providers.map((provider) =>
        provider.id === providerId ? { ...provider, ...patch } : provider
      ),
    });
  }

  protected patchSettings(patch: Partial<AiCenterSettings>): void {
    if (!this.state.settings) {
      return;
    }
    this.setState({ settings: { ...this.state.settings, ...patch } });
  }

  protected readonly scanDefaultModelRoots = (): void => {
    this.scanModels();
  };

  protected readonly scanSelectedFolder = async (): Promise<void> => {
    const uri = await this.fileDialogService.showOpenDialog({
      title: 'Scan folder for GGUF models',
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
    });
    if (uri) {
      this.scanModels([uri.path.fsPath()]);
    }
  };

  protected scanModels(roots?: readonly string[]): void {
    this.withBusy(async () => {
      this.setState({ status: 'Scanning for GGUF models...' });
      const response = await this.aiService.scanLocalModels({
        roots,
        maxDepth: 8,
        maxResults: 300,
      });
      this.setState({
        models: response.models,
        status: `Found ${response.models.length} GGUF model(s)`,
      });
    });
  }

  protected readonly save = (): void => {
    this.withBusy(async () => {
      const settings = this.state.settings;
      if (!settings) {
        return;
      }
      const saved = await this.aiService.saveSettings(settings);
      this.setState({ settings: saved, status: 'AI Center settings saved' });
    });
  };

  protected async load(): Promise<void> {
    await this.withBusy(async () => {
      const [settings, providers, llamaStatus] = await Promise.all([
        this.aiService.getSettings(),
        this.aiService.listProviderProfiles(),
        this.aiService.getLlamaServerStatus(),
      ]);
      this.setState({ settings, providers, llamaStatus, status: 'Ready' });
    });
  }

  readonly startServer = (): void => {
    this.withBusy(async () => {
      const settings = this.state.settings;
      if (!settings) {
        return;
      }
      if (!settings.selectedModelPath) {
        this.setState({
          tab: 'models',
          status: 'Select a GGUF model in the Models tab first.',
        });
        return;
      }
      const llamaStatus = await this.aiService.startLlamaServer({
        serverPath: settings.serverPath || undefined,
        modelPath: settings.selectedModelPath,
        port: settings.llamaPort,
        runtime: settings.serverRuntime,
        contextSize: settings.contextSize,
        gpuLayers: settings.gpuLayers,
        threads: settings.threads,
        batchSize: settings.batchSize,
        extraArgs: settings.extraArgs || undefined,
      });
      this.setState({
        llamaStatus,
        status: `Server started at ${llamaStatus.baseUrl}`,
      });
    });
  };

  readonly stopServer = (): void => {
    this.withBusy(async () => {
      const llamaStatus = await this.aiService.stopLlamaServer();
      this.setState({ llamaStatus, status: 'Server stopped' });
    });
  };

  protected async withBusy(operation: () => Promise<void>): Promise<void> {
    this.setState({ busy: true });
    try {
      await operation();
    } catch (error) {
      this.setState({
        status: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.setState({ busy: false });
    }
  }

  protected setState(state: Partial<AiCenterState>): void {
    this.state = { ...this.state, ...state };
    this.update();
  }
}
