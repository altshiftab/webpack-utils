import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

import webpack, {type Configuration, type Stats} from "webpack";

const loaderPath = fileURLToPath(new URL("../dist/index.js", import.meta.url));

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

function makeConfiguration(directory: string, options: object = {}): Configuration {
    return {
        mode: "none",
        context: directory,
        entry: "./entry.ts",
        output: {path: join(directory, "dist"), filename: "out.js"},
        devtool: false,
        resolve: {extensions: [".ts", ".js"]},
        module: {
            rules: [
                {
                    test: /\.ts$/,
                    use: [{loader: loaderPath, options}],
                },
            ],
        },
    };
}

test("transpiles TypeScript and strips type-only syntax", async t => {
    const directory = mkdtempSync(join(tmpdir(), "esbuild-loader-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.ts"), [
        "interface Greeter { greeting: string }",
        'const value: Greeter = {greeting: "hello from ts"};',
        "console.log(value.greeting);",
    ].join("\n"));

    await runWebpack(makeConfiguration(directory));

    const output = readFileSync(join(directory, "dist/out.js"), "utf-8");
    assert.ok(output.includes("hello from ts"));
    assert.ok(!output.includes("interface Greeter"));
    assert.ok(!output.includes(": Greeter"));
});

test("supports experimental decorators via tsconfigRaw", async t => {
    const directory = mkdtempSync(join(tmpdir(), "esbuild-loader-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.ts"), [
        "function dec(target: any) { (target as any).decorated = true; }",
        "@dec",
        "class Service {}",
        "console.log((Service as any).decorated);",
    ].join("\n"));

    await runWebpack(makeConfiguration(directory, {
        target: "esnext",
        tsconfigRaw: {
            compilerOptions: {
                experimentalDecorators: true,
                useDefineForClassFields: false,
            },
        },
    }));

    const output = readFileSync(join(directory, "dist/out.js"), "utf-8");
    assert.ok(output.includes("__decorateClass"));
});

test("reports syntax errors as build errors", async t => {
    const directory = mkdtempSync(join(tmpdir(), "esbuild-loader-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.ts"), "const = broken;");

    await assert.rejects(runWebpack(makeConfiguration(directory)));
});
