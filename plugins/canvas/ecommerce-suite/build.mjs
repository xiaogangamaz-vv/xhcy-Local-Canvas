import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(root, "..", "..", "..");
const esbuildUrl = pathToFileURL(join(repoRoot, "web", "node_modules", "esbuild", "lib", "main.js")).href;
const { build, context } = await import(esbuildUrl);

const name = "ecommerce-suite";
const distDir = join(root, "dist");
const publicDir = join(repoRoot, "web", "public", "plugins");
const watch = process.argv.includes("--watch");
const entry = join(root, "src", "index.tsx");

const syncToPublic = {
    name: "sync-to-public",
    setup(builder) {
        builder.onEnd(async (result) => {
            if (result.errors.length) return;
            await mkdir(publicDir, { recursive: true });
            // Overwrite in place instead of cp(): replacing the file via copy can fail on Windows
            // when the destination is locked or being watched by the dev server.
            await writeFile(join(publicDir, `${name}.js`), await readFile(join(distDir, `${name}.js`)));
            const indexPath = join(publicDir, "index.json");
            let list = [];
            try {
                const parsed = JSON.parse(await readFile(indexPath, "utf8"));
                if (Array.isArray(parsed)) list = parsed;
            } catch {
                // create new index.json
            }
            const entryUrl = `/plugins/${name}.js`;
            if (!list.includes(entryUrl)) {
                list.push(entryUrl);
                await writeFile(indexPath, JSON.stringify(list, null, 2) + "\n");
            }
            console.log(`[${name}] synced -> web/public/plugins/${name}.js`);
        });
    },
};

const options = {
    entryPoints: [entry],
    outfile: join(distDir, `${name}.js`),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2020",
    jsx: "transform",
    jsxFactory: "__ic_h",
    jsxFragment: "__ic_frag",
    tsconfigRaw: JSON.stringify({
        compilerOptions: {
            jsx: "react",
            jsxFactory: "__ic_h",
            jsxFragmentFactory: "__ic_frag",
        },
    }),
    inject: [join(root, "src", "runtime-react.ts")],
    loader: { ".ts": "ts", ".tsx": "tsx", ".css": "text" },
    external: ["react", "react-dom"],
    minify: !watch,
    plugins: [syncToPublic],
};

if (watch) {
    const ctx = await context(options);
    await ctx.watch();
    console.log(`[${name}] watching src/ ...`);
} else {
    await build(options);
    console.log(`[${name}] built -> dist/${name}.js`);
}
