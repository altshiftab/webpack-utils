import {createRequire} from "node:module";
import {dirname, isAbsolute, resolve} from "node:path";

import type {AssetInfo, Compilation, Compiler, sources as webpackSources} from "webpack";

const templateRequire = createRequire(import.meta.url);

const pluginName = "HtmlPlugin";

export interface HtmlTagObject {
    tagName: string;
    voidTag: boolean;
    attributes: Partial<Record<string, string | boolean | null>>;
    innerHTML?: string;
    meta?: Record<string, unknown>;
}

export interface AssetTagsData {
    assetTags: {
        scripts: HtmlTagObject[];
        styles: HtmlTagObject[];
        meta: HtmlTagObject[];
    };
    publicPath: string;
    outputName: string;
}

export interface AssetTagGroupsData {
    headTags: HtmlTagObject[];
    bodyTags: HtmlTagObject[];
    publicPath: string;
    outputName: string;
}

type WaterfallCallback<T> = (error: Error | null, data?: T) => void;

// A minimal stand-in for tapable's AsyncSeriesWaterfallHook covering the interface
// subset used by this ecosystem, to avoid a runtime dependency.
export class AsyncSeriesWaterfallHook<T> {
    private readonly taps: ((data: T) => Promise<T>)[] = [];

    tap(name: string, fn: (data: T) => T | undefined | void): void {
        this.taps.push(async data => fn(data) ?? data);
    }

    tapAsync(name: string, fn: (data: T, callback: WaterfallCallback<T>) => void): void {
        this.taps.push(data => new Promise((resolve, reject) => {
            fn(data, (error, result) => error ? reject(error) : resolve(result ?? data));
        }));
    }

    tapPromise(name: string, fn: (data: T) => Promise<T | undefined | void>): void {
        this.taps.push(async data => (await fn(data)) ?? data);
    }

    async promise(data: T): Promise<T> {
        for (const tap of this.taps)
            data = await tap(data);
        return data;
    }
}

export interface CompilationHooks {
    alterAssetTags: AsyncSeriesWaterfallHook<AssetTagsData>;
    alterAssetTagGroups: AsyncSeriesWaterfallHook<AssetTagGroupsData>;
}

const compilationHooksMap = new WeakMap<Compilation, CompilationHooks>();

export interface Options {
    template: string;
    filename: string;
    chunks: string[];
    minify?: boolean;
}

interface ChildCompilationResult {
    templateSources: Map<string, string>;
    assets: {name: string, source: webpackSources.Source, info: AssetInfo}[];
}

interface CompilerState {
    pages: Options[];
    templates: string[];
    resultPromise?: Promise<ChildCompilationResult>;
}

const compilerStateMap = new WeakMap<Compiler, CompilerState>();

const resultVariableName = "HTML_PLUGIN_RESULT";

function compileTemplates(compilation: Compilation, templates: string[]): Promise<ChildCompilationResult> {
    const {EntryPlugin, LoaderTargetPlugin, library, node} = compilation.compiler.webpack;

    const childCompiler = compilation.createChildCompiler(
        `${pluginName}Compiler`,
        {
            filename: "__child-[name]",
            publicPath: "",
            library: {type: "var", name: resultVariableName},
            scriptType: "text/javascript",
            iife: true,
        },
        [
            new node.NodeTargetPlugin(),
            new node.NodeTemplatePlugin(),
            new LoaderTargetPlugin("node"),
            new library.EnableLibraryPlugin("var"),
        ],
    );
    childCompiler.context = compilation.compiler.context;

    const temporaryAssetNames = templates.map((template, index) => `__child-${pluginName}_${index}-${template}`);

    templates.forEach((template, index) => {
        const entryName = `${pluginName}_${index}-${template}`;
        // A bare relative path like "src/index.html" would resolve as a module request.
        const entryRequest = isAbsolute(template) || template.startsWith(".") ? template : `./${template}`;
        // The public path is provided as a global when the compiled template is evaluated.
        new EntryPlugin(
            childCompiler.context,
            "data:text/javascript,__webpack_public_path__ = __webpack_base_uri__ = htmlPluginPublicPath;",
            entryName,
        ).apply(childCompiler);
        new EntryPlugin(childCompiler.context, entryRequest, entryName).apply(childCompiler);
    });

    // Loaders may emit relative `new URL(...)` references when the template is built for node.
    childCompiler.options.module = {...childCompiler.options.module};
    childCompiler.options.module.parser = {...childCompiler.options.module.parser};
    childCompiler.options.module.parser.javascript = {
        ...childCompiler.options.module.parser.javascript,
        url: "relative",
    };

    return new Promise((resolve, reject) => {
        const extractedSources: string[] = [];

        childCompiler.hooks.thisCompilation.tap(pluginName, childCompilation => {
            childCompilation.hooks.processAssets.tap(
                {
                    name: pluginName,
                    stage: compilation.compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONS,
                },
                assets => {
                    for (const temporaryAssetName of temporaryAssetNames) {
                        if (assets[temporaryAssetName]) {
                            const source = assets[temporaryAssetName].source();
                            extractedSources.push(typeof source === "string" ? source : source.toString("utf-8"));
                            childCompilation.deleteAsset(temporaryAssetName);
                        }
                    }
                },
            );
        });

        childCompiler.runAsChild((error, entries, childCompilation) => {
            if (childCompilation && childCompilation.errors.length > 0)
                return reject(new Error(
                    `${pluginName}: template compilation failed:\n`
                    + childCompilation.errors.map(compilationError => compilationError.message).join("\n")
                ));

            if (error)
                return reject(error);

            if (!childCompilation || !entries)
                return reject(new Error(`${pluginName}: empty template compilation`));

            for (const dependency of childCompilation.fileDependencies)
                compilation.fileDependencies.add(dependency);

            const templateSources = new Map<string, string>();
            templates.forEach((template, index) => {
                const source = extractedSources[index];
                if (source === undefined)
                    return reject(new Error(`${pluginName}: no compilation result for template "${template}"`));
                templateSources.set(template, source);
            });

            resolve({
                templateSources,
                assets: childCompilation.getAssets().map(asset => ({
                    name: asset.name,
                    source: asset.source,
                    info: asset.info,
                })),
            });
        });
    });
}

function evaluateTemplate(source: string, publicPath: string, template: string, context: string): string {
    // The compiled template is the user's own build output, so it is evaluated in the
    // current realm; the library wrapper declares the result variable with `var`, which
    // stays function-scoped here.
    const templateFilename = resolve(context, template.replace(/^.+!/, "").replace(/\?.+$/, ""));
    const sandboxModule = {exports: {}};
    const result: unknown = new Function(
        "htmlPluginPublicPath",
        "require",
        "module",
        "exports",
        "__filename",
        "__dirname",
        `${source};\nreturn ${resultVariableName};`,
    )(publicPath, templateRequire, sandboxModule, sandboxModule.exports, templateFilename, dirname(templateFilename));

    const unwrapped = (
        result !== null
        && typeof result === "object"
        && (result as {__esModule?: boolean}).__esModule
        && (result as {default?: unknown}).default !== undefined
    ) ? (result as {default: unknown}).default : result;

    if (typeof unwrapped !== "string")
        throw new Error(`${pluginName}: template "${template}" did not evaluate to a string`);

    return unwrapped;
}

function serializeTag(tag: HtmlTagObject): string {
    const attributes = Object.entries(tag.attributes)
        .filter(([, value]) => value !== undefined && value !== null && value !== false)
        .map(([name, value]) => value === true ? ` ${name}` : ` ${name}="${String(value).replace(/"/g, "&quot;")}"`)
        .join("");
    return tag.voidTag
        ? `<${tag.tagName}${attributes}>`
        : `<${tag.tagName}${attributes}>${tag.innerHTML ?? ""}</${tag.tagName}>`;
}

// Collapses whitespace and strips comments, leaving pre, textarea, script and
// style contents untouched.
function minifyHtml(html: string): string {
    return html
        .split(/(<(?:pre|textarea|script|style)\b[^>]*>[\s\S]*?<\/(?:pre|textarea|script|style)>)/i)
        .map((segment, index) => index % 2 === 1 ? segment : segment
            .replace(/<!--[\s\S]*?-->/g, "")
            .replace(/\s+/g, " ")
            .replace(/> </g, "><"))
        .join("")
        .trim();
}

function insertBefore(html: string, closingTag: string, insertion: string): string {
    if (!insertion)
        return html;
    const index = html.toLowerCase().lastIndexOf(closingTag);
    return index === -1 ? html + insertion : html.slice(0, index) + insertion + html.slice(index);
}

export class HtmlPlugin {
    readonly options: Options;

    constructor(options: Options) {
        this.options = options;
    }

    static getCompilationHooks(compilation: Compilation): CompilationHooks {
        let hooks = compilationHooksMap.get(compilation);
        if (!hooks) {
            hooks = {
                alterAssetTags: new AsyncSeriesWaterfallHook<AssetTagsData>(),
                alterAssetTagGroups: new AsyncSeriesWaterfallHook<AssetTagGroupsData>(),
            };
            compilationHooksMap.set(compilation, hooks);
        }
        return hooks;
    }

    apply(compiler: Compiler): void {
        let state = compilerStateMap.get(compiler);
        if (state) {
            state.pages.push(this.options);
            if (!state.templates.includes(this.options.template))
                state.templates.push(this.options.template);
            return;
        }

        state = {pages: [this.options], templates: [this.options.template]};
        compilerStateMap.set(compiler, state);

        const {Compilation: CompilationConstructor, WebpackError, sources} = compiler.webpack;

        compiler.hooks.make.tapPromise(pluginName, async compilation => {
            state.resultPromise = compileTemplates(compilation, state.templates);
            await state.resultPromise;
        });

        compiler.hooks.thisCompilation.tap(pluginName, (compilation: Compilation) => {
            compilation.hooks.processAssets.tapPromise(
                {name: pluginName, stage: CompilationConstructor.PROCESS_ASSETS_STAGE_ADDITIONAL},
                async () => {
                    if (!state.resultPromise)
                        return;
                    // Errors surface in the html emission hook below.
                    const result = await state.resultPromise.catch(() => undefined);
                    if (!result)
                        return;

                    for (const asset of result.assets) {
                        if (!compilation.getAsset(asset.name))
                            compilation.emitAsset(asset.name, asset.source, asset.info);
                    }
                },
            );

            compilation.hooks.processAssets.tapPromise(
                {name: pluginName, stage: CompilationConstructor.PROCESS_ASSETS_STAGE_OPTIMIZE_INLINE},
                async () => {
                    if (!state.resultPromise)
                        return;
                    const result = await state.resultPromise;

                    const rawPublicPath = compilation.outputOptions.publicPath;
                    let publicPath = typeof rawPublicPath === "string" && rawPublicPath !== "auto" ? rawPublicPath : "/";
                    if (!publicPath.endsWith("/"))
                        publicPath += "/";

                    const hooks = HtmlPlugin.getCompilationHooks(compilation);

                    for (const page of state.pages) {
                        try {
                            const templateSource = result.templateSources.get(page.template);
                            if (templateSource === undefined)
                                throw new Error(`${pluginName}: no compiled template for "${page.template}"`);

                            let html = evaluateTemplate(templateSource, publicPath, page.template, compiler.context);

                            const files: string[] = [];
                            for (const chunkName of page.chunks) {
                                const entrypoint = compilation.entrypoints.get(chunkName);
                                if (!entrypoint)
                                    throw new Error(`${pluginName}: no entrypoint named "${chunkName}" (page "${page.filename}")`);
                                for (const file of entrypoint.getFiles())
                                    if (!files.includes(file))
                                        files.push(file);
                            }

                            const scripts: HtmlTagObject[] = files.filter(file => /\.[cm]?js$/i.test(file)).map(file => ({
                                tagName: "script",
                                voidTag: false,
                                meta: {plugin: pluginName},
                                attributes: {defer: true, src: publicPath + file},
                            }));
                            const styles: HtmlTagObject[] = files.filter(file => /\.css$/i.test(file)).map(file => ({
                                tagName: "link",
                                voidTag: true,
                                meta: {plugin: pluginName},
                                attributes: {rel: "stylesheet", href: publicPath + file},
                            }));

                            const {assetTags} = await hooks.alterAssetTags.promise({
                                assetTags: {scripts, styles, meta: []},
                                publicPath,
                                outputName: page.filename,
                            });

                            const {headTags, bodyTags} = await hooks.alterAssetTagGroups.promise({
                                headTags: [...assetTags.meta, ...assetTags.styles, ...assetTags.scripts],
                                bodyTags: [],
                                publicPath,
                                outputName: page.filename,
                            });

                            html = insertBefore(html, "</head>", headTags.map(serializeTag).join(""));
                            html = insertBefore(html, "</body>", bodyTags.map(serializeTag).join(""));

                            if (page.minify !== false)
                                html = minifyHtml(html);

                            compilation.emitAsset(page.filename, new sources.RawSource(html));
                        } catch (error) {
                            compilation.errors.push(new WebpackError(
                                `${pluginName}: ${error instanceof Error ? error.message : String(error)}`
                            ));
                        }
                    }
                },
            );
        });
    }
}

export default HtmlPlugin;
