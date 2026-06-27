import * as monaco from '@theia/monaco-editor-core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { inject, injectable } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { AiAssistantService } from '../../common/protocol/ai-assistant-service';
import { InoSelector } from '../selectors';

@injectable()
export class AiCodeCompletionContribution
  implements
    FrontendApplicationContribution,
    monaco.languages.CompletionItemProvider
{
  @inject(AiAssistantService)
  private readonly aiService: AiAssistantService;

  @inject(WorkspaceService)
  private readonly workspaceService: WorkspaceService;

  private readonly toDispose = new DisposableCollection();

  onStart(): void {
    this.toDispose.push(
      monaco.languages.registerCompletionItemProvider(InoSelector, this)
    );
  }

  onStop(): void {
    this.toDispose.dispose();
  }

  async provideCompletionItems(
    model: monaco.editor.ITextModel,
    position: monaco.Position
  ): Promise<monaco.languages.CompletionList> {
    const before = model
      .getValueInRange({
        startLineNumber: Math.max(1, position.lineNumber - 80),
        startColumn: 1,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      })
      .slice(-6000);
    const after = model
      .getValueInRange({
        startLineNumber: position.lineNumber,
        startColumn: position.column,
        endLineNumber: Math.min(model.getLineCount(), position.lineNumber + 40),
        endColumn:
          position.lineNumber + 40 > model.getLineCount()
            ? model.getLineMaxColumn(model.getLineCount())
            : model.getLineMaxColumn(position.lineNumber + 40),
      })
      .slice(0, 3000);
    if (!before.trim()) {
      return { suggestions: [] };
    }

    try {
      const settings = await this.aiService.getSettings();
      const response = await this.aiService.complete({
        provider: settings.provider,
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
        prompt: [
          'Complete the Arduino/C++ code at <cursor>.',
          'Return only the code to insert. Do not use Markdown.',
          `Before cursor:\n${before}`,
          '<cursor>',
          `After cursor:\n${after}`,
        ].join('\n\n'),
        workspaceRoot: await this.workspaceRoot(),
        activeFilePath: model.uri.path,
        activeFileContent: model.getValue().slice(0, 20000),
        temperature: settings.temperature,
        topP: settings.topP,
        topK: settings.topK,
        repeatPenalty: settings.repeatPenalty,
        maxTokens: Math.min(settings.maxTokens, 512),
      });
      const insertText = this.normalizeCompletion(response.text);
      if (!insertText) {
        return { suggestions: [] };
      }
      return {
        suggestions: [
          {
            label: 'AI Arduino completion',
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText,
            range: new monaco.Range(
              position.lineNumber,
              position.column,
              position.lineNumber,
              position.column
            ),
            detail: 'local GGUF model',
          },
        ],
      };
    } catch {
      return { suggestions: [] };
    }
  }

  private normalizeCompletion(text: string): string {
    return text
      .replace(/^```[a-zA-Z0-9_-]*\s*/, '')
      .replace(/```$/, '')
      .trim();
  }

  private async workspaceRoot(): Promise<string> {
    const roots = await this.workspaceService.roots;
    return roots[0]?.resource.path.fsPath() || '';
  }
}
