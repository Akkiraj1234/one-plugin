/**
 * Minimal Obsidian API mock for Node.js tests.
 *
 * Add runtime Obsidian APIs here when the tested source code needs them.
 */

export function normalizePath(path) {
    return path
        .replace(/\\/g, "/")
        .replace(/\/+/g, "/");
}