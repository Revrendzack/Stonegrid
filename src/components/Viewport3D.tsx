import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Flame, ArrowUp, ArrowDown, Crosshair, RotateCcw } from 'lucide-react';
import type {
  AceFilamentSlot,
  BlockDefinition,
  DungeonFloor,
  FloorVisibilityMode,
  PlacedBlock,
  ToolMode,
  ViewMode,
} from '../types/dungeon';
import { createStoneTextures } from '../engine/proceduralBlocks';
import {
  computeBlockSeatYOnBase,
  DUNGEON_BLOCKS_SPEC,
} from '../engine/baseGenerator';

interface Viewport3DProps {
  viewMode: ViewMode; // '3d' | 'fp'
  cellSizeMm: number;
  floors: DungeonFloor[];
  activeFloorId: string;
  floorVisibility: FloorVisibilityMode;
  explodedFactor: number;
  placedBlocks: PlacedBlock[];
  blockMap: Map<string, BlockDefinition>;
  geometryMap: Map<string, THREE.BufferGeometry>;
  geometryVersion: number;
  activeBlockId: string | null;
  activeRotation: 0 | 1 | 2 | 3;
  toolMode: ToolMode;
  selectedBlockIds: Set<string>;
  aceSlots: AceFilamentSlot[];
  onPlaceCells: (cells: Array<{ gx: number; gz: number }>) => void;
  onEraseCells: (cells: Array<{ gx: number; gz: number }>) => void;
  onSelectIds: (ids: Set<string>, additive?: boolean) => void;
  onEyedropper: (blockId: string, rotation: 0 | 1 | 2 | 3) => void;
  onChangeActiveFloor: (floorId: string) => void;
}

// Pre-allocated math helpers outside render loop (zero GC)
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _hitPoint = new THREE.Vector3();
const _plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _fpForward = new THREE.Vector3();
const _fpRight = new THREE.Vector3();
const _fpUp = new THREE.Vector3(0, 1, 0);

function detectSoftwareGl(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

export const Viewport3D: React.FC<Viewport3DProps> = ({
  viewMode,
  cellSizeMm,
  floors,
  activeFloorId,
  floorVisibility,
  explodedFactor,
  placedBlocks,
  blockMap,
  geometryMap,
  geometryVersion,
  activeBlockId,
  activeRotation,
  toolMode,
  selectedBlockIds,
  aceSlots,
  onPlaceCells,
  onEraseCells,
  onSelectIds,
  onEyedropper,
  onChangeActiveFloor,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [torchOn, setTorchOn] = useState(true);
  const [fpLocked, setFpLocked] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  // Store latest props in refs so WebGL scene mounts once and never tears down on UI state changes
  const propsRef = useRef({
    viewMode,
    cellSizeMm,
    floors,
    activeFloorId,
    floorVisibility,
    explodedFactor,
    placedBlocks,
    blockMap,
    geometryMap,
    activeBlockId,
    activeRotation,
    toolMode,
    selectedBlockIds,
    aceSlots,
    onPlaceCells,
    onEraseCells,
    onSelectIds,
    onEyedropper,
    torchOn,
  });

  propsRef.current = {
    viewMode,
    cellSizeMm,
    floors,
    activeFloorId,
    floorVisibility,
    explodedFactor,
    placedBlocks,
    blockMap,
    geometryMap,
    activeBlockId,
    activeRotation,
    toolMode,
    selectedBlockIds,
    aceSlots,
    onPlaceCells,
    onEraseCells,
    onSelectIds,
    onEyedropper,
    torchOn,
  };

  // Internal imperative scene handles
  const sceneHandlesRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    blocksGroup: THREE.Group;
    ghostGroup: THREE.Group;
    gridHelper: THREE.GridHelper;
    torchLight: THREE.PointLight;
    keyLight: THREE.DirectionalLight;
    requestRender: () => void;
    rebuildBlocks: () => void;
    updateGhost: (gx: number | null, gz: number | null) => void;
    resetFpCamera: () => void;
    fpYaw: number;
    fpPitch: number;
    fpPos: THREE.Vector3;
    isSoftwareGl: boolean;
    stoneTextures: { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture };
  } | null>(null);

  // Helper: compute vertical Y position of each floor (in mm)
  const getFloorY = (floorId: string): number => {
    const { floors: fls, floorVisibility: vis, explodedFactor: exp } = propsRef.current;
    const sorted = [...fls].sort((a, b) => a.levelIndex - b.levelIndex);
    let y = 0;
    const explodeGap = vis === 'exploded' ? exp * 48 : 0;
    for (const f of sorted) {
      if (f.id === floorId) return y;
      y += f.heightMm + explodeGap;
    }
    return 0;
  };

  // Initialize Three.js WebGL scene ONCE
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = mount.clientWidth || 960;
    const height = mount.clientHeight || 640;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0E1015');
    scene.fog = new THREE.FogExp2('#0E1015', 0.00055);

    const camera = new THREE.PerspectiveCamera(50, width / height, 1.5, 4500);
    camera.position.set(220, 240, 260);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const handleContextRestored = () => {
      setContextLost(false);
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    // Mandatory studio environment map via RoomEnvironment
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    // Balanced 3-point warm/cool studio lighting
    const hemiLight = new THREE.HemisphereLight('#bfd4f2', '#262320', 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#fff1dc', 1.65);
    keyLight.position.set(220, 380, 180);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 20;
    keyLight.shadow.camera.far = 1400;
    keyLight.shadow.camera.left = -450;
    keyLight.shadow.camera.right = 450;
    keyLight.shadow.camera.top = 450;
    keyLight.shadow.camera.bottom = -450;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.03;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#93c5fd', 0.55);
    rimLight.position.set(-240, 160, -220);
    scene.add(rimLight);

    // Handheld First-Person Dungeon Torchlight
    const torchLight = new THREE.PointLight('#ff9b3d', 0, 280, 1.35);
    scene.add(torchLight);

    // Subtle grounding plane + architectural grid
    const groundMat = new THREE.MeshStandardMaterial({
      color: '#12151C',
      roughness: 0.92,
      metalness: 0.05,
    });
    const groundPlane = new THREE.Mesh(new THREE.PlaneGeometry(3600, 3600), groundMat);
    groundPlane.rotation.x = -Math.PI / 2;
    groundPlane.position.y = -0.4;
    groundPlane.receiveShadow = true;
    scene.add(groundPlane);

    const gridHelper = new THREE.GridHelper(
      propsRef.current.cellSizeMm * 32,
      32,
      '#4b5563',
      '#1e2430'
    );
    gridHelper.position.y = 0.05;
    scene.add(gridHelper);

    const blocksGroup = new THREE.Group();
    scene.add(blocksGroup);

    const ghostGroup = new THREE.Group();
    scene.add(ghostGroup);

    const domEl = renderer.domElement;
    const rawSetCapture = domEl.setPointerCapture?.bind(domEl);
    if (rawSetCapture) {
      domEl.setPointerCapture = (pointerId: number) => {
        try {
          rawSetCapture(pointerId);
        } catch {
          // Ignore InvalidStateError for inactive or synthetic pointer IDs
        }
      };
    }
    const rawReleaseCapture = domEl.releasePointerCapture?.bind(domEl);
    if (rawReleaseCapture) {
      domEl.releasePointerCapture = (pointerId: number) => {
        try {
          if (domEl.hasPointerCapture?.(pointerId)) {
            rawReleaseCapture(pointerId);
          }
        } catch {
          // Ignore InvalidStateError on pointer release
        }
      };
    }

    const controls = new OrbitControls(camera, domEl);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 40;
    controls.maxDistance = 1400;
    controls.target.set(0, 15, 0);
    controls.update();

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const stoneTextures = createStoneTextures(maxAniso);

    // Material cache per hex color + opacity variant
    const matCache = new Map<string, THREE.MeshStandardMaterial>();
    const getBlockMaterial = (hex: string, ghosted: boolean, selected: boolean) => {
      const key = `${hex}_${ghosted ? 'g' : 's'}_${selected ? 'sel' : 'n'}`;
      let mat = matCache.get(key);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(hex),
          map: stoneTextures.map,
          roughnessMap: stoneTextures.roughnessMap,
          roughness: 0.84,
          metalness: 0.08,
          transparent: ghosted,
          opacity: ghosted ? 0.24 : 1.0,
          emissive: selected ? new THREE.Color('#b45309') : new THREE.Color('#000000'),
          emissiveIntensity: selected ? 0.45 : 0,
        });
        matCache.set(key, mat);
      }
      return mat;
    };

    const ghostMaterial = new THREE.MeshStandardMaterial({
      color: '#F59E0B',
      transparent: true,
      opacity: 0.48,
      roughness: 0.5,
      depthWrite: false,
    });

    const selectionEdgeMat = new THREE.LineBasicMaterial({ color: '#F59E0B' });

    // On-demand render scheduler + paced software-WebGL fenceSync
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (disposed || propsRef.current.viewMode === 'fp') return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        controls.update();
        renderer.render(scene, camera);
        const done = () => {
          renderBusy = false;
          if (renderDirty) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    controls.addEventListener('change', requestRender);

    const rebuildBlocks = () => {
      // Clear previous meshes cleanly (dispose only generated overlays/auto-base, never shared geometryMap entries!)
      while (blocksGroup.children.length > 0) {
        const child = blocksGroup.children[0];
        blocksGroup.remove(child);
        if (child instanceof THREE.LineSegments) {
          child.geometry.dispose();
        } else if (child instanceof THREE.Mesh && child.userData?.isAutoBaseGrid) {
          child.geometry.dispose();
        }
      }

      const {
        placedBlocks: placed,
        blockMap: bMap,
        geometryMap: gMap,
        floors: fls,
        activeFloorId: actFloor,
        floorVisibility: vis,
        cellSizeMm: cellMm,
        selectedBlockIds: selIds,
        viewMode: vMode,
        aceSlots: currentAceSlots,
      } = propsRef.current;

      const aceColorBySlot = new Map(currentAceSlots.map((s) => [s.slot, s.color]));
      const sortedFloors = [...fls].sort((a, b) => a.levelIndex - b.levelIndex);
      const activeIdx = sortedFloors.findIndex((f) => f.id === actFloor);
      const floorIndexMap = new Map(sortedFloors.map((f, i) => [f.id, i]));

      // Move architectural grid to active floor height
      const activeY = getFloorY(actFloor);
      gridHelper.position.y = activeY + 0.05;
      gridHelper.visible = vMode !== 'fp';

      // Pre-scan all manually placed bases on every floor so blocks sit cleanly ON TOP of them
      const placedBaseTopByCell = new Map<string, number>();
      for (const pb of placed) {
        const def = bMap.get(pb.blockId);
        if (!def || def.category !== 'base') continue;
        const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
        const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
        const baseTopH = def.heightMm > 0 ? def.heightMm : DUNGEON_BLOCKS_SPEC.gridHeightMm;
        for (let dx = 0; dx < effX; dx++) {
          for (let dz = 0; dz < effZ; dz++) {
            const key = `${pb.floorId}:${pb.gx + dx},${pb.gz + dz}`;
            placedBaseTopByCell.set(key, Math.max(placedBaseTopByCell.get(key) ?? 0, baseTopH));
          }
        }
      }

      for (const pb of placed) {
        const fIdx = floorIndexMap.get(pb.floorId) ?? 0;
        let ghosted = false;

        if (vMode !== 'fp') {
          if (vis === 'active' && pb.floorId !== actFloor) continue;
          if (vis === 'ghost-below') {
            if (fIdx > activeIdx) continue;
            if (fIdx < activeIdx) ghosted = true;
          }
          if (vis === 'stack' && fIdx > activeIdx) continue;
        }

        const def = bMap.get(pb.blockId);
        const geom = gMap.get(pb.blockId);
        if (!def || !geom) continue;

        const isSel = selIds.has(pb.id);
        const slotColor =
          def.category === 'base'
            ? def.color
            : aceColorBySlot.get(pb.filamentSlot ?? def.defaultFilamentSlot ?? 1) ?? def.color;
        const mat = getBlockMaterial(slotColor, ghosted, isSel);
        const mesh = new THREE.Mesh(geom, mat);
        mesh.castShadow = !isSoftwareGl && !ghosted;
        mesh.receiveShadow = !ghosted;

        const effX = pb.rotation % 2 === 0 ? def.cellsX : def.cellsZ;
        const effZ = pb.rotation % 2 === 0 ? def.cellsZ : def.cellsX;
        const worldX = (pb.gx + effX / 2) * cellMm;
        const worldZ = (pb.gz + effZ / 2) * cellMm;

        // If a manually placed base sits under this block, drop the block cleanly into/flush on top of that base.
        // Standalone blocks without a placed base rest cleanly at Y=0 with no auto-spawned 1x1 base.
        let seatOffset = 0;
        if (def.category !== 'base') {
          let maxPlacedBaseH = 0;
          for (let dx = 0; dx < effX; dx++) {
            for (let dz = 0; dz < effZ; dz++) {
              const h = placedBaseTopByCell.get(`${pb.floorId}:${pb.gx + dx},${pb.gz + dz}`) ?? 0;
              if (h > maxPlacedBaseH) maxPlacedBaseH = h;
            }
          }
          if (maxPlacedBaseH > 0) {
            seatOffset = computeBlockSeatYOnBase(geom, def.cellsX, def.cellsZ, cellMm, maxPlacedBaseH);
          }
        }
        const worldY = getFloorY(pb.floorId) + seatOffset + (pb.elevationOffsetMm ?? 0);

        mesh.position.set(worldX, worldY, worldZ);
        mesh.rotation.y = -pb.rotation * (Math.PI / 2);
        mesh.userData = { placedBlockId: pb.id, floorId: pb.floorId, gx: pb.gx, gz: pb.gz };
        blocksGroup.add(mesh);

        if (isSel) {
          const boxGeom = new THREE.BoxGeometry(
            Math.max(def.widthMm, cellMm * def.cellsX) + 1.4,
            Math.max(def.heightMm, 8) + 1.4,
            Math.max(def.depthMm, cellMm * def.cellsZ) + 1.4
          );
          const edges = new THREE.EdgesGeometry(boxGeom);
          boxGeom.dispose();
          const wire = new THREE.LineSegments(edges, selectionEdgeMat);
          wire.position.set(worldX, worldY + Math.max(def.heightMm, 8) / 2, worldZ);
          wire.rotation.y = -pb.rotation * (Math.PI / 2);
          blocksGroup.add(wire);
        }
      }

      requestRender();
    };

    const updateGhost = (gx: number | null, gz: number | null) => {
      while (ghostGroup.children.length > 0) {
        ghostGroup.remove(ghostGroup.children[0]);
      }

      const {
        viewMode: vMode,
        toolMode: tMode,
        activeBlockId: actBlock,
        activeRotation: actRot,
        activeFloorId: actFloor,
        placedBlocks: placed,
        blockMap: bMap,
        geometryMap: gMap,
        cellSizeMm: cellMm,
      } = propsRef.current;

      if (vMode !== '3d' || gx === null || gz === null || tMode !== 'paint' || !actBlock) {
        requestRender();
        return;
      }

      const def = bMap.get(actBlock);
      const geom = gMap.get(actBlock);
      if (!def || !geom) {
        requestRender();
        return;
      }

      const effX = actRot % 2 === 0 ? def.cellsX : def.cellsZ;
      const effZ = actRot % 2 === 0 ? def.cellsZ : def.cellsX;

      // Preview non-base blocks seated cleanly on any manually placed base underneath
      let ghostLiftY = 0;
      if (def.category !== 'base') {
        let placedBaseH = 0;
        for (const pb of placed) {
          if (pb.floorId !== actFloor) continue;
          const bDef = bMap.get(pb.blockId);
          if (!bDef || bDef.category !== 'base') continue;
          const bEffX = pb.rotation % 2 === 0 ? bDef.cellsX : bDef.cellsZ;
          const bEffZ = pb.rotation % 2 === 0 ? bDef.cellsZ : bDef.cellsX;
          const overlaps =
            gx < pb.gx + bEffX &&
            gx + effX > pb.gx &&
            gz < pb.gz + bEffZ &&
            gz + effZ > pb.gz;
          if (overlaps) {
            const h = bDef.heightMm > 0 ? bDef.heightMm : DUNGEON_BLOCKS_SPEC.gridHeightMm;
            if (h > placedBaseH) placedBaseH = h;
          }
        }
        if (placedBaseH > 0) {
          ghostLiftY = computeBlockSeatYOnBase(geom, def.cellsX, def.cellsZ, cellMm, placedBaseH);
        }
      }

      const ghostMesh = new THREE.Mesh(geom, ghostMaterial);
      ghostMesh.position.set(
        (gx + effX / 2) * cellMm,
        getFloorY(actFloor) + ghostLiftY + 0.2,
        (gz + effZ / 2) * cellMm
      );
      ghostMesh.rotation.y = -actRot * (Math.PI / 2);
      ghostGroup.add(ghostMesh);
      requestRender();
    };

    // First-person state
    const fpPos = new THREE.Vector3(0, 32, 80);
    let fpYaw = 0;
    let fpPitch = -0.05;

    const resetFpCamera = () => {
      const { placedBlocks: placed, activeFloorId: actFloor, cellSizeMm: cellMm } = propsRef.current;
      const floorBlocks = placed.filter((b) => b.floorId === actFloor);
      const baseY = getFloorY(actFloor);
      if (floorBlocks.length > 0) {
        // Place explorer on the first floor block at miniature eye-height (32mm above base)
        const startBlock = floorBlocks[0];
        fpPos.set((startBlock.gx + 0.5) * cellMm, baseY + 32, (startBlock.gz + 0.5) * cellMm);
      } else {
        fpPos.set(cellMm * 0.5, baseY + 32, cellMm * 2.5);
      }
      fpYaw = 0;
      fpPitch = -0.04;
      if (sceneHandlesRef.current) {
        sceneHandlesRef.current.fpYaw = fpYaw;
        sceneHandlesRef.current.fpPitch = fpPitch;
      }
    };

    sceneHandlesRef.current = {
      scene,
      camera,
      renderer,
      controls,
      blocksGroup,
      ghostGroup,
      gridHelper,
      torchLight,
      keyLight,
      requestRender,
      rebuildBlocks,
      updateGhost,
      resetFpCamera,
      fpYaw,
      fpPitch,
      fpPos,
      isSoftwareGl,
      stoneTextures,
    };

    // Raycast helper for 3D Sculpting
    let pointerDownPos = { x: 0, y: 0 };
    let lastHoverTime = 0;

    const raycastFloorCell = (clientX: number, clientY: number): { gx: number; gz: number } | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_ndc, camera);
      const floorY = getFloorY(propsRef.current.activeFloorId);
      _plane.setComponents(0, 1, 0, -floorY);
      if (_raycaster.ray.intersectPlane(_plane, _hitPoint)) {
        const cellMm = propsRef.current.cellSizeMm;
        return {
          gx: Math.floor(_hitPoint.x / cellMm),
          gz: Math.floor(_hitPoint.z / cellMm),
        };
      }
      return null;
    };

    // First-person drag-look & keyboard tracking
    const keysPressed = new Set<string>();
    let isFpDragging = false;
    let lastMouseX = 0;
    let lastMouseY = 0;

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
      if (propsRef.current.viewMode === 'fp' && e.button === 0) {
        isFpDragging = true;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (propsRef.current.viewMode === 'fp') {
        const handles = sceneHandlesRef.current;
        if (!handles) return;
        if (document.pointerLockElement === renderer.domElement) {
          handles.fpYaw -= e.movementX * 0.0024;
          handles.fpPitch = THREE.MathUtils.clamp(
            handles.fpPitch - e.movementY * 0.0024,
            -Math.PI / 2.3,
            Math.PI / 2.3
          );
        } else if (isFpDragging) {
          const dx = e.clientX - lastMouseX;
          const dy = e.clientY - lastMouseY;
          lastMouseX = e.clientX;
          lastMouseY = e.clientY;
          handles.fpYaw -= dx * 0.0045;
          handles.fpPitch = THREE.MathUtils.clamp(
            handles.fpPitch - dy * 0.0045,
            -Math.PI / 2.3,
            Math.PI / 2.3
          );
        }
        return;
      }

      // Throttle hover raycast in 3D Sculpt mode
      const now = performance.now();
      if (now - lastHoverTime < 36) return;
      lastHoverTime = now;
      if (propsRef.current.toolMode === 'paint') {
        const cell = raycastFloorCell(e.clientX, e.clientY);
        updateGhost(cell ? cell.gx : null, cell ? cell.gz : null);
      } else {
        updateGhost(null, null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (propsRef.current.viewMode === 'fp') {
        isFpDragging = false;
        return;
      }
      if (e.button !== 0) return;

      // Ignore orbit drags
      const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
      if (dist > 6) return;

      const tMode = propsRef.current.toolMode;
      const rect = renderer.domElement.getBoundingClientRect();
      _ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_ndc, camera);

      if (tMode === 'select' || tMode === 'eyedropper' || tMode === 'erase') {
        const hits = _raycaster.intersectObjects(blocksGroup.children, false);
        const meshHit = hits.find((h) => h.object.userData?.placedBlockId);
        if (meshHit) {
          const placedId = meshHit.object.userData.placedBlockId as string;
          const found = propsRef.current.placedBlocks.find((b) => b.id === placedId);
          if (tMode === 'select') {
            propsRef.current.onSelectIds(new Set([placedId]), e.shiftKey);
          } else if (tMode === 'eyedropper' && found) {
            propsRef.current.onEyedropper(found.blockId, found.rotation);
          } else if (tMode === 'erase' && found) {
            propsRef.current.onEraseCells([{ gx: found.gx, gz: found.gz }]);
          }
          return;
        }
        if (tMode === 'select' && !e.shiftKey) {
          propsRef.current.onSelectIds(new Set(), false);
        }
      }

      if (tMode === 'paint' || tMode === 'rect' || tMode === 'line') {
        const cell = raycastFloorCell(e.clientX, e.clientY);
        if (cell) {
          propsRef.current.onPlaceCells([cell]);
        }
      } else if (tMode === 'erase') {
        const cell = raycastFloorCell(e.clientX, e.clientY);
        if (cell) {
          propsRef.current.onEraseCells([cell]);
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        return;
      }
      keysPressed.add(e.code);
      if (propsRef.current.viewMode === 'fp' && e.code === 'KeyF') {
        setTorchOn((t) => !t);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysPressed.delete(e.code);
    };

    const onPointerLockChange = () => {
      setFpLocked(document.pointerLockElement === renderer.domElement);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    document.addEventListener('pointerlockchange', onPointerLockChange);

    // First-person animation loop (runs ONLY while viewMode === 'fp')
    const clock = new THREE.Clock();
    let fpLoopActive = false;

    const fpTick = () => {
      if (disposed || propsRef.current.viewMode !== 'fp') {
        fpLoopActive = false;
        return;
      }

      const handles = sceneHandlesRef.current;
      if (!handles) return;
      const dt = Math.min(clock.getDelta(), 0.08);
      const elapsed = clock.getElapsedTime();

      const speed = (keysPressed.has('ShiftLeft') || keysPressed.has('ShiftRight') ? 165 : 95) * dt;
      _fpForward.set(-Math.sin(handles.fpYaw), 0, -Math.cos(handles.fpYaw)).normalize();
      _fpRight.crossVectors(_fpForward, _fpUp).normalize();

      if (keysPressed.has('KeyW') || keysPressed.has('ArrowUp')) {
        handles.fpPos.addScaledVector(_fpForward, speed);
      }
      if (keysPressed.has('KeyS') || keysPressed.has('ArrowDown')) {
        handles.fpPos.addScaledVector(_fpForward, -speed);
      }
      if (keysPressed.has('KeyD') || keysPressed.has('ArrowRight')) {
        handles.fpPos.addScaledVector(_fpRight, speed);
      }
      if (keysPressed.has('KeyA') || keysPressed.has('ArrowLeft')) {
        handles.fpPos.addScaledVector(_fpRight, -speed);
      }

      // Smoothly damp explorer eye height to active floor level
      const targetEyeY = getFloorY(propsRef.current.activeFloorId) + 32;
      handles.fpPos.y = THREE.MathUtils.damp(handles.fpPos.y, targetEyeY, 8, dt);

      camera.position.copy(handles.fpPos);
      camera.rotation.order = 'YXZ';
      camera.rotation.y = handles.fpYaw;
      camera.rotation.x = handles.fpPitch;
      camera.rotation.z = 0;

      // Subtle dungeon torch flicker in first-person mode
      if (propsRef.current.torchOn) {
        const flicker = 1 + Math.sin(elapsed * 11.3) * 0.06 + Math.sin(elapsed * 23.7) * 0.04;
        torchLight.intensity = 900 * flicker;
        torchLight.position.set(
          handles.fpPos.x + _fpRight.x * 7 + _fpForward.x * 9,
          handles.fpPos.y - 3,
          handles.fpPos.z + _fpRight.z * 7 + _fpForward.z * 9
        );
      } else {
        torchLight.intensity = 0;
      }

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(fpTick);
      } else {
        frameId = requestAnimationFrame(fpTick);
      }
    };

    const startFpLoopIfNeeded = () => {
      if (propsRef.current.viewMode === 'fp' && !fpLoopActive) {
        fpLoopActive = true;
        clock.getDelta();
        fpTick();
      }
    };

    // Attach loop starter onto handles via resize/effect sync
    const syncInterval = window.setInterval(() => {
      if (propsRef.current.viewMode === 'fp' && !fpLoopActive) {
        startFpLoopIfNeeded();
      }
    }, 120);

    // Resize observer
    const ro = new ResizeObserver(() => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (w === 0 || h === 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    });
    ro.observe(mount);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    rebuildBlocks();

    return () => {
      disposed = true;
      window.clearInterval(syncInterval);
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      controls.removeEventListener('change', requestRender);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      if (document.pointerLockElement === renderer.domElement) {
        document.exitPointerLock();
      }
      matCache.forEach((m) => m.dispose());
      ghostMaterial.dispose();
      selectionEdgeMat.dispose();
      groundMat.dispose();
      groundPlane.geometry.dispose();
      stoneTextures.map.dispose();
      stoneTextures.roughnessMap.dispose();
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
      sceneHandlesRef.current = null;
    };
  }, []);

  // Switch cleanly between 3D Orbit Sculpting & First-Person Explorer
  useEffect(() => {
    const handles = sceneHandlesRef.current;
    if (!handles) return;

    if (viewMode === 'fp') {
      handles.controls.enabled = false;
      handles.ghostGroup.visible = false;
      handles.gridHelper.visible = false;
      handles.scene.fog = new THREE.FogExp2('#0B0C10', 0.0024);
      handles.keyLight.intensity = 0.65;
      handles.camera.fov = 68;
      handles.camera.updateProjectionMatrix();
      handles.resetFpCamera();
    } else {
      if (document.pointerLockElement === handles.renderer.domElement) {
        document.exitPointerLock();
      }
      handles.controls.enabled = true;
      handles.ghostGroup.visible = true;
      handles.gridHelper.visible = true;
      handles.torchLight.intensity = 0;
      handles.scene.fog = new THREE.FogExp2('#0E1015', 0.00055);
      handles.keyLight.intensity = 1.65;
      handles.camera.fov = 50;
      handles.camera.position.set(220, 240, 260);
      handles.controls.target.set(0, 15, 0);
      handles.camera.updateProjectionMatrix();
      handles.controls.update();
    }
    handles.rebuildBlocks();
  }, [viewMode]);

  // Rebuild meshes whenever map/floor/selection/geometry/ACE colors/base visibility changes
  useEffect(() => {
    sceneHandlesRef.current?.rebuildBlocks();
  }, [
    placedBlocks,
    floors,
    activeFloorId,
    floorVisibility,
    explodedFactor,
    selectedBlockIds,
    cellSizeMm,
    geometryVersion,
    aceSlots,
  ]);

  const sortedFloors = [...floors].sort((a, b) => a.levelIndex - b.levelIndex);
  const currentFloorIdx = sortedFloors.findIndex((f) => f.id === activeFloorId);
  const activeFloor = sortedFloors[currentFloorIdx];

  const handleLockPointer = () => {
    sceneHandlesRef.current?.renderer.domElement.requestPointerLock?.();
  };

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#0E1015]">
      {/* Dedicated isolated WebGL mount node */}
      <div ref={mountRef} className="w-full h-full" />

      {contextLost && (
        <div className="absolute inset-0 z-20 bg-[#0D0E11] flex items-center justify-center p-6">
          <div className="text-center max-w-sm">
            <p className="font-display text-lg font-semibold text-white">
              3D WebGL Context Interrupted
            </p>
            <p className="text-sm text-[#9CA3AF] mt-2">
              Restoring your dungeon viewport automatically, or switch to 2D Blueprint mode.
            </p>
          </div>
        </div>
      )}

      {/* First-Person HUD Overlay (solid surface, zero backdrop-blur over WebGL) */}
      {viewMode === 'fp' && (
        <>
          {/* Center subtle crosshair */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="w-2 h-2 rounded-full border border-amber-400/70" />
          </div>

          <div className="absolute top-4 left-4 z-10 flex flex-wrap items-center gap-2">
            <div className="px-3.5 py-2 rounded-lg bg-[#15171C] border border-white/10 text-xs text-[#D1D5DB] flex items-center gap-3">
              <span className="font-semibold text-white">First-Person Explorer</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">WASD Move · Drag or Lock Mouse to Look</span>
            </div>

            <button
              type="button"
              onClick={handleLockPointer}
              className="px-3 py-2 rounded-lg bg-[#15171C] hover:bg-[#1E222B] border border-white/10 text-xs font-medium text-white flex items-center gap-1.5 transition-colors"
            >
              <Crosshair className="w-3.5 h-3.5 text-[#F59E0B]" />
              <span>{fpLocked ? 'Pointer Locked (ESC)' : 'Lock Mouse'}</span>
            </button>

            <button
              type="button"
              onClick={() => setTorchOn((v) => !v)}
              className={`px-3 py-2 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-colors ${
                torchOn
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                  : 'bg-[#15171C] border-white/10 text-[#9CA3AF]'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              <span>Torch {torchOn ? 'On' : 'Off'} (F)</span>
            </button>

            <button
              type="button"
              onClick={() => sceneHandlesRef.current?.resetFpCamera()}
              className="px-3 py-2 rounded-lg bg-[#15171C] hover:bg-[#1E222B] border border-white/10 text-xs font-medium text-[#D1D5DB] flex items-center gap-1.5 transition-colors"
              title="Reset explorer position"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Spawn</span>
            </button>
          </div>

          {/* Multi-floor step controls in First-Person */}
          {sortedFloors.length > 1 && (
            <div className="absolute top-4 right-4 z-10 px-3 py-2 rounded-lg bg-[#15171C] border border-white/10 flex items-center gap-2 text-xs">
              <span className="text-[#9CA3AF] font-mono-tabular">
                {activeFloor?.name || 'Floor'}
              </span>
              <button
                type="button"
                disabled={currentFloorIdx <= 0}
                onClick={() => {
                  if (currentFloorIdx > 0) {
                    onChangeActiveFloor(sortedFloors[currentFloorIdx - 1].id);
                  }
                }}
                className="p-1 rounded bg-[#222630] hover:bg-[#2C313E] text-white disabled:opacity-35"
                title="Go down one floor"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={currentFloorIdx >= sortedFloors.length - 1}
                onClick={() => {
                  if (currentFloorIdx < sortedFloors.length - 1) {
                    onChangeActiveFloor(sortedFloors[currentFloorIdx + 1].id);
                  }
                }}
                className="p-1 rounded bg-[#222630] hover:bg-[#2C313E] text-white disabled:opacity-35"
                title="Go up one floor"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </>
      )}

      {/* Subtle 3D mode readout */}
      {viewMode === '3d' && (
        <div className="pointer-events-none absolute top-4 right-4 px-3 py-1.5 rounded-lg bg-[#15171C] border border-white/[0.08] text-xs font-mono-tabular text-[#9CA3AF] flex items-center gap-3">
          <span>Orbit: Drag</span>
          <span aria-hidden="true">·</span>
          <span>Pan: Right-Drag</span>
          <span aria-hidden="true">·</span>
          <span>Rotate Block: R</span>
        </div>
      )}
    </div>
  );
};
