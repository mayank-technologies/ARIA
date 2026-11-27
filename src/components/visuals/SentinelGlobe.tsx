import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { X, Globe2, Navigation } from "lucide-react";

interface WaypointCity {
  id: string;
  name: string;
  lat: number;
  lon: number;
  region: string;
}

const WAYPOINTS: WaypointCity[] = [
  { id: "DEL", name: "New Delhi", lat: 28.6139, lon: 77.209, region: "South Asia Hub" },
  { id: "SFO", name: "San Francisco", lat: 37.7749, lon: -122.4194, region: "North America West" },
  { id: "LON", name: "London", lat: 51.5072, lon: -0.1276, region: "EMEA Relay" },
  { id: "TYO", name: "Tokyo", lat: 35.6762, lon: 139.6503, region: "APAC Core" },
  { id: "SYD", name: "Sydney", lat: -33.8688, lon: 151.2093, region: "Oceania Node" },
];

const _rayVec = new THREE.Vector2();

function latLonToVector3(lat: number, lon: number, radius: number): THREE.Vector3 {
  const phi = THREE.MathUtils.degToRad(90 - lat);
  const theta = THREE.MathUtils.degToRad(lon + 180);
  return new THREE.Vector3(
    -(radius * Math.sin(phi) * Math.cos(theta)),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

function haversineKm(a: WaypointCity, b: WaypointCity): number {
  const R = 6371;
  const dLat = THREE.MathUtils.degToRad(b.lat - a.lat);
  const dLon = THREE.MathUtils.degToRad(b.lon - a.lon);
  const lat1 = THREE.MathUtils.degToRad(a.lat);
  const lat2 = THREE.MathUtils.degToRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.sin(dLon / 2) * Math.sin(dLon / 2) * Math.cos(lat1) * Math.cos(lat2);
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

function createProceduralEarthTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#081229";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle lat/lon graticule
  ctx.strokeStyle = "rgba(99, 102, 241, 0.25)";
  ctx.lineWidth = 1;
  for (let x = 0; x <= canvas.width; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }
  for (let y = 0; y <= canvas.height; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }

  // Stylized landmass bands
  ctx.fillStyle = "#1e293b";
  const patches = [
    [95, 70, 75, 50],
    [130, 140, 45, 70],
    [245, 55, 110, 65],
    [255, 125, 55, 68],
    [350, 68, 95, 55],
    [395, 165, 52, 38],
  ];
  for (const [x, y, w, h] of patches) {
    ctx.beginPath();
    ctx.ellipse(x, y, w * 0.5, h * 0.5, 0.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export default function SentinelGlobe({ onClose }: { onClose: () => void }) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [originCity, setOriginCity] = useState<WaypointCity>(WAYPOINTS[0]);
  const [targetCity, setTargetCity] = useState<WaypointCity>(WAYPOINTS[1]);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const probeCanvas = document.createElement("canvas");
    const gl = (probeCanvas.getContext("webgl2") || probeCanvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) {
      setWebglError("WebGL is unavailable in this environment.");
      return;
    }
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const gpuStr = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuStr);

    const width = container.clientWidth || 760;
    const height = container.clientHeight || 460;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050712);
    scene.fog = new THREE.FogExp2(0x050712, 0.03);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
    camera.position.set(0, 2.2, 7.2);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: "high-performance",
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = env.texture;
    pmrem.dispose();

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.05;
    controls.minDistance = 3.5;
    controls.maxDistance = 12;

    const hemi = new THREE.HemisphereLight(0x93c5fd, 0x09090b, 0.9);
    const dir = new THREE.DirectionalLight(0xfef3c7, 2.0);
    dir.position.set(6, 5, 6);
    scene.add(hemi, dir);

    const earthTex = createProceduralEarthTexture();
    earthTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    // Composite Globe Group
    const globeGroup = new THREE.Group();
    const earthRadius = 2.2;
    const earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(earthRadius, 48, 36),
      new THREE.MeshStandardMaterial({
        map: earthTex,
        roughness: 0.65,
        metalness: 0.25,
      })
    );
    const atmosphereShell = new THREE.Mesh(
      new THREE.SphereGeometry(earthRadius * 1.04, 36, 24),
      new THREE.MeshStandardMaterial({
        color: 0x6366f1,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        roughness: 0.9,
      })
    );
    const equatorRing = new THREE.Mesh(
      new THREE.TorusGeometry(earthRadius * 1.15, 0.014, 10, 96),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.8, roughness: 0.2 })
    );
    equatorRing.rotation.x = Math.PI / 2;
    globeGroup.add(earthMesh, atmosphereShell, equatorRing);
    scene.add(globeGroup);

    // Surface Node Markers + Route Arcs
    const clickables: THREE.Object3D[] = [];
    const pinMat = new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: 0x059669,
      emissiveIntensity: 0.6,
      metalness: 0.4,
      roughness: 0.3,
    });
    const baseMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.85, roughness: 0.2 });

    const markerPositions: THREE.Vector3[] = [];
    WAYPOINTS.forEach((city) => {
      const pos = latLonToVector3(city.lat, city.lon, earthRadius);
      markerPositions.push(pos);

      const beaconGroup = new THREE.Group();
      beaconGroup.position.copy(pos);
      beaconGroup.lookAt(pos.clone().multiplyScalar(2));

      const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.04, 12), baseMat);
      pedestal.rotation.x = Math.PI / 2;
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 12), pinMat);
      tip.position.z = 0.06;

      tip.userData.city = city;
      pedestal.userData.city = city;
      clickables.push(tip, pedestal);

      beaconGroup.add(pedestal, tip);
      globeGroup.add(beaconGroup);
    });

    // Great-circle arc between waypoints
    const arcMat = new THREE.MeshBasicMaterial({ color: 0x818cf8 });
    for (let i = 0; i < markerPositions.length - 1; i++) {
      const p1 = markerPositions[i];
      const p2 = markerPositions[i + 1];
      const mid = p1.clone().add(p2).multiplyScalar(0.5).normalize().multiplyScalar(earthRadius * 1.28);
      const curve = new THREE.QuadraticBezierCurve3(p1, mid, p2);
      const arcGeo = new THREE.TubeGeometry(curve, 24, 0.012, 6, false);
      globeGroup.add(new THREE.Mesh(arcGeo, arcMat));
    }

    const raycaster = new THREE.Raycaster();
    const onPointerDown = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      _rayVec.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      _rayVec.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_rayVec, camera);
      const hits = raycaster.intersectObjects(clickables, false);
      if (hits.length > 0 && hits[0].object.userData.city) {
        const clicked: WaypointCity = hits[0].object.userData.city;
        setTargetCity((prev) => {
          setOriginCity(prev);
          return clicked;
        });
      }
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown);

    const onResize = () => {
      if (!container) return;
      const w = container.clientWidth || 760;
      const h = container.clientHeight || 460;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", onResize);

    if (!isSoftwareGl) renderer.compile(scene, camera);

    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const glCtx = renderer.getContext() as WebGL2RenderingContext;
      if (!glCtx.fenceSync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = glCtx.fenceSync(glCtx.SYNC_GPU_COMMANDS_COMPLETE, 0);
      glCtx.flush();
      const poll = () => {
        if (disposed) return;
        const st = sync && glCtx.getSyncParameter(sync, glCtx.SYNC_STATUS);
        if (st === glCtx.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) glCtx.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (disposed) return;
      const dt = Math.min(clock.getDelta(), 0.1);
      globeGroup.rotation.y += dt * 0.12;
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
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      controls.dispose();
      earthTex.dispose();
      env.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) {
          if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
          else mesh.material.dispose();
        }
      });
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const distKm = haversineKm(originCity, targetCity);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="relative w-full max-w-4xl h-[560px] bg-[#050712] border border-white/15 rounded-3xl overflow-hidden shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 bg-[#0a0e1d] border-b border-white/10 z-10">
          <div className="flex items-center gap-2.5">
            <Globe2 className="w-4 h-4 text-sky-400" />
            <span className="text-xs font-mono uppercase tracking-wider text-sky-200 font-semibold">
              Sentinel Globe — Global Route & Relay Topology
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 text-zinc-300 hover:text-white cursor-pointer"
            aria-label="Close Sentinel Globe"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="relative flex-1 w-full">
          {webglError ? (
            <div className="absolute inset-0 flex items-center justify-center text-sm font-mono text-rose-300 p-6 text-center">
              {webglError}
            </div>
          ) : (
            <div ref={mountRef} className="w-full h-full" />
          )}

          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex flex-col items-center z-10 max-w-[94%]">
            <button
              onClick={() => setDockCollapsed(!dockCollapsed)}
              className="px-3 py-1 rounded-t-xl bg-[#0d1022]/95 border border-b-0 border-white/15 text-[10px] font-mono text-sky-300 cursor-pointer"
            >
              {dockCollapsed ? "Show Route Dock" : "Hide Route Dock"}
            </button>
            {!dockCollapsed && (
              <div className="bg-[#0d1022]/95 border border-white/15 rounded-2xl px-4 py-2.5 flex flex-wrap items-center gap-3 text-xs text-zinc-200 shadow-xl">
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <Navigation className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{originCity.name} → {targetCity.name}:</span>
                  <span className="text-sky-300 font-bold">{distKm.toLocaleString()} km</span>
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  {WAYPOINTS.map((w) => (
                    <button
                      key={w.id}
                      onClick={() => {
                        setOriginCity(targetCity);
                        setTargetCity(w);
                      }}
                      className={`px-2 py-0.5 rounded-md font-mono text-[10px] border cursor-pointer ${
                        targetCity.id === w.id
                          ? "bg-sky-600 border-sky-400 text-white"
                          : "bg-white/5 border-white/10 text-zinc-300"
                      }`}
                    >
                      {w.id}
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
