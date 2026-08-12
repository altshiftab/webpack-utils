import {parse, type Program} from "acorn";
import postcss from "postcss";
// @ts-ignore
import postcssMinify from "postcss-minify";

const postCssProcessor = postcss(postcssMinify());

const PLACEHOLDER = "@TEMPLATE_EXPRESSION";

interface TemplateElementNode {
    start: number;
    end: number;
    value: {
        raw?: string;
        cooked?: string | null;
    };
}

interface TaggedTemplateNode {
    tag: {
        type: string;
        name?: string;
    };
    quasi: {
        quasis: TemplateElementNode[];
    };
}

interface Edit {
    start: number;
    end: number;
    text: string;
}

function walk(node: unknown, visit: (node: {type: string}) => void): void {
    if (Array.isArray(node)) {
        for (const element of node)
            walk(element, visit);
        return;
    }

    if (node === null || typeof node !== "object")
        return;

    if (typeof (node as {type?: unknown}).type === "string")
        visit(node as {type: string});

    for (const [key, value] of Object.entries(node)) {
        if (key === "type")
            continue;
        walk(value, visit);
    }
}

function parseProgram(source: string): Program {
    try {
        return parse(source, {ecmaVersion: "latest", sourceType: "module", allowHashBang: true});
    } catch {
        // Not every processed file is a module (e.g. CommonJS files in dependencies), and
        // CommonJS allows a top-level return because of the module function wrapper.
        return parse(source, {
            ecmaVersion: "latest",
            sourceType: "script",
            allowHashBang: true,
            allowReturnOutsideFunction: true,
        });
    }
}

function minifyCssQuasis(quasis: TemplateElementNode[]): string[] {
    const minified = postCssProcessor
        .process(quasis.map(quasi => quasi.value.raw ?? "").join(PLACEHOLDER))
        .css
        .trim()
        .split(PLACEHOLDER);
    return quasis.map((_, i) => minified[i] ?? "");
}

function minifyHtmlQuasis(quasis: TemplateElementNode[]): string[] {
    return quasis.map((quasi, i) => {
        const raw = quasi.value.raw || "";
        let min = raw
            .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, match => match.replace(/[\n\r]/g, ""))
            .replace(/\s+/g, " ");

        if (i === 0)
            min = min.trimStart();

        if (i === quasis.length - 1)
            min = min.trimEnd();

        return min;
    });
}

export default function (source: string): string {
    const edits: Edit[] = [];

    walk(parseProgram(source), node => {
        if (node.type !== "TaggedTemplateExpression")
            return;

        const expression = node as unknown as TaggedTemplateNode;
        if (expression.tag.type !== "Identifier")
            return;

        let replacements: string[];
        // TODO: Support `svg`?
        switch (expression.tag.name) {
            case "css":
                replacements = minifyCssQuasis(expression.quasi.quasis);
                break;
            case "html":
                replacements = minifyHtmlQuasis(expression.quasi.quasis);
                break;
            default:
                return;
        }

        expression.quasi.quasis.forEach((quasi, i) => {
            edits.push({start: quasi.start, end: quasi.end, text: replacements[i] ?? ""});
        });
    });

    edits.sort((a, b) => b.start - a.start);

    let output = source;
    for (const edit of edits)
        output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);

    return output;
}
