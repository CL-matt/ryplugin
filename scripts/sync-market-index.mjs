import fs from 'node:fs/promises';

async function main() {
    const [indexPath, manifestPath] = process.argv.slice(2);
    if (!indexPath || !manifestPath) {
        throw new Error('用法: node scripts/sync-market-index.mjs <index.json> <manifest.json>');
    }
    const indexData = JSON.parse(await fs.readFile(indexPath, 'utf8'));
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    if (!Array.isArray(indexData.plugins)) {
        throw new Error('市场 index.json 缺少 plugins 数组');
    }

    const extraFiles = (manifest.files || [])
        .map((item) => item.path)
        .filter((file) => file && file !== manifest.entry?.file);

    const entry = {
        id: manifest.id,
        name: manifest.display?.name || manifest.id,
        description: manifest.display?.detail || '',
        version: manifest.version,
        publisher: manifest.publisher || '',
        license: manifest.license || 'MIT',
        path: `plugins/${manifest.id}`,
        entry: { file: manifest.entry?.file || 'plugin.cjs' },
        files: extraFiles,
    };

    const existingIndex = indexData.plugins.findIndex((item) => item?.id === manifest.id);
    if (existingIndex >= 0) {
        indexData.plugins[existingIndex] = {
            ...indexData.plugins[existingIndex],
            ...entry,
        };
    } else {
        indexData.plugins.push(entry);
    }

    await fs.writeFile(indexPath, JSON.stringify(indexData, null, 4) + '\n', 'utf8');
    console.log(`已同步市场索引 ${entry.id}@${entry.version}`);
}

main().catch((error) => {
    console.error(error.message);
    process.exit(1);
});
