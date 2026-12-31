import fs from "node:fs/promises";
import envPaths from "env-paths";

export const paths = envPaths("stereoids");

export async function setupMods() {
    try {
        const dir = await fs.mkdir(paths.data, { recursive: true });
    } catch (e) {
        console.error("Failed to create directory:", e);
        return;
    }
}
