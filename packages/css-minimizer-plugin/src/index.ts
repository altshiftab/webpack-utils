import {transform, type TransformOptions} from "esbuild";
import type {Compilation, Compiler} from "webpack";

const pluginName = "CssMinimizerPlugin";

export interface Options {
    test?: RegExp;
    transformOptions?: TransformOptions;
}

export class CssMinimizerPlugin {
    private readonly test: RegExp;
    private readonly transformOptions: TransformOptions;

    constructor(options: Options = {}) {
        this.test = options.test ?? /\.css$/i;
        this.transformOptions = options.transformOptions ?? {};
    }

    apply(compiler: Compiler): void {
        const {Compilation: CompilationConstructor, WebpackError, sources} = compiler.webpack;

        compiler.hooks.thisCompilation.tap(pluginName, (compilation: Compilation) => {
            compilation.hooks.processAssets.tapPromise(
                {
                    name: pluginName,
                    stage: CompilationConstructor.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE,
                    additionalAssets: true,
                },
                async assets => {
                    await Promise.all(Object.keys(assets).map(async assetName => {
                        if (!this.test.test(assetName))
                            return;

                        const asset = compilation.getAsset(assetName);
                        if (!asset || asset.info.minimized)
                            return;

                        const {source, map} = asset.source.sourceAndMap();
                        const text = typeof source === "string" ? source : source.toString("utf-8");

                        try {
                            const result = await transform(text, {
                                loader: "css",
                                minify: true,
                                sourcemap: map ? "external" : false,
                                sourcefile: assetName,
                                ...this.transformOptions,
                            });

                            for (const warning of result.warnings)
                                compilation.warnings.push(new WebpackError(`${pluginName}: ${assetName}: ${warning.text}`));

                            const minimizedSource = map && result.map
                                ? new sources.SourceMapSource(result.code, assetName, JSON.parse(result.map), text, map, true)
                                : new sources.RawSource(result.code);
                            compilation.updateAsset(assetName, minimizedSource, {minimized: true});
                        } catch (error) {
                            const webpackError = new WebpackError(`${pluginName}: ${assetName}: ${error instanceof Error ? error.message : String(error)}`);
                            compilation.errors.push(webpackError);
                        }
                    }));
                },
            );
        });
    }
}

export default CssMinimizerPlugin;
