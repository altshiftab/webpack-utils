import {optimize, type Config} from "svgo";
import type {Compilation, Compiler} from "webpack";

const pluginName = "SvgoMinimizerPlugin";

export interface Options {
    test?: RegExp;
    svgoConfig?: Config;
}

// svgo v4 removed removeViewBox from preset-default, so the viewBox is kept by default.
const defaultSvgoConfig: Config = {
    multipass: true,
    plugins: ["preset-default"],
};

export class SvgoMinimizerPlugin {
    private readonly test: RegExp;
    private readonly svgoConfig: Config;

    constructor(options: Options = {}) {
        this.test = options.test ?? /\.svg$/i;
        this.svgoConfig = options.svgoConfig ?? defaultSvgoConfig;
    }

    apply(compiler: Compiler): void {
        const {Compilation: CompilationConstructor, WebpackError, sources} = compiler.webpack;

        compiler.hooks.thisCompilation.tap(pluginName, (compilation: Compilation) => {
            compilation.hooks.processAssets.tap(
                {
                    name: pluginName,
                    stage: CompilationConstructor.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE,
                    additionalAssets: true,
                },
                assets => {
                    for (const assetName of Object.keys(assets)) {
                        if (!this.test.test(assetName))
                            continue;

                        const asset = compilation.getAsset(assetName);
                        if (!asset || asset.info.minimized)
                            continue;

                        const source = asset.source.source();
                        const text = typeof source === "string" ? source : source.toString("utf-8");

                        try {
                            const {data} = optimize(text, {...this.svgoConfig, path: assetName});
                            compilation.updateAsset(assetName, new sources.RawSource(data), {minimized: true});
                        } catch (error) {
                            const webpackError = new WebpackError(`${pluginName}: ${assetName}: ${error instanceof Error ? error.message : String(error)}`);
                            compilation.errors.push(webpackError);
                        }
                    }
                },
            );
        });
    }
}

export default SvgoMinimizerPlugin;
