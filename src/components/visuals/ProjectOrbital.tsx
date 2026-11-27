import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { X, Orbit, Layers } from "lucide-react";

interface TelemetryNodeInfo {
  id: string;
  name: string;
  orbitRadius: number;
  inclinationDeg: number;
  velocityKms: number;
  role: string;
}

const ORBITAL_NODES: TelemetryNodeInfo[] = [
  { id: "SAT-CORE-01", name: "Voice Core Relay", orbitRadius: 3.1, inclinationDeg: 14, velocityKms: 7.66, role: "Live Audio Telemetry" },
  { id: "SAT-AGENT-02", name: "PC Agent Beacon", orbitRadius: 3.9, inclinationDeg: -22, velocityKms: 7.12, role: "Workspace Sandbox" },
  { id: "SAT-MEM-03", name: "Vault Indexer", orbitRadius: 4.6, inclinationDeg: 32, velocityKms: 6.75, role: "Structured Recall" },
  { id: "SAT-VIS-04", name: "Vision Optic Array", orbitRadius: 5.2, inclinationDeg: -10, velocityKms: 6.41, role: "Multimodal Frame Scan" },
];

const _mouseVec = new THREE.Vector2();

function detectSoftwareWebGL(): { supported: boolean; isSoftwareGl: boolean } {
  try {
    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl2") || canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return { supported: false, isSoftwareGl: false };
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    return { supported: true, isSoftwareGl };
  } catch {
    return { supported: false, isSoftwareGl: false };
  }
}

function buildCompositeSatellite(colorHex: number): THREE.Group {
  const satGroup = new THREE.Group();

  const busMat = new THREE.MeshStandardMaterial({
    color: 0xd4d4d8,
    metalness: 0.85,
    roughness: 0.25,
  });
  const panelMat = new THREE.MeshStandardMaterial({
    color: colorHex,
    metalness: 0.35,
    roughness: 0.55,
    emissive: colorHex,
    emissiveIntensity: 0.25,
  });
  const dishMat = new THREE.MeshStandardMaterial({
    color: 0xf4f4f5,
    metalness: 0.65,
    roughness: 0.2,
  });

  // 1. Central octagonal bus
  const bus = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.24, 8), busMat);
  satGroup.add(bus);

  // 2 & 3. Twin solar wing arrays
  const wingGeo = new THREE.BoxGeometry(0.62, 0.02, 0.18);
  const leftWing = new THREE.Mesh(wingGeo, panelMat);
  leftWing.position.set(-0.46, 0, 0);
  const rightWing = new THREE.Mesh(wingGeo, panelMat);
  rightWing.position.set(0.46, 0, 0);
  satGroup.add(leftWing, rightWing);

  // 4. Parabolic dish + mast
  const dish = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.08, 12, 1, true), dishMat);
  dish.position.set(0, 0.17, 0);
  dish.rotation.x = Math.PI;
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.12, 6), busMat);
  mast.position.set(0, -0.15, 0);
  satGroup.add(dish, mast);

  return satGroup;
}

export default function ProjectOrbital({ onClose }: { onClose: () => void }) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [selectedNode, setSelectedNode] = useState<TelemetryNodeInfo>(ORBITAL_NODES[0]);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const speedRef = useRef(1);

  useEffect(() => {
    speedRef.current = speedMultiplier;
  }, [speedMultiplier]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const probe = detectSoftwareWebGL();
    if (!probe.supported) {
      setWebglError("WebGL is unavailable in this browser environment.");
      return;
    }

    const isSoftwareGl = probe.isSoftwareGl;
    const width = container.clientWidth || 760;
    const height = container.clientHeight || 460;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060711);
    scene.fog = new THREE.FogExp2(0x060711, 0.035);

    const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 120);
    camera.position.set(0, 5.5, 10.5);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: "high-performance",
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 4;
    controls.maxDistance = 18;

    // 3-Point studio + hemisphere lighting
    const hemi = new THREE.HemisphereLight(0x818cf8, 0x09090b, 0.9);
    const keyLight = new THREE.DirectionalLight(0xfef3c7, 2.2);
    keyLight.position.set(8, 10, 6);
    const rimLight = new THREE.DirectionalLight(0x6366f1, 1.4);
    rimLight.position.set(-8, -4, -6);
    scene.add(hemi, keyLight, rimLight);

    // Composite central Orbital Core Hub (multi-part group)
    const hubGroup = new THREE.Group();
    const coreSphere = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.15, 2),
      new THREE.MeshStandardMaterial({
        color: 0x4f46e5,
        metalness: 0.75,
        roughness: 0.2,
        emissive: 0x312e81,
        emissiveIntensity: 0.45,
      })
    );
    const coreCage = new THREE.Mesh(
      new THREE.IcosahedronGeometry(1.38, 1),
      new THREE.MeshStandardMaterial({
        color: 0xa5b4fc,
        wireframe: true,
        metalness: 0.5,
        roughness: 0.45,
      })
    );
    const innerRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.75, 0.045, 16, 64),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.85, roughness: 0.18 })
    );
    innerRing.rotation.x = Math.PI / 2.6;
    const outerGimbal = new THREE.Mesh(
      new THREE.TorusGeometry(2.15, 0.035, 16, 64),
      new THREE.MeshStandardMaterial({ color: 0xc084fc, metalness: 0.8, roughness: 0.25 })
    );
    outerGimbal.rotation.y = Math.PI / 3;
    hubGroup.add(coreSphere, coreCage, innerRing, outerGimbal);
    scene.add(hubGroup);

    // Orbit tracks + clickable composite satellites
    const clickableMeshes: THREE.Object3D[] = [];
    const satAnchors: { pivot: THREE.Group; sat: THREE.Group; speed: number; info: TelemetryNodeInfo }[] = [];
    const satColors = [0x6366f1, 0x10b981, 0x38bdf8, 0xf472b6];

    ORBITAL_NODES.forEach((node, idx) => {
      const pivot = new THREE.Group();
      pivot.rotation.z = THREE.MathUtils.degToRad(node.inclinationDeg);

      const track = new THREE.Mesh(
        new THREE.TorusGeometry(node.orbitRadius, 0.015, 8, 96),
        new THREE.MeshStandardMaterial({
          color: satColors[idx % satColors.length],
          metalness: 0.3,
          roughness: 0.7,
          transparent: true,
          opacity: 0.45,
        })
      );
      track.rotation.x = Math.PI / 2;
      pivot.add(track);

      const sat = buildCompositeSatellite(satColors[idx % satColors.length]);
      sat.position.set(node.orbitRadius, 0, 0);
      sat.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.userData.nodeInfo = node;
          clickableMeshes.push(obj);
        }
      });

      pivot.add(sat);
      scene.add(pivot);
      satAnchors.push({ pivot, sat, speed: 0.22 + idx * 0.08, info: node });
    });

    // Subtle procedural starfield using InstancedMesh
    const starCount = 180;
    const starGeo = new THREE.SphereGeometry(0.035, 6, 6);
    const starMat = new THREE.MeshBasicMaterial({ color: 0xc7d2fe });
    const stars = new THREE.InstancedMesh(starGeo, starMat, starCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < starCount; i++) {
      const r = 16 + Math.random() * 24;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      dummy.position.set(
        r * Math.sin(phi) * Math.cos(theta),
        r * Math.sin(phi) * Math.sin(theta),
        r * Math.cos(phi)
      );
      const s = 0.6 + Math.random() * 0.8;
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      stars.setMatrixAt(i, dummy.matrix);
    }
    stars.computeBoundingSphere();
    scene.add(stars);

    const raycaster = new THREE.Raycaster();
    const handlePointerDown = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      _mouseVec.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _mouseVec.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_mouseVec, camera);
      const hits = raycaster.intersectObjects(clickableMeshes, false);
      if (hits.length > 0 && hits[0].object.userData.nodeInfo) {
        setSelectedNode(hits[0].object.userData.nodeInfo);
      }
    };
    renderer.domElement.addEventListener("pointerdown", handlePointerDown);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 760;
      const h = container.clientHeight || 460;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", handleResize);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl.fenceSync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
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

    const tick = () => {
      if (disposed) return;
      const delta = Math.min(clock.getDelta(), 0.1) * speedRef.current;

      coreCage.rotation.y += delta * 0.25;
      innerRing.rotation.z += delta * 0.4;
      outerGimbal.rotation.x -= delta * 0.3;

      for (const anchor of satAnchors) {
        anchor.pivot.rotation.y += delta * anchor.speed;
        anchor.sat.rotation.y += delta * 0.6;
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener("resize", handleResize);
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      controls.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
          else mesh.material.dispose();
        }
      });
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="relative w-full max-w-4xl h-[560px] bg-[#070812] border border-white/15 rounded-3xl overflow-hidden shadow-2xl flex flex-col">
        {/* Top Minimal HUD Header (no backdrop-blur over WebGL) */}
        <div className="flex items-center justify-between px-5 py-3 bg-[#0b0d1b] border-b border-white/10 z-10">
          <div className="flex items-center gap-2.5">
            <Orbit className="w-4 h-4 text-indigo-400" />
            <span className="text-xs font-mono uppercase tracking-wider text-indigo-200 font-semibold">
              Project Orbital — 3D Telemetry HUD
            </span>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-mono text-zinc-300">
            <span>Selected: {selectedNode.id} ({selectedNode.name})</span>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-zinc-300 hover:text-white cursor-pointer"
              aria-label="Close Project Orbital"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Dedicated 3D Viewport */}
        <div className="relative flex-1 w-full">
          {webglError ? (
            <div className="absolute inset-0 flex items-center justify-center text-sm font-mono text-rose-300 p-6 text-center">
              {webglError}
            </div>
          ) : (
            <div ref={mountRef} className="w-full h-full" />
          )}

          {/* Collapsible Bottom Control Dock */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex flex-col items-center z-10 max-w-[92%]">
            <button
              onClick={() => setDockCollapsed(!dockCollapsed)}
              className="px-3 py-1 rounded-t-xl bg-[#0d1022]/95 border border-b-0 border-white/15 text-[10px] font-mono text-indigo-300 cursor-pointer"
            >
              {dockCollapsed ? "Show Controls" : "Hide Controls"}
            </button>
            {!dockCollapsed && (
              <div className="bg-[#0d1022]/95 border border-white/15 rounded-2xl px-4 py-2.5 flex flex-wrap items-center gap-4 text-xs text-zinc-200 shadow-xl">
                <div className="flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5 text-indigo-400" />
                  <span className="font-mono text-[11px] text-indigo-200">{selectedNode.role}</span>
                  <span className="font-mono text-[10px] text-zinc-400">
                    R={selectedNode.orbitRadius}u | {selectedNode.velocityKms} km/s
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {[0.5, 1, 2].map((sp) => (
                    <button
                      key={sp}
                      onClick={() => setSpeedMultiplier(sp)}
                      className={`px-2 py-1 rounded-lg font-mono text-[10px] border cursor-pointer ${
                        speedMultiplier === sp
                          ? "bg-indigo-600 border-indigo-400 text-white"
                          : "bg-white/5 border-white/10 text-zinc-300"
                      }`}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
