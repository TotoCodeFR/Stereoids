import fs from "node:fs";
import fsPromises from "fs/promises";
import { createHash } from "node:crypto";
import envPaths from "env-paths";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { progress } from "@clack/prompts";
import path from "node:path";
import { unzipSync } from "fflate";

export const paths = envPaths("stereoids");

const releaseDownloadUrl = "https://github.com/TotoCodeFR/stereoids/releases/download";
const releaseApiUrl = "https://api.github.com/repos/TotoCodeFR/stereoids/releases?per_page=100";
const metadataPath = path.join(paths.data, "loader.json");
const loaderDirectory = path.join(paths.data, "loader");
const compatibilityPath = path.join(
    import.meta.dirname,
    "..",
    "loader-compatibility.json",
);

type LoaderCompatibility = {
    minimum: string;
    maximum: string;
};

type LoaderRelease = {
    tag_name?: string;
    assets?: Array<{ name?: string; digest?: string | null }>;
};

function parseVersion(version: string) {
    const match = version
        .replace(/^loader-/, "")
        .match(/^(\\d+)\\.(\\d+)\\.(\\d+)/);

    if (!match) return null;

    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isLoaderVersionSupported(
    version: string,
    compatibility: LoaderCompatibility,
) {
    const parsed = parseVersion(version);
    const minimum = parseVersion(compatibility.minimum);
    const maximum = parseVersion(compatibility.maximum);

    if (!parsed || !minimum || !maximum) return false;

    const compare = (left: number[], right: number[]) =>
        left[0] - right[0] || left[1] - right[1] || left[2] - right[2];

    return compare(parsed, minimum) >= 0 && compare(parsed, maximum) <= 0;
}

async function getLoaderCompatibility() {
    return JSON.parse(
        await fsPromises.readFile(compatibilityPath, "utf8"),
    ) as LoaderCompatibility;
}

async function getLatestLoaderRelease() {
    const response = await fetch(releaseApiUrl, {
        headers: {
            Accept: "application/vnd.github+json",
        },
    });

    if (!response.ok) {
        throw new Error(`Failed to fetch release metadata: ${response.status}`);
    }

    const releases = (await response.json()) as LoaderRelease[];
    const release = releases.find((candidate) =>
        candidate.assets?.some((asset) => asset.name === "loader.zip"),
    );
    const asset = release?.assets?.find((candidate) => candidate.name === "loader.zip");

    if (!release?.tag_name || !asset?.digest?.startsWith("sha256:")) {
        throw new Error("GitHub release does not provide a loader SHA-256 digest");
    }

    const compatibility = await getLoaderCompatibility();
    if (!isLoaderVersionSupported(release.tag_name, compatibility)) {
        throw new Error(
            `Loader ${release.tag_name} is not compatible with this CLI. Supported loader versions: ${compatibility.minimum} through ${compatibility.maximum}.`,
        );
    }

    return {
        version: release.tag_name,
        sha256: asset.digest.slice("sha256:".length),
    };
}

async function sha256File(filePath: string) {
    const hash = createHash("sha256");
    await pipeline(fs.createReadStream(filePath), hash);
    return hash.digest("hex");
}

async function extractLoader(zipPath: string) {
    await fsPromises.rm(loaderDirectory, { recursive: true, force: true });
    await fsPromises.mkdir(paths.data, { recursive: true });

    const archive = unzipSync(await fsPromises.readFile(zipPath));
    const root = path.resolve(paths.data) + path.sep;

    for (const [entryName, contents] of Object.entries(archive)) {
        const entryPath = path.resolve(paths.data, entryName.replaceAll("/", path.sep));

        if (!entryPath.startsWith(root)) {
            throw new Error(`Unsafe path in loader archive: ${entryName}`);
        }

        if (entryName.endsWith("/")) {
            await fsPromises.mkdir(entryPath, { recursive: true });
            continue;
        }

        await fsPromises.mkdir(path.dirname(entryPath), { recursive: true });
        await fsPromises.writeFile(entryPath, contents);
    }
}

export async function isAlreadyInstalled() {
    const loaderPath = path.join(paths.data, "loader.zip");

    try {
        const installed = JSON.parse(await fsPromises.readFile(metadataPath, "utf8")) as {
            version?: string;
            sha256?: string;
        };
        const latest = await getLatestLoaderRelease();

        if (
            installed.version !== latest.version ||
            installed.sha256 !== latest.sha256 ||
            !(await fsPromises.stat(loaderPath)).isFile() ||
            !(await fsPromises.stat(path.join(loaderDirectory, "index.js"))).isFile()
        ) {
            return false;
        }

        return (await sha256File(loaderPath)) === latest.sha256.toLowerCase();
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) {
            return false;
        }

        throw error;
    }
}

export async function setupMods() {
    await fsPromises.mkdir(paths.data, { recursive: true });

    const release = await getLatestLoaderRelease();
    const loaderPath = path.join(paths.data, "loader.zip");
    const temporaryPath = `${loaderPath}.tmp`;
    const temporaryMetadataPath = `${metadataPath}.tmp`;

    await download(
        `${releaseDownloadUrl}/${release.version}/loader.zip`,
        temporaryPath,
        release.sha256,
    );
    await fsPromises.rm(loaderPath, { force: true });
    await fsPromises.rename(temporaryPath, loaderPath);
    await extractLoader(loaderPath);
    await fsPromises.writeFile(temporaryMetadataPath, JSON.stringify(release), "utf8");
    await fsPromises.rm(metadataPath, { force: true });
    await fsPromises.rename(temporaryMetadataPath, metadataPath);
}

export async function download(url: string, destination: string, expectedSha256: string) {
    const response = await fetch(url, {
        redirect: "follow",
    });

    if (!response.ok) {
        throw new Error(`Download failed: ${response.status}`);
    }

    const total = Number(response.headers.get("content-length"));

    if (!total) {
        throw new Error("Server did not provide Content-Length");
    }

    const bar = progress({ max: total, size: 40 });

    bar.start("Downloading Stereoids");

    let downloaded = 0;

    const progressStream = new Transform({
        transform(chunk, encoding, callback) {
            downloaded += chunk.length;
            bar.advance(chunk.length);
            callback(null, chunk);
        },
    });

    if (!response.body) {
        throw Error("Empty body");
    }

    try {
        await pipeline(
            Readable.fromWeb(response.body as unknown as NodeReadableStream<any>),
            progressStream,
            fs.createWriteStream(destination),
        );

        if (downloaded !== total) {
            throw new Error(
                `Downloaded file size mismatch: expected ${total} bytes, got ${downloaded}`,
            );
        }

        const actualSha256 = await sha256File(destination);
        if (actualSha256 !== expectedSha256.toLowerCase()) {
            throw new Error(
                `Downloaded file hash mismatch: expected ${expectedSha256}, got ${actualSha256}`,
            );
        }

        bar.stop("Download complete");
    } catch (err) {
        bar.stop("Download failed");
        await fs.promises.rm(destination, { force: true });
        throw err;
    }
}
