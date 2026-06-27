export const AiAssistantServicePath = '/services/ai-assistant';
export const AiAssistantService = Symbol('AiAssistantService');

export type AiProvider =
  | 'local'
  | 'vps'
  | 'nvidia';

export type AiServerRuntime = 'cpu' | 'vulkan' | 'tensor';

export interface AiAssistantRequest {
  readonly provider: AiProvider;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly model?: string;
  readonly prompt: string;
  readonly webSearch?: boolean;
  readonly temperature?: number;
  readonly topP?: number;
  readonly topK?: number;
  readonly repeatPenalty?: number;
  readonly maxTokens?: number;
  readonly workspaceRoot?: string;
  readonly activeFilePath?: string;
  readonly activeFileContent?: string;
}

export interface AiProviderProfile {
  readonly id: AiProvider;
  readonly label: string;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly apiKeyEnv?: string;
  readonly apiKey?: string;
  readonly openAiCompatible: boolean;
  readonly enabled: boolean;
}

export interface AiLocalModelMetadata {
  readonly architecture?: string;
  readonly name?: string;
  readonly contextLength?: number;
  readonly fileType?: string;
  readonly quantization?: string;
  readonly tokenizer?: string;
  readonly chatTemplate?: string;
  readonly thinking?: boolean;
  readonly raw: { readonly [key: string]: string | number | boolean };
}

export interface AiLocalModel {
  readonly path: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly modifiedTime: number;
  readonly metadata?: AiLocalModelMetadata;
}

export interface AiModelScanRequest {
  readonly roots?: readonly string[];
  readonly maxDepth?: number;
  readonly maxResults?: number;
}

export interface AiModelScanResponse {
  readonly roots: readonly string[];
  readonly models: readonly AiLocalModel[];
}

export interface AiCenterSettings {
  readonly provider: AiProvider;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly webSearch: boolean;
  readonly selectedModelPath?: string;
  readonly serverPath?: string;
  readonly serverRuntime: AiServerRuntime;
  readonly llamaPort: number;
  readonly contextSize: number;
  readonly gpuLayers: number;
  readonly threads: number;
  readonly batchSize: number;
  readonly temperature: number;
  readonly topP: number;
  readonly topK: number;
  readonly repeatPenalty: number;
  readonly maxTokens: number;
  readonly extraArgs?: string;
  readonly providers: readonly AiProviderProfile[];
}

export interface AiRemoteModelsRequest {
  readonly provider: AiProvider;
  readonly baseUrl?: string;
  readonly apiKey?: string;
}

export interface AiRemoteModel {
  readonly id: string;
  readonly label?: string;
}

export interface AiRemoteModelsResponse {
  readonly provider: AiProvider;
  readonly models: readonly AiRemoteModel[];
}

export interface AiWebSearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export interface AiAssistantResponse {
  readonly text: string;
  readonly webResults?: readonly AiWebSearchResult[];
}

export interface AiWebSearchRequest {
  readonly query: string;
  readonly limit?: number;
}

export interface AiWebSearchResponse {
  readonly query: string;
  readonly results: readonly AiWebSearchResult[];
}

export interface AiCommandRequest {
  readonly command: string;
  readonly cwd?: string;
}

export interface AiCommandResponse {
  readonly command: string;
  readonly cwd: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface LlamaServerRequest {
  readonly serverPath?: string;
  readonly modelPath: string;
  readonly port?: number;
  readonly host?: string;
  readonly extraArgs?: string;
  readonly runtime?: AiServerRuntime;
  readonly contextSize?: number;
  readonly gpuLayers?: number;
  readonly threads?: number;
  readonly batchSize?: number;
  readonly cwd?: string;
}

export interface LlamaServerStatus {
  readonly running: boolean;
  readonly baseUrl: string;
  readonly serverPath?: string;
  readonly modelPath?: string;
  readonly pid?: number;
}

export interface AiAssistantService {
  complete(request: AiAssistantRequest): Promise<AiAssistantResponse>;
  getSettings(): Promise<AiCenterSettings>;
  saveSettings(settings: AiCenterSettings): Promise<AiCenterSettings>;
  listProviderProfiles(): Promise<readonly AiProviderProfile[]>;
  listRemoteModels(
    request: AiRemoteModelsRequest
  ): Promise<AiRemoteModelsResponse>;
  scanLocalModels(request: AiModelScanRequest): Promise<AiModelScanResponse>;
  webSearch(request: AiWebSearchRequest): Promise<AiWebSearchResponse>;
  runCommand(request: AiCommandRequest): Promise<AiCommandResponse>;
  startLlamaServer(request: LlamaServerRequest): Promise<LlamaServerStatus>;
  stopLlamaServer(): Promise<LlamaServerStatus>;
  getLlamaServerStatus(): Promise<LlamaServerStatus>;
}
