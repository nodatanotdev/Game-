#!/usr/bin/env node
/* GLB → embedded JS: converts models/*.glb into jet-models.js
 * (window.__WPA_JET_MODELS) so the single-file build needs no runtime fetch
 * and stays compatible with the game's strict CSP (connect-src 'none').
 * Usage: node tools/glb2js.mjs   (run from games/warplane-action) */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const gameDir = dirname(dirname(fileURLToPath(import.meta.url)));
const modelsDir = join(gameDir, 'models');
const outFile = join(gameDir, 'jet-models.js');

const COMP_SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function parseGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB');
  let off = 12;
  let json = null, bin = null;
  while (off < buf.length) {
    const len = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  if (!json || !bin) throw new Error('missing GLB chunks');
  if (json.extensionsRequired && json.extensionsRequired.length) {
    const unsupported = json.extensionsRequired.filter(e => e !== 'KHR_materials_unlit');
    if (unsupported.length) throw new Error('unsupported extensions: ' + unsupported.join(','));
  }
  return { json, bin };
}

function readAccessor(json, bin, idx) {
  const acc = json.accessors[idx];
  const count = acc.count;
  const comps = TYPE_COUNT[acc.type];
  const compSize = COMP_SIZE[acc.componentType];
  const nBytes = count * comps * compSize;
  let src;
  if (acc.bufferView === undefined || acc.bufferView === null) {
    src = Buffer.alloc(nBytes); // zero-filled
  } else {
    const bv = json.bufferViews[acc.bufferView];
    const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride || 0;
    if (!stride || stride === comps * compSize) {
      src = bin.subarray(start, start + nBytes);
    } else {
      // de-interleave
      src = Buffer.alloc(nBytes);
      for (let i = 0; i < count; i++) {
        bin.copy(src, i * comps * compSize, start + i * stride, start + i * stride + comps * compSize);
      }
    }
  }
  return { data: src, componentType: acc.componentType, comps, count };
}

function convert(file) {
  const { json, bin } = parseGlb(readFileSync(file));
  const images = (json.images || []).map(img => {
    if (img.uri && img.uri.startsWith('data:')) return img.uri;
    if (img.bufferView === undefined) return null;
    const bv = json.bufferViews[img.bufferView];
    const bytes = bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    const mime = img.mimeType || 'image/png';
    return `data:${mime};base64,${bytes.toString('base64')}`;
  });

  const materials = (json.materials || []).map(mat => {
    const pbr = mat.pbrMetallicRoughness || {};
    const color = pbr.baseColorFactor || [1, 1, 1, 1];
    let map = null;
    if (pbr.baseColorTexture && images[pbr.baseColorTexture.index]) map = images[pbr.baseColorTexture.index];
    return {
      color: color.map(v => Math.round(v * 1000) / 1000),
      metal: pbr.metallicFactor !== undefined ? pbr.metallicFactor : 1,
      rough: pbr.roughnessFactor !== undefined ? pbr.roughnessFactor : 1,
      map
    };
  });
  if (!materials.length) materials.push({ color: [0.7, 0.72, 0.75, 1], metal: 0.4, rough: 0.5, map: null });

  const meshes = (json.meshes || []).map(mesh =>
    (mesh.primitives || []).map(prim => {
      if ((prim.mode !== undefined && prim.mode !== 4) || !prim.attributes || prim.attributes.POSITION === undefined) return null;
      const pos = readAccessor(json, bin, prim.attributes.POSITION);
      const norm = prim.attributes.NORMAL !== undefined ? readAccessor(json, bin, prim.attributes.NORMAL) : null;
      const uv = prim.attributes.TEXCOORD_0 !== undefined ? readAccessor(json, bin, prim.attributes.TEXCOORD_0) : null;
      let idx = null, idxType = 0;
      if (prim.indices !== undefined) {
        const ia = readAccessor(json, bin, prim.indices);
        idx = ia.data; idxType = ia.componentType;
      }
      return {
        pos: pos.data.toString('base64'),
        norm: norm ? norm.data.toString('base64') : null,
        uv: uv ? uv.data.toString('base64') : null,
        idx: idx ? idx.toString('base64') : null,
        idxType,
        mat: prim.material !== undefined ? prim.material : 0
      };
    }).filter(Boolean)
  ).map(list => (list.length ? list : null)).filter(Boolean);

  // flatten node hierarchy into array; wrap multi-root in synthetic root
  const nodes = [];
  function pushNode(n) {
    const i = nodes.length;
    nodes.push({
      t: n.translation || null,
      r: n.rotation || null,
      s: n.scale || null,
      mesh: n.mesh !== undefined ? n.mesh : null,
      children: []
    });
    if (n.children) nodes[i].children = n.children.map((ci) => pushNode(json.nodes[ci]));
    return i;
  }
  const scene = json.scenes && json.scene !== undefined ? json.scenes[json.scene] : null;
  const roots = scene && scene.nodes ? scene.nodes : (json.nodes || []).map((_, i) => i);
  let root;
  if (roots.length === 1 && json.nodes[roots[0]].mesh !== undefined) {
    root = pushNode(json.nodes[roots[0]]);
  } else {
    // synthetic root whose children are copies of top-level nodes
    const childIdx = roots.map(ri => pushNode(json.nodes[ri]));
    nodes.push({ t: null, r: null, s: null, mesh: null, children: childIdx });
    root = nodes.length - 1;
  }
  return { nodes, root, meshes, materials };
}

const out = {};
for (const f of readdirSync(modelsDir).filter(f => f.endsWith('.glb')).sort()) {
  const key = f.replace(/\.glb$/, '');
  try {
    out[key] = convert(join(modelsDir, f));
    const tris = out[key].meshes.flat().reduce((s, p) => s + (p.idx ? 0 : 0), 0);
    console.log(`converted ${f}: nodes=${out[key].nodes.length} meshes=${out[key].meshes.length} mats=${out[key].materials.length}`);
  } catch (e) {
    console.error(`SKIP ${f}: ${e.message}`);
  }
}

const banner = `/* AUTO-GENERATED by tools/glb2js.mjs — do not edit by hand.
 * Embedded CC0 fighter jet models (see models/ATTRIBUTION.md).
 * Converted from models/*.glb so the build stays a single CSP-safe file. */
window.__WPA_JET_MODELS = `;
writeFileSync(outFile, banner + JSON.stringify(out) + ';\n');
console.log(`wrote ${outFile} (${readFileSync(outFile).length} bytes)`);
