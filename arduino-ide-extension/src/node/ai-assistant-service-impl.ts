import fetch from 'node-fetch';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { injectable } from '@theia/core/shared/inversify';
import {
  AiCenterSettings,
  AiAssistantRequest,
  AiAssistantResponse,
  AiAssistantService,
  AiCommandRequest,
  AiCommandResponse,
  AiLocalModel,
  AiLocalModelMetadata,
  AiModelScanRequest,
  AiModelScanResponse,
  AiProvider,
  AiProviderProfile,
  AiRemoteModel,
  AiRemoteModelsRequest,
  AiRemoteModelsResponse,
  AiWebSearchRequest,
  AiWebSearchResponse,
  AiWebSearchResult,
  LlamaServerRequest,
  LlamaServerStatus,
} from '../common/protocol/ai-assistant-service';

@injectable()
export class AiAssistantServiceImpl implements AiAssistantService {
  private llamaServer?: ChildProcessWithoutNullStreams;
  private settings: AiCenterSettings = this.loadSettings();
  private llamaServerStatus: LlamaServerStatus = {
    running: false,
    baseUrl: 'http://localhost:8080/v1',
  };

  async complete(request: AiAssistantRequest): Promise<AiAssistantResponse> {
    const provider = request.provider;
    const model = request.model || this.defaultModel(provider);
    const baseUrl = this.normalizeBaseUrl(
      request.baseUrl || this.defaultBaseUrl(provider)
    );
    const apiKey = request.apiKey || this.envApiKey(provider);
    const webResults = request.webSearch
      ? await this.searchArduinoWeb(request.prompt, 5)
      : [];
    const messages = this.messages(request, webResults);

    const response = await this.completeOpenAiCompatible({
      apiKey,
      baseUrl,
      messages,
      model,
      requiresAuth: provider === 'nvidia',
      request,
    });
    return { ...response, webResults };
  }

  async getSettings(): Promise<AiCenterSettings> {
    return this.settings;
  }

  async saveSettings(settings: AiCenterSettings): Promise<AiCenterSettings> {
    this.settings = {
      ...settings,
      provider: this.normalizeProviderId(settings.provider),
      baseUrl: this.normalizeBaseUrl(settings.baseUrl),
      providers: settings.providers.length
        ? settings.providers.map((provider) => ({
            ...provider,
            baseUrl: this.normalizeBaseUrl(provider.baseUrl),
          }))
        : this.defaultProviderProfiles(),
    };
    this.persistSettings(this.settings);
    return this.settings;
  }

  async listProviderProfiles(): Promise<readonly AiProviderProfile[]> {
    return this.defaultProviderProfiles();
  }

  async listRemoteModels(
    request: AiRemoteModelsRequest
  ): Promise<AiRemoteModelsResponse> {
    const provider = request.provider;
    const baseUrl = this.normalizeBaseUrl(
      request.baseUrl || this.defaultBaseUrl(provider)
    );
    const apiKey = request.apiKey || this.envApiKey(provider);
    const requiresAuth = provider === 'nvidia';
    if (requiresAuth && !apiKey) {
      throw new Error(
        'Missing API key. Enter one in the AI console or set the provider environment variable before fetching models.'
      );
    }
    const headers: { [key: string]: string } = {
      accept: 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    };
    const models = await this.fetchRemoteModelsPage(`${baseUrl}/models`, headers, provider);
    return { provider, models };
  }

  private async fetchRemoteModelsPage(
    url: string,
    headers: { [key: string]: string },
    provider: AiProvider
  ): Promise<readonly AiRemoteModel[]> {
    const response = await fetch(url, { headers });
    const raw = await response.text();
    const json = this.tryParseJson(raw);
    if (!response.ok) {
      throw new Error(this.requestError('Model list', response, json, url));
    }
    const models = this.parseRemoteModels(json);
    if (provider !== 'nvidia') {
      return models;
    }
    // NVIDIA's catalog is sometimes exposed as a single page of models, but
    // keep a tiny pagination hook so a future response with a `next` cursor can
    // still flow through without another refactor.
    const payload = json as {
      next?: string;
      links?: { next?: string };
      has_more?: boolean;
      data?: unknown[];
    };
    const next = payload?.next || payload?.links?.next;
    if (!next || payload?.has_more === false) {
      return models;
    }
    const absoluteNext = next.startsWith('http') ? next : new URL(next, url).toString();
    const nextModels = await this.fetchRemoteModelsPage(absoluteNext, headers, provider);
    return this.mergeModelLists(models, nextModels);
  }

  private parseRemoteModels(json: unknown): readonly AiRemoteModel[] {
    const payload = json as {
      data?: unknown[];
      models?: unknown[];
      object?: string;
    };
    const entries = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
      ? payload.models
      : [];
    const seen = new Set<string>();
    const models: AiRemoteModel[] = [];
    for (const entry of entries) {
      const item = entry as {
        id?: string;
        name?: string;
        model?: string;
        slug?: string;
        display_name?: string;
        title?: string;
        label?: string;
      };
      const id = item.id || item.name || item.model || item.slug;
      if (!id || seen.has(id)) {
        continue;
      }
      seen.add(id);
      models.push({
        id,
        label: item.display_name || item.title || item.label || item.name || id,
      });
    }
    return models.sort((left, right) =>
      left.id.localeCompare(right.id, undefined, { sensitivity: 'base' })
    );
  }

  private mergeModelLists(
    left: readonly AiRemoteModel[],
    right: readonly AiRemoteModel[]
  ): readonly AiRemoteModel[] {
    const seen = new Set<string>();
    const merged: AiRemoteModel[] = [];
    for (const model of [...left, ...right]) {
      if (seen.has(model.id)) {
        continue;
      }
      seen.add(model.id);
      merged.push(model);
    }
    return merged.sort((a, b) =>
      a.id.localeCompare(b.id, undefined, { sensitivity: 'base' })
    );
  }

  async scanLocalModels(
    request: AiModelScanRequest
  ): Promise<AiModelScanResponse> {
    const roots = this.modelScanRoots(request.roots);
    const models: AiLocalModel[] = [];
    const maxResults = request.maxResults || 200;
    for (const root of roots) {
      this.findGgufModels(
        root,
        request.maxDepth ?? 6,
        models,
        maxResults
      );
      if (models.length >= maxResults) {
        break;
      }
    }
    return {
      roots,
      models: models.sort((left, right) => right.modifiedTime - left.modifiedTime),
    };
  }

  async webSearch(request: AiWebSearchRequest): Promise<AiWebSearchResponse> {
    const query = request.query.trim();
    if (!query) {
      throw new Error('Search query is empty.');
    }
    const results = await this.searchArduinoWeb(query, request.limit || 6);
    return { query, results };
  }

  async runCommand(request: AiCommandRequest): Promise<AiCommandResponse> {
    const cwd = request.cwd || process.cwd();
    const command = request.command.trim();
    if (!command) {
      throw new Error('Command is empty.');
    }
    if (this.isBlockedCommand(command)) {
      throw new Error(
        'Command blocked. Run destructive system commands manually outside the AI console.'
      );
    }
    return this.spawnShellCommand(command, cwd);
  }

  async startLlamaServer(
    request: LlamaServerRequest
  ): Promise<LlamaServerStatus> {
    if (this.llamaServer && !this.llamaServer.killed) {
      return this.llamaServerStatus;
    }
    const host = request.host || 'localhost';
    const port = request.port || 8080;
    const serverPath = request.serverPath || this.defaultLlamaServerPath();
    const args = [
      '-m',
      request.modelPath,
      '--host',
      host,
      '--port',
      String(port),
      ...this.llamaRuntimeArgs(request),
      ...this.splitArgs(request.extraArgs),
    ];
    this.llamaServer = spawn(serverPath, args, {
      cwd: request.cwd || process.cwd(),
      windowsHide: true,
    });
    this.llamaServerStatus = {
      running: true,
      baseUrl: `http://${host}:${port}/v1`,
      serverPath,
      modelPath: request.modelPath,
      pid: this.llamaServer.pid,
    };
    this.llamaServer.on('exit', () => {
      this.llamaServer = undefined;
      this.llamaServerStatus = {
        ...this.llamaServerStatus,
        running: false,
        pid: undefined,
      };
    });
    this.llamaServer.on('error', () => {
      this.llamaServer = undefined;
      this.llamaServerStatus = {
        ...this.llamaServerStatus,
        running: false,
        pid: undefined,
      };
    });
    return this.llamaServerStatus;
  }

  async stopLlamaServer(): Promise<LlamaServerStatus> {
    if (this.llamaServer && !this.llamaServer.killed) {
      this.llamaServer.kill();
    }
    this.llamaServer = undefined;
    this.llamaServerStatus = {
      ...this.llamaServerStatus,
      running: false,
      pid: undefined,
    };
    return this.llamaServerStatus;
  }

  async getLlamaServerStatus(): Promise<LlamaServerStatus> {
    return this.llamaServerStatus;
  }

  private async completeOpenAiCompatible({
    apiKey,
    baseUrl,
    messages,
    model,
    requiresAuth,
    request,
  }: {
    apiKey?: string;
    baseUrl: string;
    messages: { role: string; content: string }[];
    model: string;
    requiresAuth: boolean;
    request: AiAssistantRequest;
  }): Promise<AiAssistantResponse> {
    if (requiresAuth && !apiKey) {
      throw new Error('Missing API key. Enter one in the AI console or set the provider environment variable.');
    }
    const streamUrl = `${baseUrl}/chat/completions`;
    const streamBody: Record<string, unknown> = {
      model,
      messages,
      temperature: request.temperature ?? this.settings.temperature,
      top_p: request.topP ?? this.settings.topP,
      max_tokens: request.maxTokens ?? this.settings.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (request.topK != null && request.topK > 0) {
      streamBody.top_k = request.topK;
    }
    if (request.repeatPenalty != null && request.repeatPenalty > 0) {
      streamBody.repeat_penalty = request.repeatPenalty;
    }
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
    };
    if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(streamUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(streamBody),
      });
    } catch (networkError) {
      throw new Error(
        `Network error reaching ${streamUrl}: ${networkError instanceof Error ? networkError.message : String(networkError)}`
      );
    }
    if (!response.ok) {
      const errorRaw = await response.text();
      const errorJson = this.tryParseJson(errorRaw);
      throw new Error(
        this.requestError('Chat completion', response, errorJson, streamUrl, model)
      );
    }
    const text = await this.consumeSseStream(response);
    if (!text) {
      throw new Error('Empty response from provider — the model may be overloaded. Try again or switch models.');
    }
    return { text };
  }

  private async consumeSseStream(
    response: Awaited<ReturnType<typeof fetch>>
  ): Promise<string> {
    const body = response.body;
    if (!body) {
      return this.parseSseFallback(await response.text());
    }
    let content = '';
    let buffer = '';
    const decoder = new StringDecoder('utf8');
    const iterable = body as unknown as AsyncIterable<Buffer>;
    for await (const chunk of iterable) {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer);
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const delta = this.extractSseDelta(line);
        if (delta) {
          content += delta;
        }
      }
    }
    const tail = decoder.end();
    if (tail) {
      buffer += tail;
    }
    for (const line of buffer.split('\n')) {
      const delta = this.extractSseDelta(line);
      if (delta) {
        content += delta;
      }
    }
    return content;
  }

  private parseSseFallback(raw: string): string {
    let content = '';
    for (const line of raw.split('\n')) {
      const delta = this.extractSseDelta(line);
      if (delta) {
        content += delta;
      }
    }
    return content;
  }

  private extractSseDelta(line: string): string | undefined {
    const trimmed = line.trim();
    if (!trimmed || trimmed === ':' || trimmed === 'data: [DONE]' || !trimmed.startsWith('data: ')) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(trimmed.slice(6)) as {
        choices?: { delta?: { content?: string } }[];
      };
      return parsed?.choices?.[0]?.delta?.content;
    } catch {
      return undefined;
    }
  }

  private messages(
    request: AiAssistantRequest,
    webResults: readonly AiWebSearchResult[]
  ): { role: string; content: string }[] {
    const context = [
      request.workspaceRoot ? `Workspace: ${request.workspaceRoot}` : undefined,
      request.activeFilePath ? `Active file: ${request.activeFilePath}` : undefined,
      request.activeFileContent
        ? `Active file content:\n\`\`\`\n${request.activeFileContent.slice(0, 20000)}\n\`\`\``
        : undefined,
      webResults.length
        ? `Web search results:\n${webResults
            .map(
              (result, index) =>
                `${index + 1}. ${result.title}\n${result.url}\n${result.snippet}`
            )
            .join('\n\n')}`
        : undefined,
    ]
      .filter(Boolean)
      .join('\n\n');
    return [
      {
        role: 'system',
        content:
          [
            'You are an Arduino IDE coding assistant for embedded electronics.',
            'Focus on Arduino sketches, C/C++, ESP32/ESP8266, AVR, ARM boards, sensors, actuators, serial debugging, wiring, libraries, board packages, compile errors, and safe bench-testing steps.',
            'When asked for code, produce complete sketches or focused patches with pin assumptions called out clearly.',
            'Prefer official Arduino docs, library docs, datasheets, and reputable electronics references when web results are provided.',
            'Be precise, prefer small safe changes, and include install commands only when needed.',
            'When suggesting commands, put them in fenced code blocks or prefix them with "$". Do not claim you executed commands.',
            'Warn about voltage, current, polarity, level shifting, and shared-ground issues when relevant.',
          ].join(' '),
      },
      {
        role: 'user',
        content: context ? `${context}\n\nUser request:\n${request.prompt}` : request.prompt,
      },
    ];
  }

  private defaultBaseUrl(provider: AiProvider): string {
    switch (provider) {
      case 'local':
        return 'http://localhost:8080/v1';
      case 'vps':
        return '';
      case 'nvidia':
        return 'https://integrate.api.nvidia.com/v1';
      default:
        return 'http://localhost:8080/v1';
    }
  }

  private defaultModel(provider: AiProvider): string {
    switch (provider) {
      case 'local':
      case 'vps':
        return 'local';
      case 'nvidia':
        return 'z-ai/glm-5.1';
      default:
        return 'local-model';
    }
  }

  private envApiKey(provider: AiProvider): string | undefined {
    switch (provider) {
      case 'nvidia':
        return process.env.NVIDIA_API_KEY || process.env.NGC_API_KEY;
      default:
        return undefined;
    }
  }

  private normalizeBaseUrl(baseUrl: string): string {
    if (!baseUrl) {
      return baseUrl;
    }
    try {
      const parsed = new URL(baseUrl);
      if (parsed.hostname.startsWith('127.')) {
        parsed.hostname = 'localhost';
      }
      return parsed.toString().replace(/\/+$/, '');
    } catch {
      return baseUrl
        .replace(/^https?:\/\/127(?:\.\d{1,3}){3}/i, (match) =>
          match.startsWith('https://') ? 'https://localhost' : 'http://localhost'
        )
        .replace(/\/+$/, '');
    }
  }

  private defaultLlamaServerPath(): string {
    return process.platform === 'win32'
      ? 'llama\\llama-server.exe'
      : 'llama/llama-server';
  }

  private splitArgs(args?: string): string[] {
    if (!args) {
      return [];
    }
    const matches = args.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    return matches.map((arg) => arg.replace(/^"|"$/g, ''));
  }

  private defaultSettings(): AiCenterSettings {
    return {
      provider: 'local',
      baseUrl: 'http://localhost:8080/v1',
      model: 'local',
      webSearch: true,
      serverRuntime: 'cpu',
      llamaPort: 8080,
      contextSize: 4096,
      gpuLayers: 0,
      threads: 0,
      batchSize: 512,
      temperature: 0.2,
      topP: 0.95,
      topK: 40,
      repeatPenalty: 1.1,
      maxTokens: 4096,
      serverPath: this.defaultLlamaServerPath(),
      providers: this.defaultProviderProfiles(),
    };
  }

  private loadSettings(): AiCenterSettings {
    const defaults = this.defaultSettings();
    try {
      if (!existsSync(this.settingsPath())) {
        return defaults;
      }
      const saved = JSON.parse(readFileSync(this.settingsPath(), 'utf8')) as Partial<AiCenterSettings>;
      return {
        ...defaults,
        ...saved,
        baseUrl: this.normalizeBaseUrl(saved.baseUrl || defaults.baseUrl),
        provider: this.normalizeProviderId(saved.provider || defaults.provider),
        providers: this.mergeProviderProfiles(saved.providers),
      };
    } catch {
      return defaults;
    }
  }

  private persistSettings(settings: AiCenterSettings): void {
    const path = this.settingsPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(settings, undefined, 2), 'utf8');
  }

  private settingsPath(): string {
    return join(homedir(), '.arduino-ide-ai', 'ai-center.json');
  }

  private mergeProviderProfiles(
    saved?: readonly AiProviderProfile[]
  ): readonly AiProviderProfile[] {
    const savedById = new Map(saved?.map((provider) => [provider.id, provider]));
    return this.defaultProviderProfiles().map((provider) => ({
      ...provider,
      ...savedById.get(provider.id),
      baseUrl: this.normalizeBaseUrl(
        savedById.get(provider.id)?.baseUrl || provider.baseUrl
      ),
    }));
  }

  private defaultProviderProfiles(): readonly AiProviderProfile[] {
    const providers: AiProvider[] = [
      'local',
      'vps',
      'nvidia',
    ];
    return providers.map((id) => ({
      id,
      label: this.providerLabel(id),
      baseUrl: this.defaultBaseUrl(id),
      defaultModel: this.defaultModel(id),
      apiKeyEnv: this.providerApiKeyEnv(id),
      openAiCompatible: true,
      enabled: true,
    }));
  }

  private providerLabel(provider: AiProvider): string {
    switch (provider) {
      case 'local':
        return 'Local llama-server';
      case 'vps':
        return 'VPS llama-server';
      case 'nvidia':
        return 'NVIDIA NIM';
      default:
        return 'Local llama-server';
    }
  }

  private providerApiKeyEnv(provider: AiProvider): string | undefined {
    switch (provider) {
      case 'nvidia':
        return 'NVIDIA_API_KEY';
      default:
        return undefined;
    }
  }

  private normalizeProviderId(provider?: string): AiProvider {
    switch (provider) {
      case 'local':
      case 'llama.cpp':
        return 'local';
      case 'vps':
      case 'ollama':
        return 'vps';
      case 'nvidia':
        return 'nvidia';
      default:
        return 'local';
    }
  }

  private llamaRuntimeArgs(request: LlamaServerRequest): string[] {
    const args: string[] = [];
    const contextSize = request.contextSize ?? this.settings.contextSize;
    const threads = request.threads ?? this.settings.threads;
    const batchSize = request.batchSize ?? this.settings.batchSize;
    const gpuLayers = request.gpuLayers ?? this.settings.gpuLayers;
    const runtime = request.runtime ?? this.settings.serverRuntime;
    args.push('--ctx-size', String(contextSize), '--batch-size', String(batchSize));
    if (threads > 0) {
      args.push('--threads', String(threads));
    }
    if (runtime === 'cpu') {
      args.push('--n-gpu-layers', '0');
    } else {
      args.push('--n-gpu-layers', String(gpuLayers > 0 ? gpuLayers : 999));
    }
    if (runtime === 'tensor') {
      args.push('--flash-attn');
    }
    return args;
  }

  private modelScanRoots(roots?: readonly string[]): string[] {
    if (roots?.length) {
      return roots.map((root) => resolve(root));
    }
    const home = homedir();
    return [
      resolve(process.cwd(), 'models'),
      resolve(process.cwd(), 'llama'),
      join(home, 'models'),
      join(home, 'Downloads'),
      join(home, 'Desktop'),
      join(home, 'OneDrive', 'Bureau'),
      join(home, 'OneDrive', 'Desktop'),
    ].filter((root, index, all) => existsSync(root) && all.indexOf(root) === index);
  }

  private findGgufModels(
    root: string,
    depth: number,
    models: AiLocalModel[],
    maxResults: number
  ): void {
    if (models.length >= maxResults || depth < 0 || !existsSync(root)) {
      return;
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(root);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (models.length >= maxResults) {
        return;
      }
      const fullPath = join(root, entry);
      let stats;
      try {
        stats = statSync(fullPath);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        if (!this.shouldSkipModelDir(fullPath)) {
          this.findGgufModels(fullPath, depth - 1, models, maxResults);
        }
      } else if (stats.isFile() && extname(entry).toLowerCase() === '.gguf') {
        models.push({
          path: fullPath,
          name: basename(fullPath),
          sizeBytes: stats.size,
          modifiedTime: stats.mtimeMs,
          metadata: this.readGgufMetadata(fullPath),
        });
      }
    }
  }

  private shouldSkipModelDir(path: string): boolean {
    const name = basename(path).toLowerCase();
    return [
      '.git',
      '.vs',
      'node_modules',
      'appdata',
      'windows',
      'program files',
      'program files (x86)',
    ].includes(name);
  }

  private readGgufMetadata(modelPath: string): AiLocalModelMetadata | undefined {
    try {
      const buffer = readFileSync(modelPath).subarray(0, 4 * 1024 * 1024);
      const reader = new GgufMetadataReader(buffer);
      return reader.read();
    } catch {
      return {
        raw: {
          folder: dirname(modelPath),
        },
      };
    }
  }

  private errorMessage(json: unknown, fallback: string): string {
    const candidate = json as {
      error?: { message?: string } | string;
      message?: string;
      detail?: string;
    };
    const error =
      typeof candidate?.error === 'string'
        ? candidate.error
        : candidate?.error?.message;
    return error || candidate?.message || candidate?.detail || fallback;
  }

  private tryParseJson(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  private requestError(
    label: string,
    response: { status: number; statusText: string },
    json: unknown,
    url: string,
    model?: string
  ): string {
    // Only surface the provider's parsed error message; never dump the raw
    // response body (it can contain account ids and other noise).
    const body = this.errorMessage(json, '');
    const parts = [
      `${label} failed: ${response.status} ${response.statusText}`,
      model ? `model "${model}"` : undefined,
      `endpoint ${url}`,
    ].filter(Boolean);
    let message = parts.join(' — ');
    if (body) {
      message += `\n${body}`;
    }
    if (response.status === 404) {
      message +=
        '\nThe model was not found for your account. Open AI Center > Providers, click "Load models" on this provider, and pick a model from the list.';
    }
    return message;
  }

  private async searchArduinoWeb(
    query: string,
    limit: number
  ): Promise<AiWebSearchResult[]> {
    const scopedQuery = `${query} Arduino electronics sensor code libraries`;
    const response = await fetch(
      `https://duckduckgo.com/html/?q=${encodeURIComponent(scopedQuery)}`,
      {
        headers: {
          'user-agent':
            'Mozilla/5.0 ArduinoIDE-AI/1.0 (+https://github.com/arduino/arduino-ide)',
        },
      }
    );
    if (!response.ok) {
      throw new Error(`Web search failed: ${response.statusText}`);
    }
    const document = new JSDOM(await response.text()).window.document;
    return Array.from(document.querySelectorAll('.result'))
      .map((element) => {
        const link = element.querySelector<HTMLAnchorElement>('.result__a');
        const snippet = element.querySelector<HTMLElement>('.result__snippet');
        const href = link?.getAttribute('href');
        if (!link?.textContent || !href) {
          return undefined;
        }
        return {
          title: this.normalizeText(link.textContent),
          url: this.decodeDuckDuckGoUrl(href),
          snippet: this.normalizeText(snippet?.textContent || ''),
        };
      })
      .filter((result): result is AiWebSearchResult => Boolean(result))
      .slice(0, limit);
  }

  private decodeDuckDuckGoUrl(url: string): string {
    try {
      const parsed = new URL(url, 'https://duckduckgo.com');
      const encoded = parsed.searchParams.get('uddg');
      return encoded ? decodeURIComponent(encoded) : url;
    } catch {
      return url;
    }
  }

  private normalizeText(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
  }

  private isBlockedCommand(command: string): boolean {
    const normalized = command.toLowerCase();
    return [
      'rm -rf',
      'rmdir /s',
      'del /s',
      'format ',
      'shutdown',
      'restart-computer',
      'stop-computer',
      'invoke-expression',
      'iex ',
    ].some((blocked) => normalized.includes(blocked));
  }

  private spawnShellCommand(command: string, cwd: string): Promise<AiCommandResponse> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.on('error', reject);
      child.on('close', (exitCode) =>
        resolve({
          command,
          cwd,
          exitCode,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        })
      );
    });
  }
}

class GgufMetadataReader {
  private offset = 0;

  constructor(private readonly buffer: Buffer) {}

  read(): AiLocalModelMetadata {
    const magic = this.readAscii(4);
    if (magic !== 'GGUF') {
      throw new Error('Not a GGUF file.');
    }
    this.skip(4); // version
    this.skip(8); // tensor count
    const metadataCount = Number(this.readU64());
    const raw: { [key: string]: string | number | boolean } = {};
    for (let index = 0; index < metadataCount && this.offset < this.buffer.length; index++) {
      const key = this.readString();
      const value = this.readValue();
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        raw[key] = value;
      }
    }
    const chatTemplate = this.stringValue(raw, 'tokenizer.chat_template');
    const architecture = this.stringValue(raw, 'general.architecture');
    const name = this.stringValue(raw, 'general.name');
    return {
      architecture,
      name,
      contextLength: this.contextLength(raw, architecture),
      fileType: this.fileType(raw),
      quantization: this.quantization(raw),
      tokenizer: this.stringValue(raw, 'tokenizer.ggml.model'),
      chatTemplate,
      thinking: this.hasThinkingMetadata(raw, chatTemplate, name),
      raw,
    };
  }

  private readValue(): string | number | boolean | undefined {
    const type = this.readU32();
    switch (type) {
      case 0:
        return this.readU8();
      case 1:
        return this.readI8();
      case 2:
        return this.readU16();
      case 3:
        return this.readI16();
      case 4:
        return this.readU32();
      case 5:
        return this.readI32();
      case 6:
        return this.readF32();
      case 7:
        return Boolean(this.readU8());
      case 8:
        return this.readString();
      case 9:
        this.skipArray();
        return undefined;
      case 10:
        return Number(this.readU64());
      case 11:
        return Number(this.readI64());
      case 12:
        return this.readF64();
      default:
        throw new Error(`Unsupported GGUF metadata type: ${type}`);
    }
  }

  private skipArray(): void {
    const type = this.readU32();
    const length = Number(this.readU64());
    for (let index = 0; index < length; index++) {
      this.skipValueOfType(type);
    }
  }

  private skipValueOfType(type: number): void {
    switch (type) {
      case 0:
      case 1:
      case 7:
        this.skip(1);
        break;
      case 2:
      case 3:
        this.skip(2);
        break;
      case 4:
      case 5:
      case 6:
        this.skip(4);
        break;
      case 8:
        this.skip(Number(this.readU64()));
        break;
      case 10:
      case 11:
      case 12:
        this.skip(8);
        break;
      default:
        throw new Error(`Unsupported GGUF array type: ${type}`);
    }
  }

  private contextLength(
    raw: { readonly [key: string]: string | number | boolean },
    architecture?: string
  ): number | undefined {
    const keys = [
      architecture ? `${architecture}.context_length` : '',
      'llama.context_length',
      'qwen2.context_length',
      'gemma.context_length',
      'general.context_length',
    ].filter(Boolean);
    for (const key of keys) {
      const value = raw[key];
      if (typeof value === 'number') {
        return value;
      }
    }
    return undefined;
  }

  private fileType(
    raw: { readonly [key: string]: string | number | boolean }
  ): string | undefined {
    const value = raw['general.file_type'];
    return typeof value === 'number' ? String(value) : undefined;
  }

  private quantization(
    raw: { readonly [key: string]: string | number | boolean }
  ): string | undefined {
    const quant = this.stringValue(raw, 'general.quantization_version');
    const fileType = this.fileType(raw);
    return quant || (fileType ? `file_type ${fileType}` : undefined);
  }

  private hasThinkingMetadata(
    raw: { readonly [key: string]: string | number | boolean },
    chatTemplate?: string,
    name?: string
  ): boolean {
    const haystack = [
      chatTemplate,
      name,
      ...Object.entries(raw)
        .filter(([key]) => key.toLowerCase().includes('think'))
        .map(([, value]) => String(value)),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return (
      haystack.includes('<think') ||
      haystack.includes('reasoning') ||
      haystack.includes('deepseek-r1') ||
      haystack.includes('qwen3')
    );
  }

  private stringValue(
    raw: { readonly [key: string]: string | number | boolean },
    key: string
  ): string | undefined {
    const value = raw[key];
    return typeof value === 'string' ? value : undefined;
  }

  private readAscii(length: number): string {
    this.ensure(length);
    const value = this.buffer.toString('ascii', this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  private readString(): string {
    const length = Number(this.readU64());
    this.ensure(length);
    const value = this.buffer.toString('utf8', this.offset, this.offset + length);
    this.offset += length;
    return value;
  }

  private readU8(): number {
    this.ensure(1);
    const value = this.buffer.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  private readI8(): number {
    this.ensure(1);
    const value = this.buffer.readInt8(this.offset);
    this.offset += 1;
    return value;
  }

  private readU16(): number {
    this.ensure(2);
    const value = this.buffer.readUInt16LE(this.offset);
    this.offset += 2;
    return value;
  }

  private readI16(): number {
    this.ensure(2);
    const value = this.buffer.readInt16LE(this.offset);
    this.offset += 2;
    return value;
  }

  private readU32(): number {
    this.ensure(4);
    const value = this.buffer.readUInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  private readI32(): number {
    this.ensure(4);
    const value = this.buffer.readInt32LE(this.offset);
    this.offset += 4;
    return value;
  }

  private readF32(): number {
    this.ensure(4);
    const value = this.buffer.readFloatLE(this.offset);
    this.offset += 4;
    return value;
  }

  private readU64(): bigint {
    this.ensure(8);
    const value = this.buffer.readBigUInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  private readI64(): bigint {
    this.ensure(8);
    const value = this.buffer.readBigInt64LE(this.offset);
    this.offset += 8;
    return value;
  }

  private readF64(): number {
    this.ensure(8);
    const value = this.buffer.readDoubleLE(this.offset);
    this.offset += 8;
    return value;
  }

  private skip(length: number): void {
    this.ensure(length);
    this.offset += length;
  }

  private ensure(length: number): void {
    if (this.offset + length > this.buffer.length) {
      throw new Error('GGUF metadata block exceeded scan buffer.');
    }
  }
}
