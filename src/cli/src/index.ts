#!/usr/bin/env node

import { isAlreadyInstalled, setupMods } from "./setupMods.js";
import {
    cancel,
    confirm,
    intro,
    isCancel,
    log,
    outro,
    select,
} from "@clack/prompts";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

intro("Stereoids");

const alreadyInstalled = await isAlreadyInstalled();

if (!alreadyInstalled) {
    await setupMods();
}

if (alreadyInstalled) {
    log.info("Stereoids is already installed, all good!");
}

const adapterPaths = await fs.readdir(
    path.join(import.meta.dirname, "adapters"),
);

type Adapter = {
    id: string;
    name: string;
    isAsar: boolean;
    warnings?: Partial<Record<NodeJS.Platform | "all", string>>;
    detect: () => Promise<InstallCandidate[]>;
    inspect: (installPath: string) => Promise<Installation>;
    patch: (installation: Installation) => Promise<unknown>;
    isPatched: (installation: Installation) => Promise<unknown>;
};

type InstallCandidate = {
    path: string;
    [key: string]: unknown;
};

type Installation = {
    asarPath: string;
    [key: string]: unknown;
};

type SelectedCandidate = {
    adapter: Adapter;
    install: InstallCandidate;
};

const loadedAdapters = await Promise.all(
    adapterPaths
        .filter(
            (adapterPath) =>
                adapterPath.endsWith(".js") || adapterPath.endsWith(".ts"),
        )
        .map(async (adapterPath): Promise<Adapter | null> => {
            try {
                const adapterFile = path.join(
                    import.meta.dirname,
                    "adapters",
                    adapterPath,
                );
                const module = await import(pathToFileURL(adapterFile).href);
                const adapter = (module.default ?? module) as Adapter;

                return adapter;
            } catch (error) {
                console.error(error);
                log.error(`Failed to load adapter ${adapterPath}, skipping.`);
                return null;
            }
        }),
);

const detectedCandidates = (
    await Promise.all(
        loadedAdapters
            .filter((adapter): adapter is Adapter => adapter !== null)
            .map(async (adapter): Promise<SelectedCandidate[]> => {
                try {
                    const installs = await adapter.detect();

                    return installs.map((install) => ({ adapter, install }));
                } catch (error) {
                    console.error(error);
                    log.error(`Failed to detect ${adapter.name}, skipping.`);
                    return [];
                }
            }),
    )
).flat();

if (detectedCandidates.length === 0) {
    log.error("No supported app installations found, stopping.");
    outro();
    throw new Error("No supported app installations found.");
}

const selected = await select<SelectedCandidate>({
    message: "Pick an app to patch",
    options: await Promise.all(
        detectedCandidates.map(async (candidate) => ({
            value: candidate,
            label: `${candidate.adapter.name} (${candidate.install.path}) ${(await candidate.adapter.isPatched(await candidate.adapter.inspect(candidate.install.path))) ? "(patched)" : ""}`,
        })),
    ),
});

if (isCancel(selected)) {
    cancel("Patch cancelled.");
    process.exitCode = 0;
} else {
    const platform = (selected.install.platform ??
        process.platform) as NodeJS.Platform;
    const warning =
        selected.adapter.warnings?.[platform] ?? selected.adapter.warnings?.all;
    const installation = await selected.adapter.inspect(selected.install.path);
    const alreadyPatched = await selected.adapter.isPatched(installation);

    let shouldContinue = true;

    if (warning) {
        log.warn(warning);

        const shouldPatch = await confirm({
            message: "Do you want to patch anyway?",
            initialValue: false,
        });

        if (isCancel(shouldPatch) || !shouldPatch) {
            cancel("Patch cancelled.");
            process.exitCode = 0;
            shouldContinue = false;
        }
    }

    if (shouldContinue && alreadyPatched) {
        const asarFilename = path.basename(
            installation.asarPath,
            selected.adapter.isAsar ? ".asar" : undefined,
        );
        const backupName = `${asarFilename}.preste${selected.adapter.isAsar ? ".asar" : ""}`;
        const shouldRepatch = await confirm({
            message: `This app has already been patched. Re-patching it will use the backed up (${backupName}) and inject into it. Are you sure you want to continue?`,
            initialValue: false,
        });

        if (isCancel(shouldRepatch) || !shouldRepatch) {
            cancel("Patch cancelled.");
            process.exitCode = 0;
            shouldContinue = false;
        }
    }

    if (shouldContinue) {
        await selected.adapter.patch(installation);
        outro(`${selected.adapter.name} patched successfully.`);
    }
}
