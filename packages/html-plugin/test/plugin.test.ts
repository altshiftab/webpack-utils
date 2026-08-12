import assert from "node:assert/strict";
import {test} from "node:test";
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";

import webpack, {type Compiler, type Configuration, type Stats} from "webpack";
import MiniCssExtractPlugin from "mini-css-extract-plugin";

import HtmlPlugin from "../dist/index.js";

// The build context is a temporary directory, so loaders cannot be resolved by name from there.
const require = createRequire(import.meta.url);
const htmlLoaderPath = require.resolve("html-loader");
const cssLoaderPath = require.resolve("css-loader");

const templateHtml = [
    "<!DOCTYPE html>",
    "<html lang=\"en\">",
    "<head>",
    "    <meta charset=\"UTF-8\">",
    "    <!-- a template comment -->",
    "    <title>Test</title>",
    "</head>",
    "<body>",
    "    <img src=\"./logo.svg\" alt=\"logo\">",
    "</body>",
    "</html>",
].join("\n");

const logoSvg = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 10 10\"><rect width=\"10\" height=\"10\"/></svg>";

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

function makeDirectory(t: {after: (fn: () => void) => void}): string {
    const directory = mkdtempSync(join(tmpdir(), "html-plugin-"));
    t.after(() => rmSync(directory, {recursive: true, force: true}));
    writeFileSync(join(directory, "entry.js"), "console.log('entry');");
    writeFileSync(join(directory, "index.html"), templateHtml);
    writeFileSync(join(directory, "logo.svg"), logoSvg);
    return directory;
}

function makeConfiguration(directory: string, plugins: Configuration["plugins"]): Configuration {
    return {
        mode: "none",
        context: directory,
        entry: {main: "./entry.js"},
        output: {
            path: join(directory, "dist"),
            filename: "[name]-[contenthash].js",
            publicPath: "/",
        },
        devtool: false,
        module: {
            rules: [
                {test: /\.html$/, loader: htmlLoaderPath},
                {
                    test: /\.svg$/,
                    type: "asset/resource",
                    generator: {filename: "images/[name].[contenthash][ext]"},
                },
            ],
        },
        plugins,
    };
}

test("emits html with deferred scripts and hashed template assets", async t => {
    const directory = makeDirectory(t);

    await runWebpack(makeConfiguration(directory, [
        new HtmlPlugin({template: "./index.html", filename: "index.html", chunks: ["main"]}),
    ]));

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");

    const scriptMatch = html.match(/<script defer src="(\/main-[0-9a-f]+\.js)"><\/script>/);
    assert.ok(scriptMatch, `expected a deferred script tag in: ${html}`);
    assert.ok(scriptMatch[0].length > 0);
    assert.ok(html.indexOf("</head>") > html.indexOf(scriptMatch[1]), "expected the script in head");

    const imageMatch = html.match(/<img src="\/images\/logo\.[0-9a-f]+\.svg" alt="logo">/);
    assert.ok(imageMatch, `expected a hashed image reference in: ${html}`);
    const imageFile = readdirSync(join(directory, "dist/images"))[0];
    assert.ok(html.includes(`/images/${imageFile}`));

    assert.ok(!html.includes("a template comment"), "expected comments to be stripped");
    assert.ok(html.startsWith("<!DOCTYPE html>"));
    assert.ok(!html.includes("\n"), "expected minified output");
});

test("injects stylesheet links for css chunk files", async t => {
    const directory = makeDirectory(t);
    writeFileSync(join(directory, "entry.js"), "import './styles.css'; console.log('entry');");
    writeFileSync(join(directory, "styles.css"), ".a { color: red; }");

    const configuration = makeConfiguration(directory, [
        new MiniCssExtractPlugin({filename: "[name]-[contenthash].css"}),
        new HtmlPlugin({template: "./index.html", filename: "index.html", chunks: ["main"]}),
    ]);
    (configuration.module!.rules as object[]).push({
        test: /\.css$/,
        use: [MiniCssExtractPlugin.loader, cssLoaderPath],
    });

    await runWebpack(configuration);

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    const linkMatch = html.match(/<link rel="stylesheet" href="(\/main-[0-9a-f]+\.css)">/);
    assert.ok(linkMatch, `expected a stylesheet link in: ${html}`);
    assert.ok(
        html.indexOf(linkMatch[0]) < html.indexOf("<script"),
        "expected the stylesheet before the scripts",
    );
});

test("emits one page per plugin instance and only the listed chunks", async t => {
    const directory = makeDirectory(t);
    writeFileSync(join(directory, "other.js"), "console.log('other');");
    writeFileSync(join(directory, "about.html"), templateHtml.replace("Test", "About"));

    const configuration = makeConfiguration(directory, [
        new HtmlPlugin({template: "./index.html", filename: "index.html", chunks: ["main"]}),
        new HtmlPlugin({template: "./about.html", filename: "about/index.html", chunks: ["other"]}),
    ]);
    configuration.entry = {main: "./entry.js", other: "./other.js"};

    await runWebpack(configuration);

    const indexHtml = readFileSync(join(directory, "dist/index.html"), "utf-8");
    assert.ok(indexHtml.includes("/main-"));
    assert.ok(!indexHtml.includes("/other-"));

    const aboutHtml = readFileSync(join(directory, "dist/about/index.html"), "utf-8");
    assert.ok(aboutHtml.includes("<title>About</title>"));
    assert.ok(aboutHtml.includes("/other-"));
    assert.ok(!aboutHtml.includes("/main-"));
});

test("runs the alterAssetTags and alterAssetTagGroups hooks", async t => {
    const directory = makeDirectory(t);

    class TagHooksPlugin {
        apply(compiler: Compiler): void {
            compiler.hooks.thisCompilation.tap("TagHooksPlugin", compilation => {
                const hooks = HtmlPlugin.getCompilationHooks(compilation);
                hooks.alterAssetTags.tap("TagHooksPlugin", data => {
                    for (const tag of data.assetTags.scripts)
                        tag.attributes["data-tagged"] = "yes";
                    return data;
                });
                hooks.alterAssetTagGroups.tapAsync("TagHooksPlugin", (data, callback) => {
                    data.headTags.unshift({
                        tagName: "link",
                        voidTag: true,
                        attributes: {rel: "preload", href: "/fonts/a.woff2"},
                    });
                    callback(null, data);
                });
            });
        }
    }

    await runWebpack(makeConfiguration(directory, [
        new TagHooksPlugin(),
        new HtmlPlugin({template: "./index.html", filename: "index.html", chunks: ["main"]}),
    ]));

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    assert.match(html, /<script defer src="[^"]+" data-tagged="yes">/);

    const preloadIndex = html.indexOf('rel="preload"');
    assert.ok(preloadIndex !== -1, "expected the preload link");
    assert.ok(preloadIndex < html.indexOf("<script"), "expected the preload link before the injected scripts");
});

test("fails the build for an unknown chunk name", async t => {
    const directory = makeDirectory(t);

    await assert.rejects(
        runWebpack(makeConfiguration(directory, [
            new HtmlPlugin({template: "./index.html", filename: "index.html", chunks: ["nonexistent"]}),
        ])),
        /HtmlPlugin: no entrypoint named "nonexistent"/,
    );
});

test("preserves pre content while minifying", async t => {
    const directory = makeDirectory(t);
    writeFileSync(join(directory, "index.html"), [
        "<!DOCTYPE html>",
        "<html><head><title>t</title></head>",
        "<body><pre>  spaced\n   out  </pre></body></html>",
    ].join("\n"));

    await runWebpack(makeConfiguration(directory, [
        new HtmlPlugin({template: "./index.html", filename: "index.html", chunks: ["main"]}),
    ]));

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    assert.ok(html.includes("<pre>  spaced\n   out  </pre>"));
});

test("accepts template paths without a leading ./", async t => {
    const directory = makeDirectory(t);

    await runWebpack(makeConfiguration(directory, [
        new HtmlPlugin({template: "index.html", filename: "index.html", chunks: ["main"]}),
    ]));

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    assert.match(html, /<script defer src="\/main-[0-9a-f]+\.js">/);
});

test("supports js module templates without a loader", async t => {
    const directory = makeDirectory(t);
    writeFileSync(
        join(directory, "template.js"),
        "export default `<!DOCTYPE html><html><head><title>js</title></head><body></body></html>`;",
    );

    await runWebpack(makeConfiguration(directory, [
        new HtmlPlugin({template: "./template.js", filename: "index.html", chunks: ["main"]}),
    ]));

    const html = readFileSync(join(directory, "dist/index.html"), "utf-8");
    assert.ok(html.includes("<title>js</title>"));
    assert.match(html, /<script defer src="\/main-[0-9a-f]+\.js">/);
    assert.ok(!existsSync(join(directory, "dist")) || !readdirSync(join(directory, "dist")).some(file => file.startsWith("__child-")));
});
