import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rhineRoot = process.env.RHINE_ROOT
    ? path.resolve(process.env.RHINE_ROOT)
    : path.resolve(rootDir, '..', 'Rhine-Music-Database');
const { packPlugin, verifyPackage } = require(
    path.join(rhineRoot, 'MusicBridge', 'plugin-package.cjs'),
);

function sha256Hex(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function validateDependencies(directory, manifest, files) {
    const result = await esbuild.build({
        absWorkingDir: directory,
        entryPoints: [manifest.entry.file],
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node18',
        write: false,
        metafile: true,
        logLevel: 'silent',
    });
    const allowed = new Set(files);
    for (const filename of Object.keys(result.metafile.inputs)) {
        if (!allowed.has(filename)) {
            throw new Error(`插件入口依赖未包含在文件清单中: ${filename}`);
        }
    }
}

async function buildAndPack(pluginId) {
    const sourceDir = path.join(rootDir, pluginId);
    const manifestPath = path.join(sourceDir, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const entrySource = manifest.runtime?.sourceEntry || 'src/index.mjs';
    const entryOutput = manifest.entry?.file || 'plugin.cjs';

    const stageDir = path.join(rootDir, 'dist', pluginId);
    await fs.rm(stageDir, { recursive: true, force: true });
    await fs.mkdir(stageDir, { recursive: true });

    const outFile = path.join(stageDir, entryOutput);
    await esbuild.build({
        absWorkingDir: sourceDir,
        entryPoints: [entrySource],
        outfile: outFile,
        bundle: true,
        format: 'cjs',
        platform: 'node',
        target: 'node18',
        logLevel: 'info',
    });

    const bundleBytes = await fs.readFile(outFile);
    const entryMeta = {
        file: entryOutput,
        sha256: sha256Hex(bundleBytes),
        size: bundleBytes.length,
    };

    const fileEntries = [
        {
            path: entryOutput,
            sha256: entryMeta.sha256,
            size: entryMeta.size,
        },
    ];

    const extraCopies = [
        { src: path.join(rootDir, 'LICENSE'), dest: 'LICENSE' },
        { src: path.join(sourceDir, 'THIRD-PARTY-NOTICES.md'), dest: 'THIRD-PARTY-NOTICES.md' },
        { src: path.join(sourceDir, 'sbom.cdx.json'), dest: 'sbom.cdx.json' },
    ];
    for (const item of extraCopies) {
        let bytes;
        try {
            bytes = await fs.readFile(item.src);
        } catch (error) {
            if (error?.code === 'ENOENT') {
                continue;
            }
            throw error;
        }
        await fs.writeFile(path.join(stageDir, item.dest), bytes);
        fileEntries.push({
            path: item.dest,
            sha256: sha256Hex(bytes),
            size: bytes.length,
        });
    }

    const stagedManifest = {
        ...manifest,
        entry: entryMeta,
        files: fileEntries,
    };
    await fs.writeFile(
        path.join(stageDir, 'manifest.json'),
        JSON.stringify(stagedManifest, null, 4) + '\n',
        'utf8',
    );

    const archiveName = `${pluginId}-${manifest.version}.rhineplugin`;
    const archiveOut = path.join(rootDir, 'dist', archiveName);
    await packPlugin(stageDir, archiveOut, { validateDependencies });
    const verified = await verifyPackage(archiveOut);
    const archiveSha = sha256Hex(await fs.readFile(archiveOut));
    const checksumPath = `${archiveOut}.sha256`;
    await fs.writeFile(checksumPath, `${archiveSha}  ${archiveName}\n`, 'utf8');
    console.log(`已打包并验证 ${verified.manifest.id}@${verified.manifest.version} -> ${archiveOut}`);
    console.log(`SHA-256: ${archiveSha}`);
}

const pluginId = process.argv[2];
if (!pluginId) {
    console.error('用法: node scripts/build-plugin.mjs <plugin-id>');
    process.exit(1);
}

buildAndPack(pluginId).catch((error) => {
    console.error(error.stack || error.message);
    process.exit(1);
});
