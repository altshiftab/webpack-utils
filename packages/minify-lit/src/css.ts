// A scoped CSS minifier replicating the observable behavior of postcss-minify:
// comments are removed (except /*! ones), selectors are tightened around
// combinators and commas, declaration values collapse whitespace runs to single
// spaces (so calc() expressions stay intact) and are tightened around commas,
// colons, slashes and parenthesis edges, and trailing semicolons are dropped.
// Strings are always preserved verbatim.

interface Segment {
    text: string;
    isString: boolean;
}

// Splits text into string and non-string segments so transformations never touch
// string contents. Backslash escapes inside strings are honored.
function segment(text: string): Segment[] {
    const segments: Segment[] = [];
    let current = "";
    let quote: string | undefined;

    for (let i = 0; i < text.length; i++) {
        const character = text[i];

        if (quote) {
            current += character;
            if (character === "\\" && i + 1 < text.length) {
                current += text[++i];
            } else if (character === quote) {
                segments.push({text: current, isString: true});
                current = "";
                quote = undefined;
            }
            continue;
        }

        if (character === '"' || character === "'") {
            if (current) {
                segments.push({text: current, isString: false});
                current = "";
            }
            quote = character;
            current = character;
            continue;
        }

        current += character;
    }

    if (current)
        segments.push({text: current, isString: quote !== undefined});

    return segments;
}

function transformOutsideStrings(text: string, transform: (part: string) => string): string {
    return segment(text).map(part => part.isString ? part.text : transform(part.text)).join("");
}

function stripComments(css: string): string {
    let output = "";
    let quote: string | undefined;

    for (let i = 0; i < css.length; i++) {
        const character = css[i];

        if (quote) {
            output += character;
            if (character === "\\" && i + 1 < css.length)
                output += css[++i];
            else if (character === quote)
                quote = undefined;
            continue;
        }

        if (character === '"' || character === "'") {
            quote = character;
            output += character;
            continue;
        }

        if (character === "/" && css[i + 1] === "*") {
            const end = css.indexOf("*/", i + 2);
            const commentEnd = end === -1 ? css.length : end + 2;
            if (css[i + 2] === "!")
                output += css.slice(i, commentEnd);
            i = commentEnd - 1;
            continue;
        }

        output += character;
    }

    return output;
}

function minifySelector(selector: string): string {
    return transformOutsideStrings(selector, part => part
        .replace(/\s+/g, " ")
        .replace(/\s*([>~+,])\s*/g, "$1")
    ).trim();
}

function minifyValue(value: string): string {
    return transformOutsideStrings(value, part => part
        .replace(/\s+/g, " ")
        .replace(/\s*([,:/])\s*/g, "$1")
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
    ).trim();
}

function minifyDeclaration(declaration: string): string {
    const colonIndex = declaration.indexOf(":");
    if (colonIndex === -1)
        return minifyValue(declaration);

    const property = declaration.slice(0, colonIndex).trim();
    const value = minifyValue(declaration.slice(colonIndex + 1))
        .replace(/\s*!\s*important$/i, " !important");
    return `${property}:${value}`;
}

function minifyAtRulePrelude(prelude: string): string {
    const nameMatch = prelude.match(/^@[-\w]+/);
    if (!nameMatch)
        return minifyValue(prelude);

    const parameters = minifyValue(prelude.slice(nameMatch[0].length));
    return parameters ? `${nameMatch[0]} ${parameters}` : nameMatch[0];
}

interface Statement {
    // Declarations are joined with semicolons (none after the last); standalone
    // at-rules always keep their semicolon; blocks and comments need no separator.
    kind: "declaration" | "at-rule" | "block" | "comment";
    text: string;
}

// Statements are split at the top level of the given text: kept comments pass
// through, blocks recurse, and everything else is an at-rule or a declaration.
function minifyStatements(css: string): string {
    const statements: Statement[] = [];
    let current = "";
    let quote: string | undefined;
    let parenthesisDepth = 0;

    const flushStatement = (): void => {
        const statement = current.trim();
        current = "";
        if (!statement)
            return;
        // The template expression placeholder also starts with "@" but is not an at-rule.
        if (statement.startsWith("@") && !statement.startsWith("@TEMPLATE_EXPRESSION"))
            statements.push({kind: "at-rule", text: `${minifyAtRulePrelude(statement)};`});
        else
            statements.push({kind: "declaration", text: minifyDeclaration(statement)});
    };

    for (let i = 0; i < css.length; i++) {
        const character = css[i];

        if (quote) {
            current += character;
            if (character === "\\" && i + 1 < css.length)
                current += css[++i];
            else if (character === quote)
                quote = undefined;
            continue;
        }

        switch (character) {
            case '"':
            case "'":
                quote = character;
                current += character;
                continue;
            case "(":
                parenthesisDepth++;
                current += character;
                continue;
            case ")":
                parenthesisDepth--;
                current += character;
                continue;
            case "/":
                // Only kept (/*!) comments remain after stripComments.
                if (css[i + 1] === "*") {
                    const end = css.indexOf("*/", i + 2);
                    const commentEnd = end === -1 ? css.length : end + 2;
                    flushStatement();
                    statements.push({kind: "comment", text: css.slice(i, commentEnd)});
                    i = commentEnd - 1;
                    continue;
                }
                current += character;
                continue;
            case ";":
                if (parenthesisDepth === 0) {
                    flushStatement();
                    continue;
                }
                current += character;
                continue;
            case "{": {
                let depth = 1;
                let innerQuote: string | undefined;
                let j = i + 1;
                for (; j < css.length && depth > 0; j++) {
                    const innerCharacter = css[j];
                    if (innerQuote) {
                        if (innerCharacter === "\\")
                            j++;
                        else if (innerCharacter === innerQuote)
                            innerQuote = undefined;
                    } else if (innerCharacter === '"' || innerCharacter === "'") {
                        innerQuote = innerCharacter;
                    } else if (innerCharacter === "{") {
                        depth++;
                    } else if (innerCharacter === "}") {
                        depth--;
                    }
                }

                const prelude = current.trim();
                const inner = css.slice(i + 1, j - 1);
                current = "";
                const minifiedPrelude = prelude.startsWith("@")
                    ? minifyAtRulePrelude(prelude)
                    : minifySelector(prelude);
                statements.push({kind: "block", text: `${minifiedPrelude}{${minifyStatements(inner)}}`});
                i = j - 1;
                continue;
            }
            default:
                current += character;
        }
    }

    flushStatement();

    let output = "";
    statements.forEach((statement, index) => {
        output += statement.text;
        if (statement.kind === "declaration" && index < statements.length - 1)
            output += ";";
    });
    return output;
}

export function minifyCss(css: string): string {
    return minifyStatements(stripComments(css)).trim();
}
