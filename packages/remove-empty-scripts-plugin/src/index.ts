import type {Compilation, Compiler, Module} from "webpack";

const pluginName = "RemoveEmptyScriptsPlugin";

export interface Options {
    scriptTest?: RegExp;
    styleTest?: RegExp;
}

export class RemoveEmptyScriptsPlugin {
    private readonly scriptTest: RegExp;
    private readonly styleTest: RegExp;

    constructor(options: Options = {}) {
        this.scriptTest = options.scriptTest ?? /\.[cm]?js$/i;
        this.styleTest = options.styleTest ?? /\.(css|scss|sass|less|styl)([?].*)?$/i;
    }

    apply(compiler: Compiler): void {
        compiler.hooks.thisCompilation.tap(pluginName, (compilation: Compilation) => {
            compilation.hooks.chunkAsset.tap(pluginName, (chunk, filename) => {
                if (!this.scriptTest.test(filename))
                    return;

                const entryModules = [...compilation.chunkGraph.getChunkEntryModulesIterable(chunk)];
                if (entryModules.length === 0)
                    return;

                const resources: string[] = [];
                const visited = new Set<Module>();
                const collectResources = (module: Module): void => {
                    if (visited.has(module))
                        return;
                    visited.add(module);

                    const resource = (module as Module & {resource?: unknown}).resource;
                    if (typeof resource === "string") {
                        resources.push(resource);
                        return;
                    }

                    for (const dependency of module.dependencies) {
                        const dependencyModule = compilation.moduleGraph.getModule(dependency);
                        if (dependencyModule)
                            collectResources(dependencyModule);
                    }
                };
                entryModules.forEach(collectResources);

                if (resources.length === 0 || !resources.every(resource => this.styleTest.test(resource)))
                    return;

                compilation.deleteAsset(filename);
            });
        });
    }
}

export default RemoveEmptyScriptsPlugin;
