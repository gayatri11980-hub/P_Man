import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { ContactShadows, Environment, Lightformer } from "@react-three/drei";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { arcadeAudio } from "./audio";
import { computeMazeTip, type BoardSnapshot } from "./coach";
import { getStrings, type Strings } from "./i18n";
import { COLS, MAZE, ROWS, isWall, toWorld } from "./maze";
import { REWARD_IDS, playables, type Difficulty, type SaveData } from "./playables";

type Dir = [number, number];
const DIRS: Dir[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const PLAYER_SPEED = 5.2;
export const DIFFICULTY: Record<Difficulty, number> = {
  easy: 3.0,
  normal: 4.1,
  hard: 5.2,
};
const FRIGHT_TIME = 7;
const INVULN_TIME = 2.6;
const STAGE_BONUS_BASE = 250;
const GHOST_COLORS = ["#e8433a", "#f59ac0", "#3fc3d6", "#f2a03b"] as const;

type Phase = "ready" | "playing" | "paused" | "over" | "won";

interface GhostEntity {
  x: number;
  y: number;
  px: number;
  py: number;
  t: number;
  dir: Dir;
  color: string;
  home: [number, number];
  release: number;
}

function findChars(c: string): [number, number][] {
  const out: [number, number][] = [];
  MAZE.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === c) out.push([x, y]);
    });
  });
  return out;
}

const MAZE_WALLS = findChars("#");
const MAZE_PELLETS = findChars(".");
const MAZE_POWERS = findChars("o");
const MAZE_START: [number, number] = findChars("P")[0] ?? [9, 15];
const MAZE_GHOST_HOMES = findChars("G");

const wallMaterial = new THREE.MeshPhysicalMaterial({
  color: "#2c4a7a",
  roughness: 0.28,
  metalness: 0.14,
  clearcoat: 1,
  clearcoatRoughness: 0.18,
});

function Walls() {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const geometry = useMemo(() => new RoundedBoxGeometry(1, 0.9, 1, 2, 0.12), []);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const dummy = new THREE.Object3D();
    MAZE_WALLS.forEach(([x, y], i) => {
      const [wx, wz] = toWorld(x, y);
      dummy.position.set(wx, 0.45, wz);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, wallMaterial, MAZE_WALLS.length]}
      castShadow
      receiveShadow
    />
  );
}

function Floor() {
  const tex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d");
    if (g) {
      g.fillStyle = "#171d2f";
      g.fillRect(0, 0, 256, 256);
      g.strokeStyle = "#232c46";
      g.lineWidth = 4;
      g.strokeRect(0, 0, 256, 256);
      for (let i = 0; i < 420; i++) {
        g.fillStyle = `rgba(255,255,255,${Math.random() * 0.025})`;
        g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(COLS, ROWS);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }, []);

  useEffect(() => {
    return () => {
      tex.dispose();
    };
  }, [tex]);

  return (
    <mesh rotation-x={-Math.PI / 2} receiveShadow position={[0, 0, 0]}>
      <planeGeometry args={[COLS + 8, ROWS + 8]} />
      <meshStandardMaterial map={tex} roughness={0.62} metalness={0.2} />
    </mesh>
  );
}

interface GameWorldProps {
  phase: Phase;
  systemPaused: boolean;
  resetSignal: number;
  reviveSignal: number;
  initialPowerSurge: boolean;
  ghostSpeed: number;
  input: MutableRefObject<Dir | null>;
  boardRef: MutableRefObject<(() => BoardSnapshot) | null>;
  onPelletEaten: (points: number) => void;
  onGhostEaten: (points: number) => void;
  onLifeLost: () => void;
  onLevelClear: () => void;
  onPowerTimeChange: (secondsLeft: number) => void;
  onFirstRendered: () => void;
}

function GameWorld({
  phase,
  systemPaused,
  resetSignal,
  reviveSignal,
  initialPowerSurge,
  ghostSpeed,
  input,
  boardRef,
  onPelletEaten,
  onGhostEaten,
  onLifeLost,
  onLevelClear,
  onPowerTimeChange,
  onFirstRendered,
}: GameWorldProps) {
  const { size, camera } = useThree();
  const eaten = useRef<Set<string>>(new Set());
  const pelletIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    MAZE_PELLETS.forEach(([x, y], idx) => map.set(`${x},${y}`, idx));
    return map;
  }, []);

  const createGhosts = useCallback((): GhostEntity[] => {
    return MAZE_GHOST_HOMES.map(([x, y], i) => ({
      x,
      y,
      px: x,
      py: y,
      t: 0,
      dir: [0, -1] as Dir,
      color: GHOST_COLORS[i % GHOST_COLORS.length] ?? "#e8433a",
      home: [x, y] as [number, number],
      release: i * 2.2,
    }));
  }, []);

  const player = useRef({
    x: MAZE_START[0],
    y: MAZE_START[1],
    px: MAZE_START[0],
    py: MAZE_START[1],
    t: 0,
    dir: [0, 0] as Dir,
    next: [-1, 0] as Dir,
  });
  const ghosts = useRef<GhostEntity[]>(createGhosts());
  const fright = useRef(0);
  const invuln = useRef(0);
  const lastReportedFright = useRef(-1);
  const time = useRef(0);
  const animClock = useRef(0);
  const firstFrameSignaled = useRef(false);
  const dummyObj = useMemo(() => new THREE.Object3D(), []);
  const targetCamPos = useMemo(() => new THREE.Vector3(), []);

  const pacRef = useRef<THREE.Group>(null);
  const pacTopMatRef = useRef<THREE.MeshPhysicalMaterial>(null);
  const pacBotMatRef = useRef<THREE.MeshPhysicalMaterial>(null);
  const topJaw = useRef<THREE.Mesh>(null);
  const botJaw = useRef<THREE.Mesh>(null);
  const ghostRefs = useRef<(THREE.Group | null)[]>([]);
  const ghostBodyMats = useRef<(THREE.MeshPhysicalMaterial | null)[]>([]);
  const pelletMesh = useRef<THREE.InstancedMesh>(null);
  const powerRefs = useRef<(THREE.Mesh | null)[]>([]);

  const restoreAllPellets = useCallback(() => {
    const m = pelletMesh.current;
    if (!m) return;
    MAZE_PELLETS.forEach(([x, y], i) => {
      const [wx, wz] = toWorld(x, y);
      dummyObj.position.set(wx, 0.35, wz);
      dummyObj.scale.set(1, 1, 1);
      dummyObj.updateMatrix();
      m.setMatrixAt(i, dummyObj.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  }, [dummyObj]);

  const resetPositions = useCallback(
    (grantInvuln: boolean) => {
      Object.assign(player.current, {
        x: MAZE_START[0],
        y: MAZE_START[1],
        px: MAZE_START[0],
        py: MAZE_START[1],
        t: 0,
        dir: [0, 0] as Dir,
        next: [-1, 0] as Dir,
      });
      ghosts.current = createGhosts();
      time.current = 0;
      invuln.current = grantInvuln ? INVULN_TIME : 0;
    },
    [createGhosts],
  );

  // Full maze reset (start, restart, next level)
  useEffect(() => {
    eaten.current.clear();
    restoreAllPellets();
    resetPositions(false);
    fright.current = initialPowerSurge ? FRIGHT_TIME : 0;
    lastReportedFright.current = Math.ceil(fright.current);
    onPowerTimeChange(Math.ceil(fright.current));
    input.current = null;
  }, [resetSignal, initialPowerSurge, restoreAllPellets, resetPositions, onPowerTimeChange, input]);

  // Revive after rewarded ad (keeps eaten pellets intact, grants brief shield)
  useEffect(() => {
    if (reviveSignal === 0) return;
    resetPositions(true);
    fright.current = 0;
    lastReportedFright.current = 0;
    onPowerTimeChange(0);
    input.current = null;
  }, [reviveSignal, resetPositions, onPowerTimeChange, input]);

  // Initial pellet placement on mount
  useEffect(() => {
    restoreAllPellets();
  }, [restoreAllPellets]);

  // Provide live snapshot to client-side BFS Maze Coach
  useEffect(() => {
    boardRef.current = () => {
      const fr = fright.current > 0;
      const rows = MAZE.map((row, y) =>
        [...row].map((ch, x): string =>
          (ch === "." || ch === "o") && !eaten.current.has(`${x},${y}`)
            ? ch
            : ch === "#"
              ? "#"
              : " ",
        ),
      );
      ghosts.current.forEach((g) => {
        const r = rows[g.y];
        if (r) r[g.x] = fr ? "g" : "G";
      });
      const pr = rows[player.current.y];
      if (pr) pr[player.current.x] = "P";
      return {
        board: rows.map((r) => r.join("")).join("\n"),
        frightened: fr,
        player: [player.current.x, player.current.y],
        ghosts: ghosts.current.map((g) => [g.x, g.y]),
        eatenKeys: new Set(eaten.current),
      };
    };
  }, [boardRef]);

  // Adjust camera framing dynamically for every aspect ratio (9:32 -> 32:9)
  const computeCameraTarget = useCallback(
    (wx: number, wz: number) => {
      const aspect = Math.max(0.28, size.width / Math.max(1, size.height));
      const fovRad =
        camera instanceof THREE.PerspectiveCamera
          ? THREE.MathUtils.degToRad(camera.fov)
          : THREE.MathUtils.degToRad(50);
      const halfTanV = Math.tan(fovRad / 2);
      const halfTanH = halfTanV * aspect;

      // Keep full 19x21 maze comfortably visible with HUD margin
      const needDistH = (COLS * 0.62) / halfTanH;
      const needDistV = (ROWS * 0.66) / halfTanV;
      const dist = THREE.MathUtils.clamp(Math.max(needDistH, needDistV, 21), 21, 56);

      const followScale = aspect < 0.85 ? 0.14 : 0.28;
      targetCamPos.set(wx * followScale, dist * 0.84, wz * followScale + dist * 0.54);
      return followScale;
    },
    [camera, size.width, size.height, targetCamPos],
  );

  // Snap camera immediately on aspect/viewport resize so no clipping occurs
  useEffect(() => {
    const [wx, wz] = toWorld(player.current.x, player.current.y);
    const followScale = computeCameraTarget(wx, wz);
    camera.position.copy(targetCamPos);
    camera.lookAt(wx * followScale * 1.15, 0, wz * followScale * 1.15);
  }, [size.width, size.height, camera, computeCameraTarget, targetCamPos]);

  const stepEntity = (
    e: { x: number; y: number; px: number; py: number; t: number; dir: Dir },
    speed: number,
    dt: number,
    choose: () => void,
  ) => {
    e.t += dt * speed;
    while (e.t >= 1) {
      e.t -= 1;
      e.px = e.x;
      e.py = e.y;
      choose();
      const nx = (e.x + e.dir[0] + COLS) % COLS;
      const ny = e.y + e.dir[1];
      if (!isWall(nx, ny)) {
        e.x = nx;
        e.y = ny;
        if (Math.abs(e.x - e.px) > 1) {
          e.px = e.x;
        }
      } else {
        e.dir = [0, 0];
      }
    }
  };

  useFrame((_state, rawDelta) => {
    if (!firstFrameSignaled.current) {
      firstFrameSignaled.current = true;
      onFirstRendered();
    }

    if (systemPaused) return;
    const dt = Math.min(rawDelta, 0.05);
    const isPlaying = phase === "playing";
    if (isPlaying || phase === "ready") {
      animClock.current += dt;
    }
    const tAll = animClock.current;
    const p = player.current;

    if (isPlaying) {
      time.current += dt;
      if (input.current) {
        p.next = input.current;
      }
      if (invuln.current > 0) {
        invuln.current = Math.max(0, invuln.current - dt);
      }
      if (fright.current > 0) {
        fright.current = Math.max(0, fright.current - dt);
      }
      const roundedFright = Math.ceil(fright.current);
      if (roundedFright !== lastReportedFright.current) {
        lastReportedFright.current = roundedFright;
        onPowerTimeChange(roundedFright);
      }

      let clearedLevel = false;

      stepEntity(p, PLAYER_SPEED, dt, () => {
        if (!isWall(p.x + p.next[0], p.y + p.next[1])) {
          p.dir = p.next;
        }
        const key = `${p.x},${p.y}`;
        if (!eaten.current.has(key)) {
          const ch = MAZE[p.y]?.[p.x];
          if (ch === ".") {
            eaten.current.add(key);
            const idx = pelletIndexMap.get(key);
            const m = pelletMesh.current;
            if (m && idx !== undefined) {
              dummyObj.position.set(0, -10, 0);
              dummyObj.scale.set(0, 0, 0);
              dummyObj.updateMatrix();
              m.setMatrixAt(idx, dummyObj.matrix);
              m.instanceMatrix.needsUpdate = true;
            }
            arcadeAudio.playPellet();
            onPelletEaten(10);
          } else if (ch === "o") {
            eaten.current.add(key);
            fright.current = FRIGHT_TIME;
            lastReportedFright.current = FRIGHT_TIME;
            onPowerTimeChange(FRIGHT_TIME);
            ghosts.current.forEach((g) => {
              g.dir = [-g.dir[0], -g.dir[1]];
            });
            arcadeAudio.playPowerOrb();
            onPelletEaten(50);
          }
          if (eaten.current.size >= MAZE_PELLETS.length + MAZE_POWERS.length) {
            clearedLevel = true;
          }
        }
      });

      if (clearedLevel) {
        onLevelClear();
        return;
      }

      if (p.dir[0] === 0 && p.dir[1] === 0 && !isWall(p.x + p.next[0], p.y + p.next[1])) {
        p.dir = p.next;
      }

      let lostLife = false;
      for (const g of ghosts.current) {
        if (time.current < g.release) continue;
        const speed = fright.current > 0 ? ghostSpeed * 0.56 : ghostSpeed;
        stepEntity(g, speed, dt, () => {
          // Guide ghosts cleanly out of the center spawn pen before chasing
          if (g.y === 9 && g.x >= 8 && g.x <= 10) {
            g.dir = g.x < 9 ? [1, 0] : g.x > 9 ? [-1, 0] : [0, -1];
            return;
          }
          if (g.y === 8 && g.x === 9) {
            g.dir = [0, -1];
            return;
          }
          const opts = DIRS.filter(
            (d) =>
              !isWall(g.x + d[0], g.y + d[1]) &&
              !(d[0] === -g.dir[0] && d[1] === -g.dir[1] && (g.dir[0] !== 0 || g.dir[1] !== 0)),
          );
          const choices =
            opts.length > 0 ? opts : DIRS.filter((d) => !isWall(g.x + d[0], g.y + d[1]));
          if (choices.length === 0) return;
          const dist = (d: Dir) => Math.hypot(g.x + d[0] - p.x, g.y + d[1] - p.y);
          choices.sort((a, b) => (fright.current > 0 ? dist(b) - dist(a) : dist(a) - dist(b)));
          g.dir =
            Math.random() < 0.18
              ? (choices[Math.floor(Math.random() * choices.length)] ?? choices[0]!)
              : choices[0]!;
        });

        const gx = g.px + (g.x - g.px) * g.t;
        const gy = g.py + (g.y - g.py) * g.t;
        const pxp = p.px + (p.x - p.px) * p.t;
        const pyp = p.py + (p.y - p.py) * p.t;

        if (Math.hypot(gx - pxp, gy - pyp) < 0.62) {
          if (fright.current > 0) {
            arcadeAudio.playGhostEat();
            onGhostEaten(200);
            Object.assign(g, {
              x: g.home[0],
              y: g.home[1],
              px: g.home[0],
              py: g.home[1],
              t: 0,
              release: time.current + 2.2,
            });
          } else if (invuln.current <= 0) {
            lostLife = true;
            break;
          }
        }
      }

      if (lostLife) {
        resetPositions(true);
        fright.current = 0;
        lastReportedFright.current = 0;
        onPowerTimeChange(0);
        onLifeLost();
        return;
      }
    }

    // Visual updates
    const lx = p.px + (p.x - p.px) * p.t;
    const ly = p.py + (p.y - p.py) * p.t;
    const [wx, wz] = toWorld(lx, ly);

    if (pacRef.current) {
      pacRef.current.position.set(wx, 0.45 + Math.abs(Math.sin(tAll * 10)) * 0.04, wz);
      if (p.dir[0] !== 0 || p.dir[1] !== 0) {
        const targetRot = Math.atan2(-p.dir[1], p.dir[0]);
        const cur = pacRef.current.rotation.y;
        let diff = targetRot - cur;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        pacRef.current.rotation.y = cur + diff * (1 - Math.exp(-18 * dt));
      }
    }

    const blinkShield = invuln.current > 0 && Math.floor(tAll * 12) % 2 === 0;
    const pacColor = blinkShield ? "#fff4b8" : "#ffcf1f";
    pacTopMatRef.current?.color.set(pacColor);
    pacBotMatRef.current?.color.set(pacColor);

    const mouth = (Math.sin(tAll * 16) * 0.5 + 0.5) * 0.55 + 0.05;
    if (topJaw.current) topJaw.current.rotation.z = mouth;
    if (botJaw.current) botJaw.current.rotation.z = -mouth;

    ghosts.current.forEach((g, i) => {
      const grp = ghostRefs.current[i];
      if (!grp) return;
      const [gx, gz] = toWorld(g.px + (g.x - g.px) * g.t, g.py + (g.y - g.py) * g.t);
      grp.position.set(gx, 0.45 + Math.sin(tAll * 4 + i) * 0.06, gz);
      if (g.dir[0] !== 0 || g.dir[1] !== 0) {
        grp.rotation.y = Math.atan2(-g.dir[1], g.dir[0]) - Math.PI / 2 + Math.PI;
      }
      const mat = ghostBodyMats.current[i];
      if (mat) {
        const blink = fright.current > 0 && fright.current < 2.2 && Math.floor(tAll * 7) % 2 === 0;
        mat.color.set(fright.current > 0 ? (blink ? "#f5f7ff" : "#2d4eff") : g.color);
        mat.emissive.set(fright.current > 0 && !blink ? "#1024a8" : "#000000");
        mat.emissiveIntensity = fright.current > 0 && !blink ? 0.5 : 0;
      }
    });

    powerRefs.current.forEach((mesh, i) => {
      const coords = MAZE_POWERS[i];
      if (!mesh || !coords) return;
      mesh.visible = !eaten.current.has(`${coords[0]},${coords[1]}`);
      mesh.scale.setScalar(1 + Math.sin(tAll * 5 + i) * 0.16);
    });

    const followScale = computeCameraTarget(wx, wz);
    const lerpFactor = 1 - Math.exp(-3.5 * dt);
    camera.position.lerp(targetCamPos, lerpFactor);
    camera.lookAt(wx * followScale * 1.15, 0, wz * followScale * 1.15);
  });

  return (
    <>
      <Floor />
      <Walls />
      <instancedMesh ref={pelletMesh} args={[undefined, undefined, MAZE_PELLETS.length]} castShadow>
        <sphereGeometry args={[0.1, 12, 12]} />
        <meshStandardMaterial
          color="#ffe9c4"
          emissive="#ffcc77"
          emissiveIntensity={0.65}
          roughness={0.3}
        />
      </instancedMesh>

      {MAZE_POWERS.map(([x, y], i) => {
        const [wx, wz] = toWorld(x, y);
        return (
          <mesh
            key={`${x}-${y}`}
            ref={(el) => {
              powerRefs.current[i] = el;
            }}
            position={[wx, 0.4, wz]}
            castShadow
          >
            <sphereGeometry args={[0.26, 24, 24]} />
            <meshPhysicalMaterial
              color="#fff1d6"
              emissive="#ffb347"
              emissiveIntensity={1.25}
              clearcoat={1}
            />
          </mesh>
        );
      })}

      <group ref={pacRef}>
        <mesh ref={topJaw} castShadow>
          <sphereGeometry args={[0.42, 32, 20, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshPhysicalMaterial
            ref={pacTopMatRef}
            color="#ffcf1f"
            roughness={0.22}
            clearcoat={1}
            side={THREE.DoubleSide}
          />
          <mesh position={[0.18, 0.24, 0.2]}>
            <sphereGeometry args={[0.07, 12, 12]} />
            <meshStandardMaterial color="#111" roughness={0.1} />
          </mesh>
          <mesh position={[0.18, 0.24, -0.2]}>
            <sphereGeometry args={[0.07, 12, 12]} />
            <meshStandardMaterial color="#111" roughness={0.1} />
          </mesh>
        </mesh>
        <mesh ref={botJaw} castShadow rotation-x={Math.PI}>
          <sphereGeometry args={[0.42, 32, 20, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshPhysicalMaterial
            ref={pacBotMatRef}
            color="#ffcf1f"
            roughness={0.22}
            clearcoat={1}
            side={THREE.DoubleSide}
          />
        </mesh>
        <mesh rotation-x={Math.PI / 2}>
          <circleGeometry args={[0.41, 32]} />
          <meshStandardMaterial color="#8a1d1d" side={THREE.DoubleSide} />
        </mesh>
      </group>

      {MAZE_GHOST_HOMES.map((_home, i) => {
        const baseColor = GHOST_COLORS[i % GHOST_COLORS.length] ?? "#e8433a";
        return (
          <group
            key={i}
            ref={(el) => {
              ghostRefs.current[i] = el;
            }}
          >
            <mesh castShadow>
              <capsuleGeometry args={[0.36, 0.3, 6, 18]} />
              <meshPhysicalMaterial
                ref={(el) => {
                  ghostBodyMats.current[i] = el;
                }}
                color={baseColor}
                roughness={0.18}
                clearcoat={1}
                clearcoatRoughness={0.1}
                opacity={0.94}
                transparent
              />
            </mesh>
            {[-0.14, 0.14].map((ex) => (
              <group key={ex} position={[ex, 0.15, -0.3]}>
                <mesh>
                  <sphereGeometry args={[0.11, 12, 12]} />
                  <meshStandardMaterial color="#fff" />
                </mesh>
                <mesh position={[0, 0, -0.08]}>
                  <sphereGeometry args={[0.055, 10, 10]} />
                  <meshStandardMaterial color="#1b2a8a" />
                </mesh>
              </group>
            ))}
          </group>
        );
      })}
    </>
  );
}

export function Game() {
  const [phase, setPhase] = useState<Phase>("ready");
  const [systemPaused, setSystemPaused] = useState(false);
  const [isInitializing, setIsInitializing] = useState(true);
  const [webglLost, setWebglLost] = useState(false);
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(3);
  const [level, setLevel] = useState(1);
  const [best, setBest] = useState(0);
  const [highestLevel, setHighestLevel] = useState(1);
  const [totalPellets, setTotalPellets] = useState(0);
  const [difficulty, setDifficulty] = useState<Difficulty>("normal");
  const [powerLeft, setPowerLeft] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [reviveSignal, setReviveSignal] = useState(0);
  const [initialPowerSurge, setInitialPowerSurge] = useState(false);
  const [usedRevive, setUsedRevive] = useState(false);
  const [adBusy, setAdBusy] = useState(false);
  const [adMessage, setAdMessage] = useState<string | null>(null);
  const [strings, setStrings] = useState<Strings>(() => getStrings("en"));
  const [coachOpen, setCoachOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [tip, setTip] = useState<string | null>(null);
  const [inPlayables] = useState(() => playables.isInPlayablesEnv());

  const input = useRef<Dir | null>(null);
  const boardRef = useRef<(() => BoardSnapshot) | null>(null);
  const scoreRef = useRef(0);
  const livesRef = useRef(3);
  const levelRef = useRef(1);
  const bestRef = useRef(0);
  const highestLevelRef = useRef(1);
  const totalPelletsRef = useRef(0);
  const difficultyRef = useRef<Difficulty>("normal");
  const phaseRef = useRef<Phase>("ready");
  const wasPlayingBeforeCoachRef = useRef(false);
  const dataLoadedRef = useRef(false);
  const canvasRenderedRef = useRef(false);
  const gameReadyFiredRef = useRef(false);
  const lastProgressSyncRef = useRef(0);

  phaseRef.current = phase;
  scoreRef.current = score;
  livesRef.current = lives;
  levelRef.current = level;
  bestRef.current = best;
  highestLevelRef.current = highestLevel;
  totalPelletsRef.current = totalPellets;
  difficultyRef.current = difficulty;

  const buildSaveSnapshot = useCallback(
    (overrides?: Partial<SaveData>): SaveData => ({
      version: 1,
      bestScore: overrides?.bestScore ?? bestRef.current,
      highestLevel: overrides?.highestLevel ?? highestLevelRef.current,
      difficulty: overrides?.difficulty ?? difficultyRef.current,
      totalPellets: overrides?.totalPellets ?? totalPelletsRef.current,
    }),
    [],
  );

  const tryFinalizeReady = useCallback(() => {
    if (gameReadyFiredRef.current) return;
    if (dataLoadedRef.current && canvasRenderedRef.current) {
      gameReadyFiredRef.current = true;
      setIsInitializing(false);
      // Defer one animation frame so loading overlay is dismissed when gameReady fires
      window.requestAnimationFrame(() => {
        playables.gameReady();
      });
    }
  }, []);

  const handleFirstRendered = useCallback(() => {
    canvasRenderedRef.current = true;
    tryFinalizeReady();
  }, [tryFinalizeReady]);

  // Boot Playables SDK: firstFrameReady -> loadData -> getLanguage -> audio -> pause/resume
  useEffect(() => {
    let active = true;

    // 1. Signal firstFrameReady right as splash/loading frame paints (before gameReady).
    const rafId = window.requestAnimationFrame(() => {
      playables.firstFrameReady();
    });

    // 2. Sync audio state from YouTube Playables settings.
    arcadeAudio.setEnabled(playables.isAudioEnabled());
    const unsubAudio = playables.onAudioEnabledChange((enabled) => {
      arcadeAudio.setEnabled(enabled);
    });

    // 3. Subscribe strictly to Playables pause/resume (never Web Page Visibility API).
    const unsubPause = playables.onPause(() => {
      arcadeAudio.setPaused(true);
      setSystemPaused(true);
      if (dataLoadedRef.current) {
        void playables.saveData(buildSaveSnapshot());
      }
    });
    const unsubResume = playables.onResume(() => {
      setSystemPaused(false);
      arcadeAudio.setPaused(false);
    });

    // 4. Load cloud save (must resolve before any saveData call).
    void playables.loadData().then((saved) => {
      if (!active) return;
      setBest(saved.bestScore);
      bestRef.current = saved.bestScore;
      setHighestLevel(saved.highestLevel);
      highestLevelRef.current = saved.highestLevel;
      setDifficulty(saved.difficulty);
      difficultyRef.current = saved.difficulty;
      setTotalPellets(saved.totalPellets);
      totalPelletsRef.current = saved.totalPellets;
      dataLoadedRef.current = true;
      tryFinalizeReady();
    });

    // 5. Load user locale exclusively from ytgame.system.getLanguage().
    void playables.getLanguage().then((tag) => {
      if (!active) return;
      setStrings(getStrings(tag));
    });

    // Safety fallback in case WebGL software renderer takes longer to emit first frame
    const readyFallbackTimer = window.setTimeout(() => {
      if (!active) return;
      if (!canvasRenderedRef.current && dataLoadedRef.current) {
        canvasRenderedRef.current = true;
        tryFinalizeReady();
      }
    }, 3500);

    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(readyFallbackTimer);
      unsubAudio();
      unsubPause();
      unsubResume();
    };
  }, [buildSaveSnapshot, tryFinalizeReady]);

  const applyScoreDelta = useCallback(
    (points: number, isPellet: boolean, immediateSync = false) => {
      const nextScore = scoreRef.current + points;
      scoreRef.current = nextScore;
      setScore(nextScore);

      let nextTotal = totalPelletsRef.current;
      if (isPellet) {
        nextTotal += 1;
        totalPelletsRef.current = nextTotal;
        setTotalPellets(nextTotal);
      }

      if (nextScore > bestRef.current) {
        bestRef.current = nextScore;
        setBest(nextScore);
        const now = Date.now();
        if (immediateSync || now - lastProgressSyncRef.current >= 1500) {
          lastProgressSyncRef.current = now;
          void playables.sendScore(nextScore);
          if (dataLoadedRef.current) {
            void playables.saveData(
              buildSaveSnapshot({ bestScore: nextScore, totalPellets: nextTotal }),
            );
          }
        }
      }
    },
    [buildSaveSnapshot],
  );

  const handlePelletEaten = useCallback(
    (points: number) => {
      applyScoreDelta(points, true, points >= 50);
    },
    [applyScoreDelta],
  );

  const handleGhostEaten = useCallback(
    (points: number) => {
      applyScoreDelta(points, false, true);
    },
    [applyScoreDelta],
  );

  const handleLifeLost = useCallback(() => {
    const nextLives = livesRef.current - 1;
    livesRef.current = nextLives;
    setLives(nextLives);
    if (nextLives <= 0) {
      arcadeAudio.playGameOver();
      setPhase("over");
      setAdMessage(null);
      void playables.sendScore(bestRef.current);
      void playables.saveData(buildSaveSnapshot());
    } else {
      arcadeAudio.playLoseLife();
    }
  }, [buildSaveSnapshot]);

  const handleLevelClear = useCallback(() => {
    const bonus = STAGE_BONUS_BASE * levelRef.current;
    const nextScore = scoreRef.current + bonus;
    const nextHighest = Math.max(highestLevelRef.current, levelRef.current + 1);
    scoreRef.current = nextScore;
    setScore(nextScore);
    highestLevelRef.current = nextHighest;
    setHighestLevel(nextHighest);
    if (nextScore > bestRef.current) {
      bestRef.current = nextScore;
      setBest(nextScore);
      void playables.sendScore(nextScore);
    }
    arcadeAudio.playLevelWin();
    setInitialPowerSurge(false);
    setAdMessage(null);
    setPhase("won");
    void playables.saveData(
      buildSaveSnapshot({
        bestScore: Math.max(bestRef.current, nextScore),
        highestLevel: nextHighest,
      }),
    );
  }, [buildSaveSnapshot]);

  const startNewGame = useCallback(
    async (withInterstitial: boolean) => {
      arcadeAudio.unlock();
      arcadeAudio.playStart();
      if (withInterstitial && playables.isInPlayablesEnv()) {
        setAdBusy(true);
        await playables.requestInterstitialAd();
        setAdBusy(false);
      }
      setCoachOpen(false);
      setTip(null);
      setAdMessage(null);
      setInitialPowerSurge(false);
      setUsedRevive(false);
      setScore(0);
      scoreRef.current = 0;
      setLives(3);
      livesRef.current = 3;
      setLevel(1);
      levelRef.current = 1;
      input.current = null;
      setResetSignal((n) => n + 1);
      setPhase("playing");
    },
    [],
  );

  const advanceNextLevel = useCallback(
    async (startWithPower: boolean) => {
      arcadeAudio.unlock();
      arcadeAudio.playStart();
      if (!startWithPower && playables.isInPlayablesEnv()) {
        setAdBusy(true);
        await playables.requestInterstitialAd();
        setAdBusy(false);
      }
      const nextLvl = levelRef.current + 1;
      setLevel(nextLvl);
      levelRef.current = nextLvl;
      setCoachOpen(false);
      setAdMessage(null);
      setInitialPowerSurge(startWithPower);
      setLives((l) => {
        const healed = Math.min(4, Math.max(l, 2));
        livesRef.current = healed;
        return healed;
      });
      input.current = null;
      setResetSignal((n) => n + 1);
      setPhase("playing");
    },
    [],
  );

  const handleRewardExtraLife = useCallback(async () => {
    if (adBusy || usedRevive) return;
    arcadeAudio.unlock();
    setAdBusy(true);
    setAdMessage(null);
    const earned = await playables.requestRewardedAd(REWARD_IDS.EXTRA_LIFE);
    setAdBusy(false);
    if (earned) {
      setUsedRevive(true);
      livesRef.current = 1;
      setLives(1);
      setReviveSignal((n) => n + 1);
      setPhase("playing");
      arcadeAudio.playPowerOrb();
    } else {
      setAdMessage(strings.adNotCompleted);
    }
  }, [adBusy, usedRevive, strings.adNotCompleted]);

  const handleRewardPowerSurge = useCallback(async () => {
    if (adBusy) return;
    arcadeAudio.unlock();
    setAdBusy(true);
    setAdMessage(null);
    const earned = await playables.requestRewardedAd(REWARD_IDS.POWER_SURGE);
    setAdBusy(false);
    if (earned) {
      void advanceNextLevel(true);
    } else {
      setAdMessage(strings.adNotCompleted);
    }
  }, [adBusy, advanceNextLevel, strings.adNotCompleted]);

  const handleDifficultyChange = useCallback(
    (d: Difficulty) => {
      arcadeAudio.unlock();
      arcadeAudio.playClick();
      setDifficulty(d);
      difficultyRef.current = d;
      void playables.saveData(buildSaveSnapshot({ difficulty: d }));
    },
    [buildSaveSnapshot],
  );

  const openCoach = useCallback(() => {
    arcadeAudio.unlock();
    arcadeAudio.playClick();
    wasPlayingBeforeCoachRef.current = phaseRef.current === "playing";
    if (phaseRef.current === "playing") {
      setPhase("paused");
    }
    setCoachOpen(true);
    const snap = boardRef.current?.();
    if (snap) {
      setTip(computeMazeTip(snap, "", strings));
    }
  }, [strings]);

  const closeCoach = useCallback(() => {
    arcadeAudio.playClick();
    setCoachOpen(false);
    if (wasPlayingBeforeCoachRef.current && phaseRef.current === "paused") {
      setPhase("playing");
    }
  }, []);

  const askCoachTip = useCallback(() => {
    arcadeAudio.unlock();
    arcadeAudio.playClick();
    const snap = boardRef.current?.();
    if (!snap) return;
    setTip(computeMazeTip(snap, question, strings));
  }, [question, strings]);

  // Keyboard & swipe input controls (never call preventDefault() on Escape!)
  useEffect(() => {
    const dirMap: Record<string, Dir> = {
      ArrowLeft: [-1, 0],
      a: [-1, 0],
      A: [-1, 0],
      ArrowRight: [1, 0],
      d: [1, 0],
      D: [1, 0],
      ArrowUp: [0, -1],
      w: [0, -1],
      W: [0, -1],
      ArrowDown: [0, 1],
      s: [0, 1],
      S: [0, 1],
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (systemPaused) return;

      if (e.key === "Escape") {
        // Must NOT call preventDefault() on Esc per YouTube Playables certification rules
        if (coachOpen) {
          closeCoach();
        } else {
          setPhase((ph) => (ph === "playing" ? "paused" : ph === "paused" ? "playing" : ph));
        }
        return;
      }

      if (e.key === "p" || e.key === "P") {
        if (!coachOpen) {
          setPhase((ph) => (ph === "playing" ? "paused" : ph === "paused" ? "playing" : ph));
        }
        return;
      }

      const d = dirMap[e.key];
      if (d && !coachOpen) {
        arcadeAudio.unlock();
        input.current = d;
        e.preventDefault();
      }
    };

    let sx = 0;
    let sy = 0;
    const onTouchStart = (e: TouchEvent) => {
      if (systemPaused) return;
      const touch = e.touches[0];
      if (!touch) return;
      arcadeAudio.unlock();
      sx = touch.clientX;
      sy = touch.clientY;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (systemPaused) return;
      const touch = e.touches[0];
      if (!touch) return;
      const dx = touch.clientX - sx;
      const dy = touch.clientY - sy;
      if (Math.hypot(dx, dy) > 22) {
        input.current =
          Math.abs(dx) > Math.abs(dy) ? [Math.sign(dx), 0] : [0, Math.sign(dy)];
        sx = touch.clientX;
        sy = touch.clientY;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
    };
  }, [systemPaused, coachOpen, closeCoach]);

  const pressDir = (d: Dir) => () => {
    if (systemPaused) return;
    arcadeAudio.unlock();
    input.current = d;
  };

  const ghostSpeed = DIFFICULTY[difficulty] + Math.min(2.0, (level - 1) * 0.28);
  const stageBonus = STAGE_BONUS_BASE * level;

  return (
    <div className="fixed inset-0 overflow-hidden game-bg touch-none select-none">
      <Canvas
        shadows
        dpr={[1, 2]}
        frameloop={systemPaused ? "never" : "always"}
        camera={{ position: [0, 22, 14], fov: 48 }}
        gl={{ antialias: true, powerPreference: "high-performance", toneMapping: THREE.ACESFilmicToneMapping }}
        onCreated={({ gl }) => {
          const dom = gl.domElement;
          const onLost = (ev: Event) => {
            ev.preventDefault();
            setWebglLost(true);
            playables.logWarning();
          };
          const onRestored = () => {
            setWebglLost(false);
          };
          dom.addEventListener("webglcontextlost", onLost);
          dom.addEventListener("webglcontextrestored", onRestored);
        }}
      >
        <color attach="background" args={["#0d1120"]} />
        <fog attach="fog" args={["#0d1120", 55, 135]} />
        <ambientLight intensity={0.5} />
        <directionalLight
          position={[8, 18, 10]}
          intensity={2.2}
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
          shadow-camera-left={-14}
          shadow-camera-right={14}
          shadow-camera-top={14}
          shadow-camera-bottom={-14}
        />
        <pointLight position={[0, 7, 0]} intensity={18} color="#ffb070" distance={24} />
        <Environment resolution={128}>
          <Lightformer intensity={2} position={[0, 8, 0]} rotation-x={Math.PI / 2} scale={[20, 20, 1]} />
          <Lightformer intensity={1.4} color="#ffb080" position={[-8, 2, 0]} rotation-y={Math.PI / 2} scale={[20, 2, 1]} />
          <Lightformer intensity={1.4} color="#80c0ff" position={[8, 2, 0]} rotation-y={-Math.PI / 2} scale={[20, 2, 1]} />
        </Environment>
        <GameWorld
          phase={phase}
          systemPaused={systemPaused}
          resetSignal={resetSignal}
          reviveSignal={reviveSignal}
          initialPowerSurge={initialPowerSurge}
          ghostSpeed={ghostSpeed}
          input={input}
          boardRef={boardRef}
          onPelletEaten={handlePelletEaten}
          onGhostEaten={handleGhostEaten}
          onLifeLost={handleLifeLost}
          onLevelClear={handleLevelClear}
          onPowerTimeChange={setPowerLeft}
          onFirstRendered={handleFirstRendered}
        />
        <ContactShadows position={[0, 0.01, 0]} opacity={0.45} scale={30} blur={2} far={2} frames={1} />
      </Canvas>

      {/* Top HUD */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-10 flex flex-wrap items-start justify-between gap-2 p-3 sm:p-4 md:p-5">
        <div className="flex items-center gap-2">
          <div className="hud-chip">
            <span className="hud-label">{strings.score}</span>
            <span className="hud-value">{score}</span>
          </div>
          <div className="hud-chip">
            <span className="hud-label">{strings.level}</span>
            <span className="hud-value">{level}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {powerLeft > 0 && phase === "playing" && (
            <div className="hud-chip power-chip">
              <span className="hud-label">{strings.powerActive}</span>
              <span className="hud-value">{powerLeft}s</span>
            </div>
          )}
          <div className="hud-chip">
            <span className="hud-label">{strings.lives}</span>
            <span className="hud-value lives-dots">{"●".repeat(Math.max(lives, 0)) || "—"}</span>
          </div>
          <div className="hud-chip">
            <span className="hud-label">{strings.best}</span>
            <span className="hud-value">{best}</span>
          </div>
        </div>
      </div>

      {/* Action buttons during gameplay */}
      {(phase === "playing" || phase === "paused") && !isInitializing && !systemPaused && (
        <div className="pointer-events-none fixed inset-x-0 top-[4.5rem] z-30 flex justify-center gap-2 sm:top-4">
          <button
            className="ctrl-btn"
            onClick={() => {
              arcadeAudio.unlock();
              arcadeAudio.playClick();
              setPhase(phase === "playing" ? "paused" : "playing");
            }}
          >
            {phase === "playing" ? strings.pause : strings.resume}
          </button>
          <button className="ctrl-btn" disabled={adBusy} onClick={() => void startNewGame(false)}>
            {strings.restart}
          </button>
          <button className="ctrl-btn" onClick={openCoach}>
            {strings.coach}
          </button>
        </div>
      )}

      {/* Initial loading splash (visible strictly before gameReady is called) */}
      {isInitializing && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center overlay-bg p-6 text-center">
          <h1 className="title-text">{strings.title}</h1>
          <div className="loading-bar mt-6">
            <div className="loading-bar-fill" />
          </div>
          <p className="mt-4 text-sm text-muted-foreground">{strings.loading}</p>
        </div>
      )}

      {/* WebGL context lost overlay */}
      {webglLost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overlay-bg p-6 text-center">
          <div className="max-w-sm">
            <h2 className="text-2xl font-extrabold text-gold">{strings.webglLost}</h2>
            <p className="mt-3 text-sm text-muted-foreground">{strings.reloadHint}</p>
            <button className="play-btn mt-6" onClick={() => window.location.reload()}>
              {strings.restart}
            </button>
          </div>
        </div>
      )}

      {/* Manual Pause overlay */}
      {phase === "paused" && !coachOpen && !isInitializing && (
        <div className="fixed inset-0 z-20 flex items-center justify-center overlay-bg p-6">
          <div className="text-center">
            <h1 className="title-text">{strings.pausedTitle}</h1>
            <button
              className="play-btn mt-8"
              onClick={() => {
                arcadeAudio.unlock();
                arcadeAudio.playClick();
                setPhase("playing");
              }}
            >
              {strings.resume}
            </button>
            <p className="mt-6 text-sm text-muted-foreground">{strings.pausedHint}</p>
          </div>
        </div>
      )}

      {/* Offline Client-Side Maze Coach */}
      {coachOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center overlay-bg p-4 sm:p-6">
          <div className="coach-panel w-full max-w-md">
            <h2 className="text-xl font-extrabold text-gold">{strings.coachTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{strings.coachDesc}</p>
            <textarea
              className="coach-input mt-4"
              rows={2}
              maxLength={240}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") e.stopPropagation();
              }}
              placeholder={strings.coachPlaceholder}
            />
            <button className="play-btn mt-3 w-full" onClick={askCoachTip}>
              {strings.coachAction}
            </button>
            {tip && <p className="coach-tip mt-4">{tip}</p>}
            <button className="ctrl-btn mt-4 w-full" onClick={closeCoach}>
              {strings.backToGame}
            </button>
          </div>
        </div>
      )}

      {/* Touch D-Pad (shown on touch/coarse-pointer devices or narrow portrait phones) */}
      {phase === "playing" && !isInitializing && !systemPaused && (
        <div className="dpad-wrap fixed bottom-5 left-1/2 z-20 -translate-x-1/2">
          <div className="grid grid-cols-3 gap-2">
            <span />
            <button aria-label="Up" className="pad-btn" onPointerDown={pressDir([0, -1])}>
              <svg viewBox="0 0 24 24" className="h-6 w-6 fill-current" aria-hidden="true">
                <path d="M12 6l8 12H4z" />
              </svg>
            </button>
            <span />
            <button aria-label="Left" className="pad-btn" onPointerDown={pressDir([-1, 0])}>
              <svg viewBox="0 0 24 24" className="h-6 w-6 fill-current" aria-hidden="true">
                <path d="M6 12l12-8v16z" />
              </svg>
            </button>
            <span />
            <button aria-label="Right" className="pad-btn" onPointerDown={pressDir([1, 0])}>
              <svg viewBox="0 0 24 24" className="h-6 w-6 fill-current" aria-hidden="true">
                <path d="M18 12L6 20V4z" />
              </svg>
            </button>
            <span />
            <button aria-label="Down" className="pad-btn" onPointerDown={pressDir([0, 1])}>
              <svg viewBox="0 0 24 24" className="h-6 w-6 fill-current" aria-hidden="true">
                <path d="M12 18L4 6h16z" />
              </svg>
            </button>
            <span />
          </div>
        </div>
      )}

      {/* Main menu / Game Over / Level Clear overlays */}
      {!isInitializing && (phase === "ready" || phase === "over" || phase === "won") && (
        <div className="fixed inset-0 z-20 flex items-center justify-center overlay-bg p-4 sm:p-6">
          <div className="max-w-xl text-center">
            <h1 className="title-text">
              {phase === "over"
                ? strings.gameOverTitle
                : phase === "won"
                  ? strings.levelClearTitle
                  : strings.title}
            </h1>
            <p className="mt-3 text-sm text-muted-foreground sm:text-base">
              {phase === "ready"
                ? strings.tagline
                : phase === "won"
                  ? `${strings.stageBonus}: +${stageBonus} · ${strings.score}: ${score}`
                  : `${strings.finalScore}: ${score}`}
            </p>

            {phase === "ready" && (
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {(Object.keys(DIFFICULTY) as Difficulty[]).map((d) => (
                  <button
                    key={d}
                    className="ctrl-btn capitalize"
                    data-active={difficulty === d}
                    onClick={() => handleDifficultyChange(d)}
                  >
                    {strings[d]}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-6 flex flex-col items-center gap-3">
              {phase === "won" ? (
                <>
                  <button
                    className="play-btn"
                    disabled={adBusy}
                    onClick={() => void advanceNextLevel(false)}
                  >
                    {strings.nextLevel}
                  </button>
                  {inPlayables && (
                    <button
                      className="reward-btn"
                      disabled={adBusy}
                      onClick={() => void handleRewardPowerSurge()}
                    >
                      {strings.watchAdPowerSurge}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    className="play-btn"
                    disabled={adBusy}
                    onClick={() => void startNewGame(phase === "over")}
                  >
                    {phase === "ready" ? strings.play : strings.playAgain}
                  </button>
                  {phase === "over" && inPlayables && !usedRevive && (
                    <button
                      className="reward-btn"
                      disabled={adBusy}
                      onClick={() => void handleRewardExtraLife()}
                    >
                      {strings.watchAdExtraLife}
                    </button>
                  )}
                </>
              )}
            </div>

            {adMessage && <p className="mt-3 text-xs text-gold/90">{adMessage}</p>}

            <p className="mt-6 text-xs text-muted-foreground sm:text-sm">{strings.controlsHint}</p>
          </div>
        </div>
      )}
    </div>
  );
}
