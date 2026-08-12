import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import webpack, {type Compiler, type Configuration, type Stats} from "webpack";
const {Compilation, sources} = webpack;

import SvgoMinimizerPlugin from "../dist/index.js";

const unoptimizedSvg = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<!-- a comment -->",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">',
    "    <rect width=\"10\" height=\"10\" fill=\"#ff0000\"/>",
    "</svg>",
].join("\n");

class EmitSvgPlugin {
    apply(compiler: Compiler): void {
        compiler.hooks.thisCompilation.tap("EmitSvgPlugin", compilation => {
            compilation.hooks.processAssets.tap(
                {name: "EmitSvgPlugin", stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL},
                () => compilation.emitAsset("images/icon.svg", new sources.RawSource(unoptimizedSvg)),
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

test("optimizes svg assets while keeping the viewBox", async t => {
    const directory = mkdtempSync(join(tmpdir(), "svgo-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    await runWebpack(makeConfiguration(directory, [new EmitSvgPlugin(), new SvgoMinimizerPlugin()]));

    const output = readFileSync(join(directory, "dist/images/icon.svg"), "utf-8");
    assert.ok(!output.includes("<!--"));
    assert.ok(!output.includes("<?xml"));
    assert.ok(output.includes('viewBox="0 0 10 10"'));
    assert.ok(output.length < unoptimizedSvg.length);
});

test("leaves non-matching assets alone", async t => {
    const directory = mkdtempSync(join(tmpdir(), "svgo-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    await runWebpack(makeConfiguration(
        directory,
        [new EmitSvgPlugin(), new SvgoMinimizerPlugin({test: /\.nomatch$/})],
    ));

    const output = readFileSync(join(directory, "dist/images/icon.svg"), "utf-8");
    assert.equal(output, unoptimizedSvg);
});
