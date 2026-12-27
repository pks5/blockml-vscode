import { beforeEach, describe, expect, it, vi } from "vitest";
import { SemanticTokens, Uri, createTextDocument, languages, mock } from "vscode";
import type { ExtensionContext } from "vscode";
import { activate, deactivate } from "../src/extension";

const languageClient = vi.hoisted(() => {
  const instances: Array<{
    args: unknown[];
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];
  class LanguageClient {
    readonly start = vi.fn(async () => {});
    readonly stop = vi.fn(async () => {});
    readonly initializeResult = { capabilities: {} };
    constructor(...args: unknown[]) {
      instances.push({ args, start: this.start, stop: this.stop });
    }
  }
  return { LanguageClient, instances };
});

vi.mock("vscode-languageclient/node", () => ({
  LanguageClient: languageClient.LanguageClient,
  TransportKind: { stdio: 0 },
}));

function context(): ExtensionContext {
  return {
    extensionUri: Uri.file("/extensions/blockml.blockml"),
    extensionPath: "/extensions/blockml.blockml",
    subscriptions: [],
    asAbsolutePath: (relative: string) => `/extensions/blockml.blockml/${relative}`,
  } as unknown as ExtensionContext;
}

async function semanticProvider() {
  await vi.waitFor(() =>
    expect(languages.registerDocumentSemanticTokensProvider).toHaveBeenCalled(),
  );
  const [, provider, legend] = languages.registerDocumentSemanticTokensProvider.mock
    .calls[0] as unknown as [unknown, any, { tokenTypes: string[] }];
  return { provider, legend };
}

/** Decodes LSP relative tokens into [line, character, length, type] tuples. */
function decode(data: ArrayLike<number>): number[][] {
  const tokens: number[][] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i < data.length; i += 5) {
    line += data[i]!;
    character = data[i]! === 0 ? character + data[i + 1]! : data[i + 1]!;
    tokens.push([line, character, data[i + 2]!, data[i + 3]!]);
  }
  return tokens;
}

const DOCUMENT = [
  '<block xmlns="http://blockml.org/bml" xmlns:core="org.blockml.bml.core">',
  "  <type>Gear</type>",
  "  <baseType>core:Block</baseType>",
  "  <title>Gear</title>",
  "  <documentation>A gear</documentation>",
  "</block>",
].join("\n");

describe("extension", () => {
  beforeEach(() => {
    mock.reset();
    languageClient.instances.length = 0;
  });

  it("starts the language server and returns the add-on API", async () => {
    const ctx = context();

    const api = activate(ctx);

    expect(api.apiVersion).toBe(1);
    expect(typeof api.registerPreviewProvider).toBe("function");
    expect(languageClient.instances).toHaveLength(1);
    const [id, , serverOptions] = languageClient.instances[0]!.args as [string, string, any];
    expect(id).toBe("blockml.bml");
    expect(serverOptions.run.args).toEqual([
      "/extensions/blockml.blockml/node_modules/@blockml/lsp/dist/server.js",
    ]);
    expect(languageClient.instances[0]!.start).toHaveBeenCalled();
    expect(ctx.subscriptions.length).toBeGreaterThan(0);
    expect(mock.command("blockml.init")).toBeTypeOf("function");
    expect(mock.command("blockml.update")).toBeTypeOf("function");
    expect(mock.command("blockml.validate")).toBeTypeOf("function");

    await deactivate();
    expect(languageClient.instances[0]!.stop).toHaveBeenCalled();
  });

  it("does not start the language server when disabled", async () => {
    mock.setConfiguration("blockml.bml.enableLanguageServer", false);

    const api = activate(context());

    expect(languageClient.instances).toHaveLength(0);
    expect(await api.getBlockInfo(Uri.file("/a.bml"))).toBeUndefined();
  });

  describe("semantic highlighting", () => {
    it("classifies BML with the @blockml/lsp legend", async () => {
      activate(context());
      const { provider, legend } = await semanticProvider();

      const tokens = await provider.provideDocumentSemanticTokens(
        createTextDocument(Uri.file("/Gear.bml"), DOCUMENT),
      );

      expect(tokens).toBeInstanceOf(SemanticTokens);
      const types = decode(tokens.data).map(([, , , type]) => legend.tokenTypes[type!]);
      expect(types).toContain("root");
      expect(types).toContain("blockDeclaration");
    });

    it("never colors domain member names like title as facets", async () => {
      activate(context());
      const { provider, legend } = await semanticProvider();

      const tokens = await provider.provideDocumentSemanticTokens(
        createTextDocument(Uri.file("/Gear.bml"), DOCUMENT),
      );

      const title = decode(tokens.data).find(([line, character]) => line === 3 && character === 3);
      expect(legend.tokenTypes[title![3]!]).not.toMatch(/Facet$/);
      const documentation = decode(tokens.data).find(
        ([line, character]) => line === 4 && character === 3,
      );
      expect(legend.tokenTypes[documentation![3]!]).toBe("blockFacet");
    });

    it("returns no tokens when disabled and notifies on setting changes", async () => {
      activate(context());
      const { provider } = await semanticProvider();
      const changed = vi.fn();
      provider.onDidChangeSemanticTokens(changed);

      mock.setConfiguration("blockml.bml.enableSemanticHighlighting", false);

      expect(changed).toHaveBeenCalledTimes(1);
      expect(
        await provider.provideDocumentSemanticTokens(createTextDocument(Uri.file("/Gear.bml"), DOCUMENT)),
      ).toBeUndefined();
    });

    it("serves language client semantic token requests locally", async () => {
      activate(context());
      const [, , , clientOptions] = languageClient.instances[0]!.args as [unknown, unknown, unknown, any];
      const next = vi.fn();

      const tokens = await clientOptions.middleware.provideDocumentSemanticTokens(
        createTextDocument(Uri.file("/Gear.bml"), DOCUMENT),
        {},
        next,
      );

      expect(tokens).toBeInstanceOf(SemanticTokens);
      expect(next).not.toHaveBeenCalled();
    });
  });
});
