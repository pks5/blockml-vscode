import { beforeEach, describe, expect, it, vi } from "vitest";
import { Uri, createTextDocument, languages, mock } from "vscode";
import type { ExtensionContext } from "vscode";
import { activate } from "../src/extension";

const TYPES = ["tag", "blockFacet", "memberFacet", "memberName"];

// Classifier of older @blockml/lsp releases that still reported title/description/content
// as facets. The extension must recolor those as tags.
vi.mock("@blockml/lsp", () => ({
  SEMANTIC_TOKEN_TYPES: TYPES,
  SEMANTIC_TOKEN_MODIFIERS: undefined,
  semanticTokensFor: (text: string) => {
    const data: number[] = [];
    let previousLine = 0;
    text.split("\n").forEach((line, index) => {
      const match = /<(\w+)/.exec(line);
      if (!match) {
        return;
      }
      const type = match[1] === "field" ? 3 : index % 2 === 0 ? 1 : 2;
      data.push(index - previousLine, match.index + 1, match[1]!.length, type, 0);
      previousLine = index;
    });
    return { data };
  },
}));

vi.mock("vscode-languageclient/node", () => ({
  LanguageClient: class {
    start = async () => {};
    stop = async () => {};
  },
  TransportKind: { stdio: 0 },
}));

describe("semantic highlighting with facet-classifying servers", () => {
  beforeEach(() => {
    mock.reset();
    mock.setConfiguration("blockml.bml.enableLanguageServer", false);
  });

  it("recolors title, description, and content facets as tags", async () => {
    activate({
      extensionUri: Uri.file("/ext"),
      subscriptions: [],
      asAbsolutePath: (p: string) => p,
    } as unknown as ExtensionContext);
    await vi.waitFor(() =>
      expect(languages.registerDocumentSemanticTokensProvider).toHaveBeenCalled(),
    );
    const [, provider, legend] = languages.registerDocumentSemanticTokensProvider.mock
      .calls[0] as unknown as [unknown, any, { tokenTypes: string[]; tokenModifiers: string[] }];
    const text = ["<title>", "<content>", "<summary>", "<description>", "<field>"].join("\n");

    const tokens = await provider.provideDocumentSemanticTokens(
      createTextDocument(Uri.file("/a.bml"), text),
    );

    const types = [...tokens.data].filter((_, i) => i % 5 === 3).map((t) => TYPES[t]);
    expect(types).toEqual(["tag", "tag", "blockFacet", "tag", "memberName"]);
    expect(legend.tokenModifiers).toEqual(["unnecessary"]);
  });
});
