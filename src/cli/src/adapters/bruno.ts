import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { paths } from "../setupMods.js";
import { createPackage, extractAll, extractFile } from "@electron/asar";

async function exists(path: string) {
    try {
        await fs.access(path);
        return true;
    } catch (err: any) {
        if (err.code === "ENOENT") return false;
        throw err;
    }
}

type FinalCandidate = {
    platform: NodeJS.Platform;
    path: string;
    id: string;
};

type Installation = {
    resourcesPath: string;
    asarPath: string;
};

export default {
    id: "bruno",
    name: "Bruno",
    isAsar: true,

    entrypoints: {
        main: path.join("src", "index.js"),
        preload: path.join("src", "preload.js"),
    },

    warnings: {
        linux: "Bruno must be installed through .deb, .rpm or apt. Installations through Flatpak, Snap or AppImage cannot be patched.",
    },

    async detect() {
        const id = this.id;

        const windowsCandidates = [
            path.join(process.env.LOCALAPPDATA as string, "Programs", "Bruno"),
        ];

        const darwinCandidates = [
            path.join("/Applications", "Bruno.app"),
            path.join(os.homedir(), "Applications", "Bruno.app"),
        ];

        const linuxCandidates = [path.join("/usr", "lib", "bruno")];

        const platform = os.platform();

        async function findMatching(candidates: string[]) {
            const matches = await Promise.all(
                candidates.map(async (candidatePath) => {
                    if (!(await exists(candidatePath))) return null;

                    return {
                        platform: os.platform(),
                        path: candidatePath,
                        id,
                    };
                }),
            );

            return matches.filter(
                (candidate): candidate is FinalCandidate => candidate !== null,
            );
        }

        if (platform === "win32") {
            return findMatching(windowsCandidates);
        }

        if (platform === "darwin") {
            return findMatching(darwinCandidates);
        }

        if (platform === "linux") {
            return findMatching(linuxCandidates);
        }

        return [];
    },

    async inspect(installPath: string) {
        const resourcesPath =
            os.platform() === "darwin"
                ? path.join("Content", "Resources")
                : "resources";
        const asarPath = this.isAsar
            ? path.join(resourcesPath, "app.asar")
            : path.join(resourcesPath, "app");

        return {
            resourcesPath: path.join(installPath, resourcesPath),
            asarPath: path.join(installPath, asarPath),
        };
    },

    async patch(installation: Installation) {
        const loaderPath = path.join(paths.data, "loader");

        await fs.mkdir(paths.cache, { recursive: true });

        const extractPath = path.join(
            paths.cache,
            `bruno-${Date.now().toString()}`,
        );
        const asarFilename = path.basename(
            installation.asarPath,
            this.isAsar ? ".asar" : undefined,
        );
        const backupPath = path.join(
            path.dirname(installation.asarPath),
            `${asarFilename}.preste${this.isAsar ? ".asar" : ""}`,
        );

        if (!(await exists(backupPath))) {
            try {
                if (this.isAsar) {
                    await fs.copyFile(installation.asarPath, backupPath);
                } else {
                    await fs.cp(installation.asarPath, backupPath);
                }
            } catch (err: any) {
                if (err.code === "ENOENT") {
                    throw new Error(
                        this.isAsar
                            ? "Unable to create backup ASAR, app.asar not found."
                            : "Unable to create backup app directory, app directory not found.",
                    );
                }
                throw err;
            }
        }

        if (this.isAsar) {
            await extractAll(backupPath, extractPath);
        } else {
            await fs.cp(backupPath, extractPath);
        }

        try {
            await fs.appendFile(
                path.join(extractPath, this.entrypoints.main),
                `

            // STEREOIDS MAIN LOADER START
            try {
                require(${JSON.stringify(path.join(loaderPath, "index.js"))});
            } catch (error) {
                console.error('[Stereoids] Failed to load main:', error);
            }
            // STEREOIDS MAIN LOADER END
            `.trim(),
            );
        } catch (err: any) {
            if (err.code === "ENOENT") {
                throw new Error(
                    "Main entrypoint not found, the app might've changed the expected entrypoint since the last update.",
                );
            }
            throw err;
        }

        try {
            await fs.appendFile(
                path.join(extractPath, this.entrypoints.preload),
                `

            // STEREOIDS PRELOAD LOADER START
            try {
                require(${JSON.stringify(path.join(loaderPath, "preload.js"))});
            } catch (error) {
                console.error('[Stereoids] Failed to load preload:', error);
            }
            // STEREOIDS PRELOAD LOADER END
            `.trim(),
            );
        } catch (err: any) {
            if (err.code === "ENOENT") {
                throw new Error(
                    "Preload entrypoint not found, the app might've changed the expected entrypoint since the last update.",
                );
            }
            throw err;
        }

        if (this.isAsar) {
            await createPackage(extractPath, installation.asarPath);
        } else {
            await fs.rm(installation.asarPath, {
                recursive: true,
                force: true,
            });
            await fs.rename(extractPath, installation.asarPath);
        }

        return true;
    },

    async isPatched(installation: Installation) {
        const readEntrypoint = (entrypoint: string) =>
            this.isAsar
                ? extractFile(installation.asarPath, entrypoint)
                : fs.readFile(path.join(installation.asarPath, entrypoint));
        const mainBuffer = await readEntrypoint(this.entrypoints.main);
        const preloadBuffer = await readEntrypoint(this.entrypoints.preload);

        return (
            mainBuffer.toString().includes("STEREOIDS MAIN LOADER END") &&
            preloadBuffer.toString().includes("STEREOIDS PRELOAD LOADER END")
        );
    },
};
