import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createStoneTextures } from './proceduralBlocks';

interface RendererContext {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  keyLight: THREE.DirectionalLight;
  material: THREE.MeshStandardMaterial;
  heightUniforms: {
    uMinY: { value: number };
    uMaxY: { value: number };
  };
  isSoftwareGl: boolean;
}

let sharedCtx: RendererContext | null = null;
const spriteCache = new WeakMap<THREE.BufferGeometry, Map<string, HTMLCanvasElement>>();
const thumbUrlCache = new WeakMap<THREE.BufferGeometry, Map<string, string>>();

function detectSoftwareGl(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function getOrCreateRendererContext(): RendererContext | null {
  if (sharedCtx) return sharedCtx;

  try {
    const isSoftwareGl = detectSoftwareGl();
    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: !isSoftwareGl,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();

    // Studio environment map for crisp stone & bevel specular readability
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    // Warm/cool top-down architectural lighting rig that accentuates walls, stairs, & stone reliefs
    const hemiLight = new THREE.HemisphereLight('#d6e6ff', '#1b1f29', 0.9);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#fff2dd', 1.9);
    keyLight.position.set(-75, 160, -65);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.bias = -0.0006;
    keyLight.shadow.normalBias = 0.03;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#9ec5fe', 0.65);
    rimLight.position.set(85, 105, 80);
    scene.add(rimLight);

    // Orthographic camera looking dead-straight down (-Y) with North (-Z) at the top of the sprite
    const camera = new THREE.OrthographicCamera(-17.5, 17.5, 17.5, -17.5, 1, 2000);
    camera.up.set(0, 0, -1);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const stoneTextures = createStoneTextures(maxAniso);

    const heightUniforms = {
      uMinY: { value: 0 },
      uMaxY: { value: 50 },
    };

    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#78808c'),
      map: stoneTextures.map,
      roughnessMap: stoneTextures.roughnessMap,
      roughness: 0.78,
      metalness: 0.08,
    });

    // Subtle elevation-based relief shading so raised wall crowns & ridges pop clearly over recessed floors
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uMinY = heightUniforms.uMinY;
      shader.uniforms.uMaxY = heightUniforms.uMaxY;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vTopDownY;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vTopDownY = position.y;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uMinY;
          uniform float uMaxY;
          varying float vTopDownY;`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float hSpan = max(uMaxY - uMinY, 4.0);
          float hFrac = clamp((vTopDownY - uMinY) / hSpan, 0.0, 1.0);
          float reliefShade = mix(0.74, 1.20, smoothstep(0.0, 1.0, hFrac));
          diffuseColor.rgb *= reliefShade;`
        );
    };

    sharedCtx = {
      renderer,
      scene,
      camera,
      keyLight,
      material,
      heightUniforms,
      isSoftwareGl,
    };
    return sharedCtx;
  } catch (err) {
    console.warn('Top-down WebGL sprite renderer unavailable:', err);
    return null;
  }
}

/**
 * Renders and caches an exact, millimeter-accurate orthographic top-down shaded image
 * of a Dungeon Blocks BufferGeometry (aligned to +X right, +Z down so rotation matches 3D).
 */
export function getTopDownBlockSprite(
  geometry: THREE.BufferGeometry,
  cellsX: number,
  cellsZ: number,
  cellSizeMm: number,
  colorHex: string
): HTMLCanvasElement | null {
  const safeCellsX = Math.max(1, cellsX);
  const safeCellsZ = Math.max(1, cellsZ);
  const safeCellMm = Math.max(10, cellSizeMm);
  const normalizedHex = (colorHex || '#78808c').toLowerCase();
  const key = `${safeCellsX}x${safeCellsZ}:${safeCellMm.toFixed(2)}:${normalizedHex}`;

  let geomMap = spriteCache.get(geometry);
  if (geomMap?.has(key)) {
    return geomMap.get(key)!;
  }

  const ctx = getOrCreateRendererContext();
  if (!ctx) return null;

  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return null;

  // Target crisp resolution (192px per cell, capped at 512px max dimension for XL multi-cell pieces)
  const maxSpan = Math.max(safeCellsX, safeCellsZ);
  const pxPerCell = Math.max(96, Math.min(192, Math.floor(512 / maxSpan)));
  const widthPx = Math.max(64, Math.round(safeCellsX * pxPerCell));
  const heightPx = Math.max(64, Math.round(safeCellsZ * pxPerCell));

  const halfW = (safeCellsX * safeCellMm) / 2;
  const halfD = (safeCellsZ * safeCellMm) / 2;
  const maxY = Math.max(10, box.max.y);
  const minY = box.min.y;

  ctx.renderer.setSize(widthPx, heightPx, false);

  ctx.camera.left = -halfW;
  ctx.camera.right = halfW;
  ctx.camera.top = halfD;
  ctx.camera.bottom = -halfD;
  ctx.camera.near = 1;
  ctx.camera.far = maxY + 600;
  ctx.camera.position.set(0, maxY + 250, 0);
  ctx.camera.lookAt(0, 0, 0);
  ctx.camera.updateProjectionMatrix();

  // Fit shadow frustum tightly around this single block for razor-sharp self-shadows
  const shadowExtent = Math.max(halfW, halfD) * 1.45;
  ctx.keyLight.position.set(-shadowExtent * 1.15, maxY + shadowExtent * 2.1, -shadowExtent * 1.0);
  ctx.keyLight.shadow.camera.left = -shadowExtent;
  ctx.keyLight.shadow.camera.right = shadowExtent;
  ctx.keyLight.shadow.camera.top = shadowExtent;
  ctx.keyLight.shadow.camera.bottom = -shadowExtent;
  ctx.keyLight.shadow.camera.near = 10;
  ctx.keyLight.shadow.camera.far = maxY + shadowExtent * 5.0;
  ctx.keyLight.shadow.camera.updateProjectionMatrix();

  ctx.material.color.set(normalizedHex);
  ctx.heightUniforms.uMinY.value = minY;
  ctx.heightUniforms.uMaxY.value = maxY;

  const mesh = new THREE.Mesh(geometry, ctx.material);
  mesh.castShadow = !ctx.isSoftwareGl;
  mesh.receiveShadow = !ctx.isSoftwareGl;
  ctx.scene.add(mesh);

  ctx.renderer.render(ctx.scene, ctx.camera);

  const outCanvas = document.createElement('canvas');
  outCanvas.width = widthPx;
  outCanvas.height = heightPx;
  const outCtx = outCanvas.getContext('2d');
  if (outCtx) {
    outCtx.drawImage(ctx.renderer.domElement, 0, 0, widthPx, heightPx);
  }

  ctx.scene.remove(mesh);

  if (!geomMap) {
    geomMap = new Map();
    spriteCache.set(geometry, geomMap);
  }
  geomMap.set(key, outCanvas);
  return outCanvas;
}

/**
 * Returns a cached PNG data URL of the top-down rendered part (for Block Library thumbnails).
 */
export function getTopDownBlockThumbnailUrl(
  geometry: THREE.BufferGeometry,
  cellsX: number,
  cellsZ: number,
  cellSizeMm: number,
  colorHex: string
): string | null {
  const key = `${cellsX}x${cellsZ}:${cellSizeMm.toFixed(2)}:${(colorHex || '#78808c').toLowerCase()}`;
  let urlMap = thumbUrlCache.get(geometry);
  if (urlMap?.has(key)) {
    return urlMap.get(key)!;
  }

  const sprite = getTopDownBlockSprite(geometry, cellsX, cellsZ, cellSizeMm, colorHex);
  if (!sprite) return null;

  const dataUrl = sprite.toDataURL('image/png');
  if (!urlMap) {
    urlMap = new Map();
    thumbUrlCache.set(geometry, urlMap);
  }
  urlMap.set(key, dataUrl);
  return dataUrl;
}
