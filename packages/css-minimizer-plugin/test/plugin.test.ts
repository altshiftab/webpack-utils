import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import webpack, {type Compiler, type Configuration, type Stats} from "webpack";
const {Compilation, sources} = webpack;

import CssMinimizerPlugin from "../dist/index.js";

const unminifiedCss = [
    "/* a comment */",
    ".a {",
    "    color: red;",
    "}",
    "",
    ".b   ,   .c {",
    "    margin: 0px;",
    "}",
].join("\n");

class EmitCssPlugin {
    private readonly source: sources.Source;

    constructor(source: sources.Source = new sources.RawSource(unminifiedCss)) {
        this.source = source;
    }

    apply(compiler: Compiler): void {
        compiler.hooks.thisCompilation.tap("EmitCssPlugin", compilation => {
            compilation.hooks.processAssets.tap(
                {name: "EmitCssPlugin", stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL},
                () => compilation.emitAsset("styles/test.css", this.source),
            );
        });
    }
}

function runWebpack(configuration: Configuration): Promise<Stats> {
    return new Promise((resolve, reject) => {
        webpack(configuration, (error, stats) => {
            if (error)
                return reject(error);
            if (stats!.hasErrors())
                return reject(new Error(stats!.toString({errorDetails: true})));
            resolve(stats!);
        });
    });
}

function makeConfiguration(directory: string, plugins: Configuration["plugins"]): Configuration {
    writeFileSync(join(directory, "entry.js"), "console.log('entry');");
    return {
        mode: "none",
        context: directory,
        entry: "./entry.js",
        output: {path: join(directory, "dist"), filename: "out.js"},
        devtool: false,
        plugins,
    };
}

function makeDirectory(t: {after: (fn: () => void) => void}): string {
    const directory = mkdtempSync(join(tmpdir(), "css-minimizer-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));
    return directory;
}

test("minifies css assets", async t => {
    const directory = makeDirectory(t);

    await runWebpack(makeConfiguration(directory, [new EmitCssPlugin(), new CssMinimizerPlugin()]));

    const output = readFileSync(join(directory, "dist/styles/test.css"), "utf-8");
    assert.ok(output.includes(".a{color:red}"));
    assert.ok(output.includes(".b,.c{margin:0}"));
    assert.ok(!output.includes("comment"));
});

test("leaves non-matching assets alone", async t => {
    const directory = makeDirectory(t);

    await runWebpack(makeConfiguration(
        directory,
        [new EmitCssPlugin(), new CssMinimizerPlugin({test: /\.nomatch$/})],
    ));

    const output = readFileSync(join(directory, "dist/styles/test.css"), "utf-8");
    assert.equal(output, unminifiedCss);
});

test("preserves source maps for assets that have one", async t => {
    const directory = makeDirectory(t);

    const inputMap = {
        version: 3,
        sources: ["original.css"],
        names: [],
        mappings: "AAAA",
    };
    // After the build, webpack replaces asset sources with SizeOnlySource,
    // so the map has to be captured while the compilation is still running.
    let captured: {minimized?: boolean, map: {mappings: string} | null} | undefined;
    class CaptureMapPlugin {
        apply(compiler: Compiler): void {
            compiler.hooks.thisCompilation.tap("CaptureMapPlugin", compilation => {
                compilation.hooks.processAssets.tap(
                    {name: "CaptureMapPlugin", stage: Compilation.PROCESS_ASSETS_STAGE_REPORT},
                    () => {
                        const asset = compilation.getAsset("styles/test.css");
                        if (asset)
                            captured = {minimized: asset.info.minimized as boolean | undefined, map: asset.source.map() as {mappings: string} | null};
                    },
                );
            });
        }
    }

    await runWebpack(makeConfiguration(
        directory,
        [
            new EmitCssPlugin(new sources.SourceMapSource(unminifiedCss, "styles/test.css", inputMap)),
            new CssMinimizerPlugin(),
            new CaptureMapPlugin(),
        ],
    ));

    assert.ok(captured);
    assert.equal(captured.minimized, true);
    assert.ok(captured.map);
    assert.ok(captured.map.mappings.length > 0);
});
