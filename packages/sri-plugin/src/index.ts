import {createHash} from "node:crypto";
import {posix} from "node:path";

import type {Compilation, Compiler} from "webpack";

interface HtmlTagObject {
    tagName: string;
    attributes: Partial<Record<string, string | boolean | null>>;
}

const pluginName = "SubresourceIntegrityPlugin";

export type HashFunction = "sha256" | "sha384" | "sha512";

export interface Options {
    hashFunction?: HashFunction;
}

interface AssetTagsData {
    assetTags: {
        scripts: HtmlTagObject[];
        styles: HtmlTagObject[];
        meta: HtmlTagObject[];
    };
    publicPath: string;
    outputName: string;
}

interface HtmlPluginHooks {
    alterAssetTags: {
        tap(name: string, fn: (data: AssetTagsData) => AssetTagsData): void;
    };
}

// The html plugin instance in the configuration must provide the hooks: importing the html
// plugin package here could yield a second copy of the module (e.g. when the package manager
// did not deduplicate it), whose hooks the configured instance would never call. The duck-typed
// lookup works with both @altshiftab/webpack-html-plugin and html-webpack-plugin.
function getHtmlPluginHooks(compiler: Compiler, compilation: Compilation): HtmlPluginHooks | undefined {
    for (const plugin of compiler.options.plugins ?? []) {
        if (plugin == null || typeof plugin !== "object")
            continue;

        const constructor = plugin.constructor as {
            getCompilationHooks?: (compilation: Compilation) => unknown;
            getHooks?: (compilation: Compilation) => unknown;
        };
        const getHooks = constructor.getCompilationHooks ?? constructor.getHooks;
        if (typeof getHooks !== "function")
            continue;

        const hooks = getHooks.call(constructor, compilation) as Partial<HtmlPluginHooks> | null;
        if (hooks && typeof hooks.alterAssetTags?.tap === "function")
            return hooks as HtmlPluginHooks;
    }

    return undefined;
}

export class SubresourceIntegrityPlugin {
    private readonly hashFunction: HashFunction;

    constructor(options: Options = {}) {
        this.hashFunction = options.hashFunction ?? "sha384";
    }

    apply(compiler: Compiler): void {
        const {Compilation: CompilationConstructor, WebpackError} = compiler.webpack;

        compiler.hooks.thisCompilation.tap(pluginName, (compilation: Compilation) => {
            const htmlPluginHooks = getHtmlPluginHooks(compiler, compilation);
            if (!htmlPluginHooks) {
                compilation.errors.push(new WebpackError(
                    `${pluginName}: no html plugin found in the configuration; integrity attributes cannot be added`
                ));
                return;
            }

            // Asset contents are not final when html-webpack-plugin emits: webpack's
            // realContentHash step later renames assets and rewrites embedded references
            // (e.g. the sourceMappingURL comment inside a script). A digest computed here
            // would go stale, so only a placeholder naming the asset is inserted; the
            // filename rewriting conveniently keeps the placeholder pointing at the
            // renamed asset. The digest is computed at the report stage below.
            htmlPluginHooks.alterAssetTags.tap(pluginName, data => {
                const resolveAssetName = (url: string): string => {
                    let assetName: string;
                    if (data.publicPath && url.startsWith(data.publicPath))
                        assetName = url.slice(data.publicPath.length);
                    else if (url.startsWith("/"))
                        assetName = url.slice(1);
                    else
                        assetName = posix.normalize(posix.join(posix.dirname(data.outputName), url));

                    const separatorIndex = assetName.search(/[?#]/);
                    return separatorIndex === -1 ? assetName : assetName.slice(0, separatorIndex);
                };

                const addPlaceholder = (tag: HtmlTagObject, url: unknown): void => {
                    if (typeof url !== "string" || tag.attributes.integrity)
                        return;

                    tag.attributes.integrity = `@SRI:${resolveAssetName(url)}`;
                    tag.attributes.crossorigin ??= "anonymous";
                };

                for (const tag of data.assetTags.scripts)
                    if (tag.tagName === "script")
                        addPlaceholder(tag, tag.attributes.src);

                for (const tag of data.assetTags.styles)
                    if (tag.tagName === "link" && (tag.attributes.rel === "stylesheet" || tag.attributes.rel == null))
                        addPlaceholder(tag, tag.attributes.href);

                return data;
            });

            compilation.hooks.processAssets.tap(
                {name: pluginName, stage: CompilationConstructor.PROCESS_ASSETS_STAGE_REPORT},
                () => {
                    const {RawSource} = compiler.webpack.sources;

                    for (const htmlAssetName of Object.keys(compilation.assets)) {
                        if (!/\.html?$/i.test(htmlAssetName))
                            continue;

                        const source = compilation.assets[htmlAssetName].source();
                        const html = typeof source === "string" ? source : source.toString("utf-8");
                        if (!html.includes("@SRI:"))
                            continue;

                        const replaced = html.replace(
                            /integrity="@SRI:([^"]+)"|integrity=@SRI:([^\s>"']+)/g,
                            (match, quotedName: string | undefined, unquotedName: string | undefined) => {
                                const assetName = quotedName ?? unquotedName ?? "";
                                const asset = compilation.getAsset(assetName)
                                    ?? compilation.getAsset(decodeURIComponent(assetName));
                                if (!asset) {
                                    compilation.errors.push(new WebpackError(
                                        `${pluginName}: no asset found for "${assetName}" (in ${htmlAssetName}); cannot compute its integrity`
                                    ));
                                    return match;
                                }

                                const digest = createHash(this.hashFunction).update(asset.source.buffer()).digest("base64");
                                return `integrity="${this.hashFunction}-${digest}"`;
                            },
                        );
                        compilation.updateAsset(htmlAssetName, new RawSource(replaced));
                    }
                },
            );

            // Integrity is only attached to tags in HTML emitted by html-webpack-plugin. A chunk
            // loaded at runtime is fetched by the webpack runtime, which this plugin does not
            // patch, so its integrity would never be checked; fail closed instead.
            compilation.hooks.processAssets.tap(
                {name: pluginName, stage: CompilationConstructor.PROCESS_ASSETS_STAGE_REPORT},
                () => {
                    for (const chunk of compilation.chunks) {
                        if (!chunk.canBeInitial()) {
                            compilation.errors.push(new WebpackError(
                                `${pluginName}: chunk "${chunk.name ?? chunk.id}" is loaded at runtime (e.g. via dynamic import()) and would not get subresource integrity. Remove the dynamic import or drop this plugin.`
                            ));
                        }
                    }
                },
            );
        });
    }
}

export default SubresourceIntegrityPlugin;
