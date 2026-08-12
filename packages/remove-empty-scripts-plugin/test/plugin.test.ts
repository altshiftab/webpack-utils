import assert from "node:assert/strict";
import {test} from "node:test";
import {existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";

import webpack, {type Configuration, type Stats} from "webpack";
import MiniCssExtractPlugin from "mini-css-extract-plugin";

// The build context is a temporary directory, so loaders cannot be resolved by name from there.
const require = createRequire(import.meta.url);
const cssLoaderPath = require.resolve("css-loader");

import RemoveEmptyScriptsPlugin from "../dist/index.js";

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

function makeConfiguration(directory: string, extraPlugins: Configuration["plugins"] = []): Configuration {
    writeFileSync(join(directory, "main.js"), "import './used.css'; console.log('main');");
    writeFileSync(join(directory, "used.css"), ".main { color: blue; }");
    writeFileSync(join(directory, "only.css"), ".styles-only { color: red; }");

    return {
        mode: "none",
        context: directory,
        entry: {
            main: "./main.js",
            styles: "./only.css",
        },
        output: {path: join(directory, "dist"), filename: "[name].js"},
        devtool: false,
        module: {
            rules: [
                {
                    test: /\.css$/,
                    use: [MiniCssExtractPlugin.loader, cssLoaderPath],
                },
            ],
        },
        plugins: [
            new MiniCssExtractPlugin({filename: "[name].css"}),
            ...(extraPlugins ?? []),
        ],
    };
}

test("removes the stub script of a style-only entry", async t => {
    const directory = mkdtempSync(join(tmpdir(), "remove-empty-scripts-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    await runWebpack(makeConfiguration(directory, [new RemoveEmptyScriptsPlugin()]));

    const emitted = readdirSync(join(directory, "dist")).toSorted();
    assert.deepEqual(emitted, ["main.css", "main.js", "styles.css"]);
});

test("keeps the stub script without the plugin", async t => {
    const directory = mkdtempSync(join(tmpdir(), "remove-empty-scripts-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    await runWebpack(makeConfiguration(directory));

    assert.ok(existsSync(join(directory, "dist/styles.js")));
});
