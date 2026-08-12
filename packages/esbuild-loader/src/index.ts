import {transform, type TransformOptions} from "esbuild";
import type {LoaderDefinitionFunction} from "webpack";

const loaderForExtension: Record<string, TransformOptions["loader"]> = {
    ts: "ts",
    mts: "ts",
    cts: "ts",
    tsx: "tsx",
    js: "js",
    mjs: "js",
    cjs: "js",
    jsx: "jsx",
};

const esbuildLoader: LoaderDefinitionFunction<TransformOptions> = function (source) {
    const callback = this.async();
    const extension = this.resourcePath.slice(this.resourcePath.lastIndexOf(".") + 1).toLowerCase();

    transform(source, {
        loader: loaderForExtension[extension] ?? "js",
        sourcemap: this.sourceMap ? "external" : false,
        sourcefile: this.resourcePath,
        ...this.getOptions(),
    }).then(
        ({code, map}) => callback(null, code, map ? JSON.parse(map) : undefined),
        error => callback(error instanceof Error ? error : new Error(String(error))),
    );
};

export default esbuildLoader;
