# Changelog

## Unreleased

- Command Palette commands **BlockML: Init Project**, **BlockML: Update Project**, and **BlockML: Validate Project** run `blockml init`, `blockml update`, and `blockml validate` of the shipped `@blockml/cli`. Init Project first asks for the reverse-domain package, for example `org.example.bml.project`, and explains that it becomes the namespace of the project's Blocks. The BlockML category keeps them distinct from **MachineBlocks: Initialize Project** and **MachineBlocks: Update Project**.

Preview for BML files and an extension point for preview add-ons.

- *Open Preview* / *Open Preview to the Side* with editor title button, context menus, and `Cmd/Ctrl+Shift+V` / `Cmd/Ctrl+K V`; the button appears only when a renderer supports the active file
- Built-in *Block Overview* renderer (base type chain, contracts, documentation, effective members; click a member to jump to its source); setting `blockml.preview.enableGenericPreview`
- `contributes.blockmlPreviews` extension point: add-ons declare renderers for base Blocks, the most specific match wins, *Select Preview Renderer* switches between matches
- Preview CSP allows `blob:` scripts so renderers can run WebAssembly engines in blob workers (OpenSCAD WebAssembly)
- Several renderers per add-on (one per family of Block types, optionally one shared script); `excludeTypes` keeps a renderer away from subtypes such as preset catalogs
- `activate()` returns an API (`getBlockInfo`, `getBlockModel`, `registerPreviewProvider`, `refreshPreviews`) so add-ons share the BlockML language server and can reload previews, for example after compiling
- `getBlockModel(uri, { includeTypeDescriptions: true })` also returns the definitions of the types the effective properties use (`typeDescriptions`, `unresolvedTypes`, `typeDescriptionsTruncated`), for example for property editors; requires `@blockml/lsp` 0.9.25
- `findTypes({ baseType, typeArgument? })` lists concrete types in the workspace corpus whose baseType chain contains `baseType`; `getBlockModel(uri, { includeResolvedPresets: true })` also returns merged preset values per aggregation. Requires a language server with `findTypes` 1 and `blockModel` 3
- *Open Preview to the Side* also in the explorer and editor tab context menus; both entries also match `.bml` files by extension
- The editor title button is re-evaluated once the language server is ready, so a BML editor open at startup shows it without switching editors
- Renderer `actions` in `blockmlPreviews` behind a generic *Preview Actions* button; delivered to `context.onAction` in the webview and `onDidRunAction` on the host provider. The button ignores the panel identifier VS Code passes as argument
- `context.saveFile` in the webview: save dialog next to the BML file for generated content such as STL or 3MF
- Host providers can add `localResourceRoots()` the preview page may load, for example an engine the add-on installs into its global storage; a changed list rebuilds the page. `prepare(model, token, preview)` receives the `PreviewHandle`, and `preview.asWebviewUri(uri)` returns the URL of such a file for the page
- Live refresh on edits (setting `blockml.preview.updateDelay`) and on `blockml/modelChanged`; previews are restored after a reload
- Requires `@blockml/lsp` 0.9.23 (`blockml/blockInfo`, `blockml/blockModel`)

Unused `xmlns:<prefix>` declarations on the document root fade / desaturate when the
prefix is not used as a QName in the file (standard LSP `unnecessary` modifier).
Requires `@blockml/lsp` that exports `SEMANTIC_TOKEN_MODIFIERS`.

TextMate fallback learns the preferred BlockML document format from core 1.2.1
(`doc:DocumentFormat`): type/name as the element tag (`<vscode:Extension>`, `<MyBlock>`),
including Sub-Blocks / embeds under `<subBlocks>` / `<embeddedBlocks>`. Legacy `<block>`
stays valid. Semantic highlighting via `@blockml/lsp` 0.9.5 already classified both forms.

Semantic highlighting via the language server.

- `@blockml/lsp` classifier runs in the extension host (`DocumentSemanticTokensProvider`) so nested files keep FrameworkRoles colors without waiting on LSP document sync
- `editor.semanticTokenColorCustomizations` paints custom token types (`type:bml`); TextMate `tokenColorCustomizations` is not enough for semantic tokens
- `contributes.semanticTokenScopes` still maps legend types onto the existing `*.bml` TextMate scopes
- Setting `blockml.bml.enableSemanticHighlighting` (default true) can turn the overlay off
- `title`, `description`, and `content` are domain member names, not framework facets — they no longer use the facet color
- TextMate grammar remains as a lexical fallback before the classifier is ready

## 0.2.0

Language server integration (diagnostics only).

- Start `@blockml/lsp` as a stdio child process via `vscode-languageclient`
- Diagnostics on open/change/close (`source: blockml`)
- Settings `blockml.bml.enableLanguageServer` and `blockml.bml.trace.server` are active
- Extension entry point (`main`), TypeScript compile pipeline, VSIX includes server dependencies

Hover, completion, semantic highlighting, and navigation remain planned for a later V2 slice.

## 0.1.0

Initial V1 marketplace release.

- `.bml` language support (file type, comments, brackets)
- Position-based TextMate syntax highlighting
- BlockML color theme (required for visible syntax coloring)
- BlockML file icons

V1 has no language server. Diagnostics, completions, hover, and navigation are planned for V2.
