import assert from "node:assert/strict";
import {test} from "node:test";

import minify from "../dist/index.js";

test("minifies css and html tagged templates", () => {
    const input = [
        "import {css, html} from 'lit';",
        "const styles = css`",
        "  .a { color: red; }",
        "`;",
        "const styles2 = css`",
        '  .b { color: ${"black"}; }',
        "`;",
        "const tpl = html`",
        "  <div>",
        "    Test",
        "  </div>",
        "`;",
    ].join("\n");

    const output = minify(input);

    assert.ok(
        output.includes("css`.a{color:red}`"),
        "Output should contain minified CSS inside css`` template.",
    );
    assert.ok(
        output.includes('css`.b{color:${"black"}}`'),
        "Output should contain minified CSS inside css`` template.",
    );
    assert.ok(
        output.includes("html`<div> Test </div>`"),
        "Output should contain minified HTML inside html`` template.",
    );
});

test("removes newlines inside multi-line attribute values", () => {
    const input = [
        "import {html} from 'lit';",
        "const tpl = html`",
        '  <div',
        '    class="foo',
        'bar">',
        "    Test",
        "  </div>",
        "`;",
    ].join("\n");

    const output = minify(input);

    assert.ok(
        output.includes('html`<div class="foobar"> Test </div>`'),
        "Output should contain minified HTML with multi-line attributes.",
    );
});

test("preserves code outside the templates verbatim", () => {
    const input = [
        "import {css} from 'lit';",
        "",
        "// A comment that must survive.",
        "const styles = css`  .a { color: red; }  `;",
        "const untouched = `  keep   this   as-is  `;",
        "function unrelated() { return 1 + 1; }",
    ].join("\n");

    const output = minify(input);

    assert.ok(output.includes("// A comment that must survive."));
    assert.ok(output.includes("const untouched = `  keep   this   as-is  `;"));
    assert.ok(output.includes("function unrelated() { return 1 + 1; }"));
    assert.ok(output.includes("css`.a{color:red}`"));
});

test("minifies templates nested in other templates", () => {
    const input = "const tpl = html`\n  <style>\n    ${css`\n      .a { color: red; }\n    `}\n  </style>\n`;";

    const output = minify(input);

    assert.ok(output.includes("css`.a{color:red}`"));
    assert.ok(output.includes("html`<style> ${"));
});

test("leaves other tagged templates alone", () => {
    const input = "const query = sql`  SELECT   1  `;";

    assert.equal(minify(input), input);
});

test("falls back to script parsing for CommonJS sources", () => {
    const input = [
        "'use strict';",
        "const {css} = require('lit');",
        "return;",
    ].join("\n");

    // A top-level `return` is invalid in a module but valid in CommonJS.
    assert.equal(minify(input), input);
});
