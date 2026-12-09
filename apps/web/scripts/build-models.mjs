// Turns the raw Tripo exports in models-src/ into the small files the homepage loads from
// public/models/. Run: npm run models:build
// The textures are what weighs, so they become 1024 px WebP. The meshes stay as they are:
// they are small, and mesh compression would need a decoder in the browser.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTTextureWebP } from "@gltf-transform/extensions";

const SRC = path.resolve("models-src");
const OUT = path.resolve("public/models");
const SIZE = Number(process.env.MODEL_TEXTURE_SIZE || 1024);
// Only the models the homepage loads (src/components/scroll-scene-stage.ts). Other files in
// models-src/ are variants that are kept for later.
const USED = ["laptop", "server-rack", "padlock"];

fs.mkdirSync(OUT, { recursive: true });
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);

for (const file of fs.readdirSync(SRC).filter((name) => USED.includes(name.toLowerCase().replace(/\.+glb$/, "")))) {
  const doc = await io.read(path.join(SRC, file));
  doc.createExtension(EXTTextureWebP).setRequired(true);
  for (const texture of doc.getRoot().listTextures()) {
    const image = texture.getImage();
    if (!image) continue;
    const webp = await sharp(image)
      .resize(SIZE, SIZE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    texture.setImage(webp).setMimeType("image/webp");
  }
  // "server-rack..glb" and the like: one dot, lower case.
  const name = file.toLowerCase().replace(/\.+glb$/, ".glb");
  const target = path.join(OUT, name);
  await io.write(target, doc);
  const before = fs.statSync(path.join(SRC, file)).size;
  const after = fs.statSync(target).size;
  console.log(`${name}: ${(before / 1e6).toFixed(1)} MB -> ${(after / 1e6).toFixed(2)} MB`);
}
