import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import webpack, {type Configuration, type Stats} from "webpack";
import HtmlPlugin from "@altshiftab/webpack-html-plugin";

import SubresourceIntegrityPlugin from "../dist/index.js";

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

function makeConfiguration(directory: string): Configuration {
    writeFileSync(
        join(directory, "template.js"),
        "export default `<!DOCTYPE html><html><head><title>t</title></head><body></body></html>`;",
    );

    return {
        mode: "production",
        context: directory,
        entry: {main: "./entry.js"},
        output: {
            path: join(directory, "dist"),
            filename: "scripts/[name]-[contenthash].js",
            publicPath: "/",
            crossOriginLoading: "anonymous",
        },
        devtool: false,
        plugins: [
            new HtmlPlugin({template: "./template.js", filename: "index.html", chunks: ["main"]}),
            new SubresourceIntegrityPlugin(),
        ],
    };
}

test("adds a matching integrity attribute to injected scripts", async t => {
    const directory = mkdtempSync(join(tmpdir(), "sri-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.js"), "console.log('sri test', Math.random());");

    await runWebpack(makeConfiguration(directory));

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    const scriptMatch = html.match(/<script[^>]*src="([^"]+)"[^>]*>/);
    assert.ok(scriptMatch, "expected an injected script tag");
    const scriptTag = scriptMatch[0];
    const scriptUrl = scriptMatch[1];

    const integrityMatch = scriptTag.match(/integrity="(sha384-[^"]+)"/);
    assert.ok(integrityMatch, "expected an integrity attribute on the script tag");
    assert.match(scriptTag, /crossorigin="anonymous"/);

    const assetContent = readFileSync(join(directory, "dist", scriptUrl.replace(/^\//, "")));
    const expectedIntegrity = `sha384-${createHash("sha384").update(assetContent).digest("base64")}`;
    assert.equal(integrityMatch[1], expectedIntegrity);
});

test("stays valid when realContentHash rewrites the sourceMappingURL comment", async t => {
    const directory = mkdtempSync(join(tmpdir(), "sri-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.js"), "console.log('source map interplay');");

    const configuration = makeConfiguration(directory);
    // A script emitted with a source map embeds its own content hash in the
    // sourceMappingURL comment, which webpack rewrites after the html plugin ran.
    configuration.devtool = "source-map";
    await runWebpack(configuration);

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    const scriptMatch = html.match(/<script[^>]*src="([^"]+)"[^>]*>/);
    assert.ok(scriptMatch);
    const integrityMatch = scriptMatch[0].match(/integrity="(sha384-[^"]+)"/);
    assert.ok(integrityMatch);

    const assetContent = readFileSync(join(directory, "dist", scriptMatch[1].replace(/^\//, "")));
    const expectedIntegrity = `sha384-${createHash("sha384").update(assetContent).digest("base64")}`;
    assert.equal(integrityMatch[1], expectedIntegrity);
});

test("resolves asset names when the public path is relative", async t => {
    const directory = mkdtempSync(join(tmpdir(), "sri-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.js"), "console.log('relative public path');");

    const configuration = makeConfiguration(directory);
    configuration.output = {...configuration.output, publicPath: "auto"};
    await runWebpack(configuration);

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    assert.match(html, /integrity="sha384-/);
});

test("fails the build when a chunk is loaded at runtime", async t => {
    const directory = mkdtempSync(join(tmpdir(), "sri-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.js"), "import('./lazy.js').then(m => m.run());");
    writeFileSync(join(directory, "lazy.js"), "export function run() { console.log('lazy'); }");

    await assert.rejects(
        runWebpack(makeConfiguration(directory)),
        /SubresourceIntegrityPlugin.*loaded at runtime/s,
    );
});

test("fails the build when no html plugin is present", async t => {
    const directory = mkdtempSync(join(tmpdir(), "sri-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));

    writeFileSync(join(directory, "entry.js"), "console.log('no html plugin');");

    const configuration = makeConfiguration(directory);
    configuration.plugins = [new SubresourceIntegrityPlugin()];

    await assert.rejects(
        runWebpack(configuration),
        /SubresourceIntegrityPlugin: no html plugin found/,
    );
});
