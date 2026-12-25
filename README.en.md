<p align="center">
  <img src="web/public/logo.svg" width="88" alt="Xinghuo Canvas">
</p>

<h1 align="center">Xinghuo Canvas</h1>

<p align="center">An AI visual creation workbench for image and video work</p>

<p align="center"><a href="README.md">简体中文</a> | English</p>

---

## What is this

Xinghuo Canvas is an AI visual creation workbench that runs in your browser. It puts a freeform canvas, node orchestration, image and video generation, reference-image editing, a prompt library, and an asset library in one interface, so a piece of work stays on the canvas from start to finish.

Models come through the preset [ai.xhcyai.org](https://ai.xhcyai.org) relay: no need to hunt for a provider or fill in a Base URL — enter an API key and you are ready, and the models your key can use sync into the canvas automatically. The canvas itself does not collect payment and does not record your key (the key stays in your browser's local storage).

### Models and pricing: ai.xhcyai.org

Xinghuo Canvas presets [ai.xhcyai.org](https://ai.xhcyai.org) as its model relay. Image, video, text, and audio models all sit under one key: create a key at ai.xhcyai.org, paste it into the canvas Settings, and the model list syncs automatically — pick a model and generate, with billing settled in your ai.xhcyai.org account.

Example public prices (see the [model plaza](https://ai.xhcyai.org/models) for live listings):

- Nano Banana 3: ¥0.16/image at 1K / 2K, ¥0.30/image at 4K, ¥0.40/image at 8K
- MAGI-2 (1080p, native audio): ¥0.65/second
- Kling 4.5 Preview: from ¥1.40/second

Promotions follow the announcements on ai.xhcyai.org.
<!-- Promotion placeholder: campaign name / discount or credit / eligible models / dates to be filled in once confirmed; no specific figures until then. -->

## Main capabilities

**Canvas**

- Freeform canvas: arrange nodes, connect, group, box-select, undo/redo, minimap, shortcuts
- Generation results flow along connections into downstream nodes, chaining into workflows
- Plugin mechanism for custom node types

**Images**

- Text-to-image, multi-reference editing, mask-based inpainting
- Crop, slice, local upscale, AI multi-angle, reverse prompt extraction

**Video**

- Text-to-video, image-to-video, first/last frame, multi-asset reference
- Task resume (keep waiting after a refresh), first/last frame extraction

**More**

- Audio generation (TTS)
- Asset library, prompt library, generation history
- Canvas project zip import/export

## Quick start

Requires Node 20 or later.

```bash
cd web
npm install
npm run dev
```

Open `http://localhost:3000`, go to Settings in the top right, and enter the API key you created at [ai.xhcyai.org](https://ai.xhcyai.org) to start generating (the endpoint is preset and models sync automatically).

Or use Docker:

```bash
docker compose up -d
```

## Model access

- The canvas presets the [ai.xhcyai.org](https://ai.xhcyai.org) relay; configuration is just the API key, the endpoint needs no changes
- The model list auto-syncs to what your key can use; image / video / text / audio models share one key
- Other provider settings imported from older versions are disabled and archived, and do not take part in generation

## Local Agent (optional)

`canvas-agent` is a local service that bridges the canvas to Codex / Claude Code, letting an external agent read the canvas, add or remove nodes, and trigger generation.

Generation works without it; it is an advanced option.

## Repository layout

| Directory | Purpose |
| --- | --- |
| `web/` | Frontend app (Vite + React + Ant Design + Tailwind) |
| `canvas-agent/` | Local Agent service, optional |
| `canvas-proxy/` | Local CORS proxy, optional |
| `plugins/` | Canvas plugins and plugin SDK |
| `docs/` | User and developer documentation |

## Data storage

- Canvas, settings, asset metadata: browser local storage (IndexedDB / localStorage)
- Image and video binaries: browser local storage
- No server database. Use project zip import/export to move between devices

## License

Free for non-commercial use; commercial use requires authorization — see [LICENSE](LICENSE). Personal study, research, self-use (local installation), and non-profit use may use and modify this project for free; before using it in a commercial product, paid service, or business activity, email 2829071970@qq.com for written authorization. This project includes upstream and third-party open-source code under the MIT license; their original copyright notices are retained in the appendix of LICENSE. The earlier MIT-licensed v1.0.0 is unaffected.
