/** Temporary runtime adapter until MarkDb defines its shutdown lifecycle. */
import { Vault } from "obsidian";
export class FakeMarkDb {
    private app: Vault
    private path: string

    constructor(app: Vault, path: string) {
        this.app = app;
        this.path = path;
    }

    close(): void {
        return;
    }
}