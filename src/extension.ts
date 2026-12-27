import * as path from "node:path";
import {
  EventEmitter,
  SemanticTokens,
  SemanticTokensLegend,
  languages,
  window,
  workspace,
  type CancellationToken,
  type DocumentSemanticTokensProvider,
  type ExtensionContext,
  type TextDocument,
} from "vscode";
import {
  LanguageClient,
  TransportKind,
  type LanguageClientOptions,
  type ServerOptions,
} from "vscode-languageclient/node";
import type { BlockmlExtensionApi } from "./api";
import { BlockModelClient } from "./preview/blockModelClient";
import { PreviewManager } from "./preview/previewManager";
import { ProjectCommands, type RunCli } from "./projectCommands";

let client: LanguageClient | undefined;

type LspSemanticTokens = {
  SEMANTIC_TOKEN_TYPES: readonly string[];
  SEMANTIC_TOKEN_MODIFIERS?: readonly string[];
  semanticTokensFor: (text: string) => { data: number[] };
};

let lspSemantic: LspSemanticTokens | undefined;

function isSemanticHighlightingEnabled(): boolean {
  return workspace
    .getConfiguration("blockml.bml")
    .get<boolean>("enableSemanticHighlighting", true);
}

async function loadLspSemantic(): Promise<LspSemanticTokens> {
  lspSemantic ??= (await import("@blockml/lsp")) as LspSemanticTokens;
  return lspSemantic;
}

async function tokensForDocument(
  document: TextDocument,
): Promise<SemanticTokens | undefined> {
  if (!isSemanticHighlightingEnabled()) {
    return undefined;
  }
  const lsp = await loadLspSemantic();
  const result = dropNonFrameworkFacetNames(
    document.getText(),
    lsp,
    lsp.semanticTokensFor(document.getText()),
  );
  return new SemanticTokens(new Uint32Array(result.data));
}

/** @blockml/lsp 0.9.0 still lists these as facets; FrameworkRoles does not. */
const DOMAIN_MEMBER_NAMES = new Set(["title", "description", "content"]);

function dropNonFrameworkFacetNames(
  text: string,
  lsp: LspSemanticTokens,
  tokens: { data: number[] },
): { data: number[] } {
  const types = lsp.SEMANTIC_TOKEN_TYPES;
  const blockFacet = types.indexOf("blockFacet");
  const memberFacet = types.indexOf("memberFacet");
  const tag = types.indexOf("tag");
  if (blockFacet < 0 || memberFacet < 0 || tag < 0) {
    return tokens;
  }
  const lines = text.split(/\n/);
  const data = tokens.data.slice();
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    const deltaLine = data[i] ?? 0;
    const deltaStart = data[i + 1] ?? 0;
    const length = data[i + 2] ?? 0;
    const type = data[i + 3] ?? 0;
    if (deltaLine === 0) {
      character += deltaStart;
    } else {
      line += deltaLine;
      character = deltaStart;
    }
    if (type !== blockFacet && type !== memberFacet) {
      continue;
    }
    const name = lines[line]?.slice(character, character + length);
    if (name && DOMAIN_MEMBER_NAMES.has(name)) {
      data[i + 3] = tag;
    }
  }
  return { data };
}

function activateSemanticHighlighting(context: ExtensionContext): void {
  const changeEmitter = new EventEmitter<void>();
  context.subscriptions.push(changeEmitter);

  context.subscriptions.push(
    workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("blockml.bml.enableSemanticHighlighting")) {
        changeEmitter.fire();
      }
    }),
  );

  void loadLspSemantic()
    .then((lsp) => {
      const legend = new SemanticTokensLegend(
        [...lsp.SEMANTIC_TOKEN_TYPES],
        [...(lsp.SEMANTIC_TOKEN_MODIFIERS?.length ? lsp.SEMANTIC_TOKEN_MODIFIERS : ["unnecessary"])],
      );
      const provider: DocumentSemanticTokensProvider = {
        onDidChangeSemanticTokens: changeEmitter.event,
        provideDocumentSemanticTokens: (
          document: TextDocument,
          _token: CancellationToken,
        ) => tokensForDocument(document),
      };
      context.subscriptions.push(
        languages.registerDocumentSemanticTokensProvider(
          [
            { language: "bml", scheme: "file" },
            { language: "bml", scheme: "untitled" },
          ],
          provider,
          legend,
        ),
      );
      changeEmitter.fire();
    })
    .catch((error: unknown) => {
      console.error("BlockML: failed to load semantic token classifier", error);
    });
}

async function activateLanguageServer(
  context: ExtensionContext,
): Promise<LanguageClient | undefined> {
  const enableLanguageServer = workspace
    .getConfiguration("blockml.bml")
    .get<boolean>("enableLanguageServer", true);

  if (!enableLanguageServer) {
    return undefined;
  }

  const serverModule = context.asAbsolutePath(
    path.join("node_modules", "@blockml", "lsp", "dist", "server.js"),
  );

  const executableOptions = {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  };

  const serverOptions: ServerOptions = {
    run: {
      command: process.execPath,
      args: [serverModule],
      transport: TransportKind.stdio,
      options: executableOptions,
    },
    debug: {
      command: process.execPath,
      args: ["--inspect=6009", serverModule],
      transport: TransportKind.stdio,
      options: executableOptions,
    },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: "file", language: "bml" },
      { scheme: "untitled", language: "bml" },
      { scheme: "file", pattern: "**/*.bml" },
    ],
    diagnosticCollectionName: "blockml",
    middleware: {
      provideDocumentSemanticTokens: (document, _token, _next) =>
        tokensForDocument(document),
    },
  };

  client = new LanguageClient(
    "blockml.bml",
    "BlockML Language Server",
    serverOptions,
    clientOptions,
  );

  context.subscriptions.push(client);
  await client.start();
  return client;
}

export interface ActivateOptions {
  runCli?: RunCli;
}

export function activate(context: ExtensionContext, options: ActivateOptions = {}): BlockmlExtensionApi {
  const output = window.createOutputChannel("BlockML");
  context.subscriptions.push(output);
  const log = (line: string) => output.appendLine(`[${new Date().toISOString()}] ${line}`);
  const projectCommands = new ProjectCommands({
    extensionPath: context.extensionPath,
    log,
    showOutput: () => output.show(),
    runCli: options.runCli,
  });
  context.subscriptions.push(...projectCommands.register());

  activateSemanticHighlighting(context);
  const modelClient = new BlockModelClient(activateLanguageServer(context));
  const previews = new PreviewManager(context, modelClient);
  context.subscriptions.push(modelClient, previews);
  return previews.api();
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}
