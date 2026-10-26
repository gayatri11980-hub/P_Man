import { Canvas, useFrame } from "@react-three/fiber";
import { Environment, Lightformer, RoundedBox, ContactShadows } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useServerFn } from "@tanstack/react-start";
import { askCoach } from "./coach.functions";
import { MAZE, ROWS, COLS, isWall, toWorld } from "./maze";

type Dir = [number, number];
const DIRS: Dir[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const PLAYER_SPEED = 5.2;
export const DIFFICULTY = { easy: 3.0, normal: 4.2, hard: 5.4 } as const;
export type Difficulty = keyof typeof DIFFICULTY;
const FRIGHT_TIME = 7;
const GHOST_COLORS = ["#e8433a", "#f59ac0", "#3fc3d6", "#f2a03b"];

type Phase = "ready" | "playing" | "paused" | "over" | "won";
interface Ghost { x: number; y: number; dir: Dir; color: string; home: [number, number]; release: number }

function findChars(c: string) {
  const out: [number, number][] = [];
  MAZE.forEach((row, y) => [...row].forEach((ch, x) => ch === c && out.push([x, y])));
  return out;
}

const wallMat = new THREE.MeshPhysicalMaterial({ color: "#2c4a7a", roughness: 0.25, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.15 });

function Walls() {
  const walls = useMemo(() => findChars("#"), []);
  return (
    <group>
      {walls.map(([x, y]) => {
        const [wx, wz] = toWorld(x, y);
        return (
          <RoundedBox key={`${x}-${y}`} args={[1, 0.9, 1]} radius={0.12} smoothness={3} position={[wx, 0.45, wz]} material={wallMat} castShadow receiveShadow />
        );
      })}
    </group>
  );
}

function Floor() {
  const tex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const g = c.getContext("2d")!;
    g.fillStyle = "#1a1f2e"; g.fillRect(0, 0, 256, 256);
    g.strokeStyle = "#252c40"; g.lineWidth = 4; g.strokeRect(0, 0, 256, 256);
    for (let i = 0; i < 600; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.03})`; g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2); }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(COLS, ROWS); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    return t;
  }, []);
  return (
    <mesh rotation-x={-Math.PI / 2} receiveShadow position={[0, 0, 0]}>
      <planeGeometry args={[COLS + 6, ROWS + 6]} />
      <meshStandardMaterial map={tex} roughness={0.6} metalness={0.2} />
    </mesh>
  );
}

function GameWorld({ phase, setPhase, setScore, setLives, input, ghostSpeed, boardRef }: {
  ghostSpeed: number; boardRef: React.MutableRefObject<(() => { board: string; frightened: boolean }) | null>;
  phase: Phase; setPhase: (p: Phase) => void; setScore: (f: (s: number) => number) => void; setLives: (f: (l: number) => number) => void; input: React.MutableRefObject<Dir | null>;
}) {
  const start = useMemo(() => findChars("P")[0]!, []);
  const pellets = useMemo(() => findChars("."), []);
  const powers = useMemo(() => findChars("o"), []);
  const eaten = useRef<Set<string>>(new Set());
  const player = useRef({ x: start[0], y: start[1], dir: [0, 0] as Dir, next: [-1, 0] as Dir, px: start[0], py: start[1], t: 0 });
  const ghostsInit = () => findChars("G").map(([x, y], i) => ({ x, y, dir: [0, -1] as Dir, color: GHOST_COLORS[i % 4]!, home: [x, y] as [number, number], release: i * 2.5 }));
  const ghosts = useRef<(Ghost & { px: number; py: number; t: number })[]>(ghostsInit().map((g) => ({ ...g, px: g.x, py: g.y, t: 0 })));
  const fright = useRef(0);
  const time = useRef(0);
  const pacRef = useRef<THREE.Group>(null);
  const topJaw = useRef<THREE.Mesh>(null);
  const botJaw = useRef<THREE.Mesh>(null);
  const ghostRefs = useRef<(THREE.Group | null)[]>([]);
  const pelletMesh = useRef<THREE.InstancedMesh>(null);
  const powerRefs = useRef<(THREE.Mesh | null)[]>([]);

  boardRef.current = () => {
    const fr = fright.current > 0;
    const rows = MAZE.map((row, y) => [...row].map((ch, x): string => (ch === "." || ch === "o") && !eaten.current.has(`${x},${y}`) ? ch : ch === "#" ? "#" : " "));
    ghosts.current.forEach((g) => { const r = rows[g.y]; if (r) r[g.x] = fr ? "g" : "G"; });
    const pr = rows[player.current.y]; if (pr) pr[player.current.x] = "P";
    return { board: rows.map((r) => r.join("")).join("\n"), frightened: fr };
  };
  const resetPositions = () => {
    Object.assign(player.current, { x: start[0], y: start[1], px: start[0], py: start[1], t: 0, dir: [0, 0], next: [-1, 0] });
    ghosts.current = ghostsInit().map((g) => ({ ...g, px: g.x, py: g.y, t: 0 }));
    time.current = 0; fright.current = 0;
  };

  useEffect(() => {
    if (phase === "ready") { eaten.current.clear(); resetPositions(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  useEffect(() => {
    const m = pelletMesh.current; if (!m) return;
    const d = new THREE.Object3D();
    pellets.forEach(([x, y], i) => { const [wx, wz] = toWorld(x, y); d.position.set(wx, 0.35, wz); d.updateMatrix(); m.setMatrixAt(i, d.matrix); });
    m.instanceMatrix.needsUpdate = true;
  }, [pellets]);

  const step = (e: { x: number; y: number; dir: Dir; px: number; py: number; t: number }, speed: number, dt: number, choose: () => void) => {
    e.t += dt * speed;
    while (e.t >= 1) {
      e.t -= 1; e.px = e.x; e.py = e.y;
      choose();
      if (!isWall(e.x + e.dir[0], e.y + e.dir[1])) { e.x = (e.x + e.dir[0] + COLS) % COLS; e.y += e.dir[1]; if (Math.abs(e.x - e.px) > 1) e.px = e.x; }
      else e.dir = [0, 0];
    }
  };

  useFrame((state, raw) => {
    const dt = Math.min(raw, 0.05);
    const p = player.current;
    const tAll = state.clock.elapsedTime;
    if (phase === "playing") {
      time.current += dt;
      if (input.current) p.next = input.current;
      if (fright.current > 0) fright.current -= dt;
      step(p, PLAYER_SPEED, dt, () => {
        if (!isWall(p.x + p.next[0], p.y + p.next[1])) p.dir = p.next;
        const k = `${p.x},${p.y}`;
        if (!eaten.current.has(k)) {
          const ch = MAZE[p.y]![p.x];
          if (ch === ".") { eaten.current.add(k); setScore((s) => s + 10); const i = pellets.findIndex(([a, b]) => a === p.x && b === p.y); const m = pelletMesh.current; if (m && i >= 0) { const d = new THREE.Object3D(); d.scale.setScalar(0); d.updateMatrix(); m.setMatrixAt(i, d.matrix); m.instanceMatrix.needsUpdate = true; } }
          if (ch === "o") { eaten.current.add(k); setScore((s) => s + 50); fright.current = FRIGHT_TIME; ghosts.current.forEach((g) => (g.dir = [-g.dir[0], -g.dir[1]] as Dir)); }
          if (eaten.current.size >= pellets.length + powers.length) setPhase("won");
        }
      });
      // kick-start if stopped
      if (p.dir[0] === 0 && p.dir[1] === 0 && !isWall(p.x + p.next[0], p.y + p.next[1])) { p.dir = p.next; }

      ghosts.current.forEach((g) => {
        if (time.current < g.release) return;
        const sp = fright.current > 0 ? ghostSpeed * 0.55 : ghostSpeed;
        step(g, sp, dt, () => {
          const opts = DIRS.filter((d) => !isWall(g.x + d[0], g.y + d[1]) && !(d[0] === -g.dir[0] && d[1] === -g.dir[1] && (g.dir[0] || g.dir[1])));
          const choices = opts.length ? opts : DIRS.filter((d) => !isWall(g.x + d[0], g.y + d[1]));
          const dist = (d: Dir) => Math.hypot(g.x + d[0] - p.x, g.y + d[1] - p.y);
          choices.sort((a, b) => (fright.current > 0 ? dist(b) - dist(a) : dist(a) - dist(b)));
          g.dir = Math.random() < 0.2 ? choices[Math.floor(Math.random() * choices.length)]! : choices[0]!;
        });
        const gx = g.px + (g.x - g.px) * g.t, gy = g.py + (g.y - g.py) * g.t;
        const pxp = p.px + (p.x - p.px) * p.t, pyp = p.py + (p.y - p.py) * p.t;
        if (Math.hypot(gx - pxp, gy - pyp) < 0.6) {
          if (fright.current > 0) { setScore((s) => s + 200); Object.assign(g, { x: g.home[0], y: g.home[1], px: g.home[0], py: g.home[1], t: 0 }); g.release = time.current + 2; }
          else { setLives((l) => { const n = l - 1; if (n <= 0) setPhase("over"); return n; }); resetPositions(); }
        }
      });
    }
    // visuals
    const lx = p.px + (p.x - p.px) * p.t, ly = p.py + (p.y - p.py) * p.t;
    const [wx, wz] = toWorld(lx, ly);
    if (pacRef.current) {
      pacRef.current.position.set(wx, 0.45 + Math.abs(Math.sin(tAll * 10)) * 0.04, wz);
      if (p.dir[0] || p.dir[1]) { const target = Math.atan2(-p.dir[1], p.dir[0]); const cur = pacRef.current.rotation.y; let d = target - cur; d = Math.atan2(Math.sin(d), Math.cos(d)); pacRef.current.rotation.y = cur + d * (1 - Math.exp(-18 * dt)); }
    }
    const mouth = (Math.sin(tAll * 16) * 0.5 + 0.5) * 0.55 + 0.05;
    if (topJaw.current) topJaw.current.rotation.z = mouth;
    if (botJaw.current) botJaw.current.rotation.z = -mouth;
    ghosts.current.forEach((g, i) => {
      const r = ghostRefs.current[i]; if (!r) return;
      const [gx, gz] = toWorld(g.px + (g.x - g.px) * g.t, g.py + (g.y - g.py) * g.t);
      r.position.set(gx, 0.45 + Math.sin(tAll * 4 + i) * 0.06, gz);
      if (g.dir[0] || g.dir[1]) r.rotation.y = Math.atan2(-g.dir[1], g.dir[0]) - Math.PI / 2 + Math.PI;
      const body = r.children[0] as THREE.Mesh; const mat = body.material as THREE.MeshPhysicalMaterial;
      const blink = fright.current > 0 && fright.current < 2 && Math.floor(tAll * 6) % 2 === 0;
      mat.color.set(fright.current > 0 ? (blink ? "#f5f5f5" : "#2a3fd6") : g.color);
    });
    powerRefs.current.forEach((m, i) => {
      if (!m) return; const [x, y] = powers[i]!;
      m.visible = !eaten.current.has(`${x},${y}`);
      m.scale.setScalar(1 + Math.sin(tAll * 5) * 0.15);
    });
    // camera follow
    const cam = state.camera;
    const tgt = new THREE.Vector3(wx * 0.6, 17, wz * 0.6 + 10);
    cam.position.lerp(tgt, 1 - Math.exp(-3 * dt));
    cam.lookAt(wx * 0.7, 0, wz * 0.7);
  });

  return (
    <>
      <Floor />
      <Walls />
      <instancedMesh ref={pelletMesh} args={[undefined, undefined, pellets.length]} castShadow>
        <sphereGeometry args={[0.1, 16, 16]} />
        <meshStandardMaterial color="#ffe9c4" emissive="#ffcc77" emissiveIntensity={0.6} roughness={0.3} />
      </instancedMesh>
      {powers.map(([x, y], i) => {
        const [wx, wz] = toWorld(x, y);
        return (
          <mesh key={i} ref={(el) => { powerRefs.current[i] = el; }} position={[wx, 0.4, wz]} castShadow>
            <sphereGeometry args={[0.26, 32, 32]} />
            <meshPhysicalMaterial color="#fff1d6" emissive="#ffb347" emissiveIntensity={1.2} clearcoat={1} />
          </mesh>
        );
      })}
      <group ref={pacRef}>
        <mesh ref={topJaw} castShadow>
          <sphereGeometry args={[0.42, 48, 32, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshPhysicalMaterial color="#ffcf1f" roughness={0.25} clearcoat={1} side={THREE.DoubleSide} />
          <mesh position={[0.18, 0.24, 0.2]}><sphereGeometry args={[0.07, 16, 16]} /><meshStandardMaterial color="#111" roughness={0.1} /></mesh>
          <mesh position={[0.18, 0.24, -0.2]}><sphereGeometry args={[0.07, 16, 16]} /><meshStandardMaterial color="#111" roughness={0.1} /></mesh>
        </mesh>
        <mesh ref={botJaw} castShadow rotation-x={Math.PI}>
          <sphereGeometry args={[0.42, 48, 32, 0, Math.PI * 2, 0, Math.PI / 2]} />
          <meshPhysicalMaterial color="#ffcf1f" roughness={0.25} clearcoat={1} side={THREE.DoubleSide} />
        </mesh>
        <mesh rotation-x={Math.PI / 2}><circleGeometry args={[0.41, 48]} /><meshStandardMaterial color="#8a1d1d" side={THREE.DoubleSide} /></mesh>
      </group>
      {ghosts.current.map((g, i) => (
        <group key={i} ref={(el) => { ghostRefs.current[i] = el; }}>
          <mesh castShadow>
            <capsuleGeometry args={[0.36, 0.3, 8, 24]} />
            <meshPhysicalMaterial color={g.color} roughness={0.2} clearcoat={1} transmission={0.15} thickness={0.5} />
          </mesh>
          {[-0.14, 0.14].map((ex) => (
            <group key={ex} position={[ex, 0.15, -0.3]}>
              <mesh><sphereGeometry args={[0.11, 16, 16]} /><meshStandardMaterial color="#fff" /></mesh>
              <mesh position={[0, 0, -0.08]}><sphereGeometry args={[0.055, 12, 12]} /><meshStandardMaterial color="#1b2a8a" /></mesh>
            </group>
          ))}
        </group>
      ))}
    </>
  );
}

export function Game() {
  const [phase, setPhase] = useState<Phase>("ready");
  const [score, setScore] = useState(0);
  const [lives, setLives] = useState(3);
  const [best, setBest] = useState(0);
  const input = useRef<Dir | null>(null);
  const [difficulty, setDifficulty] = useState<Difficulty>("normal");
  const boardRef = useRef<(() => { board: string; frightened: boolean }) | null>(null);
  const [coachOpen, setCoachOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [tip, setTip] = useState<string | null>(null);
  const [coachErr, setCoachErr] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const coach = useServerFn(askCoach);
  const openCoach = () => { if (phase === "playing") setPhase("paused"); setCoachOpen(true); };
  const ask = async () => {
    const snap = boardRef.current?.(); if (!snap) return;
    setAsking(true); setTip(null); setCoachErr(null);
    try { const r = await coach({ data: { question, board: snap.board, difficulty, frightened: snap.frightened } }); setTip(r.tip || null); setCoachErr(r.error); }
    catch { setCoachErr("Coach couldn't answer right now."); }
    finally { setAsking(false); }
  };

  useEffect(() => { setBest(Number(localStorage.getItem("chomp-best") || 0)); }, []);
  useEffect(() => { if (score > best) { setBest(score); localStorage.setItem("chomp-best", String(score)); } }, [score, best]);

  const start = () => { setCoachOpen(false); setScore(0); setLives(3); input.current = null; setPhase("ready"); setTimeout(() => setPhase("playing"), 30); };

  useEffect(() => {
    const map: Record<string, Dir> = { ArrowLeft: [-1, 0], a: [-1, 0], ArrowRight: [1, 0], d: [1, 0], ArrowUp: [0, -1], w: [0, -1], ArrowDown: [0, 1], s: [0, 1] };
    const onKey = (e: KeyboardEvent) => { const d = map[e.key]; if (d) { input.current = d; e.preventDefault(); } };
    let sx = 0, sy = 0;
    const ts = (e: TouchEvent) => { sx = e.touches[0]!.clientX; sy = e.touches[0]!.clientY; };
    const tm = (e: TouchEvent) => {
      const dx = e.touches[0]!.clientX - sx, dy = e.touches[0]!.clientY - sy;
      if (Math.hypot(dx, dy) > 24) { input.current = Math.abs(dx) > Math.abs(dy) ? [Math.sign(dx), 0] : [0, Math.sign(dy)]; sx = e.touches[0]!.clientX; sy = e.touches[0]!.clientY; }
    };
    const onPause = (e: KeyboardEvent) => { if (e.key === "p" || e.key === "Escape") setPhase((ph) => (ph === "playing" ? "paused" : ph === "paused" ? "playing" : ph)); };
    window.addEventListener("keydown", onPause);
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", ts, { passive: true });
    window.addEventListener("touchmove", tm, { passive: true });
    return () => { window.removeEventListener("keydown", onPause); window.removeEventListener("keydown", onKey); window.removeEventListener("touchstart", ts); window.removeEventListener("touchmove", tm); };
  }, []);

  const press = (d: Dir) => () => { input.current = d; };

  return (
    <div className="fixed inset-0 game-bg touch-none select-none">
      <Canvas shadows dpr={[1, 2]} camera={{ position: [0, 20, 12], fov: 50 }} gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping }}>
        <color attach="background" args={["#0d1120"]} />
        <fog attach="fog" args={["#0d1120", 25, 55]} />
        <ambientLight intensity={0.35} />
        <directionalLight position={[8, 18, 10]} intensity={2.2} castShadow shadow-mapSize-width={2048} shadow-mapSize-height={2048}
          shadow-camera-left={-14} shadow-camera-right={14} shadow-camera-top={14} shadow-camera-bottom={-14} />
        <pointLight position={[0, 6, 0]} intensity={20} color="#ffb070" distance={20} />
        <Environment resolution={256}>
          <Lightformer intensity={2} position={[0, 8, 0]} rotation-x={Math.PI / 2} scale={[20, 20, 1]} />
          <Lightformer intensity={1.5} color="#ffb080" position={[-8, 2, 0]} rotation-y={Math.PI / 2} scale={[20, 2, 1]} />
          <Lightformer intensity={1.5} color="#80c0ff" position={[8, 2, 0]} rotation-y={-Math.PI / 2} scale={[20, 2, 1]} />
        </Environment>
        <GameWorld phase={phase} setPhase={setPhase} setScore={setScore} setLives={setLives} input={input} ghostSpeed={DIFFICULTY[difficulty]} boardRef={boardRef} />
        <ContactShadows position={[0, 0.01, 0]} opacity={0.5} scale={30} blur={2} far={2} />
      </Canvas>

      <div className="pointer-events-none fixed inset-x-0 top-0 flex items-center justify-between p-4 md:p-6">
        <div className="hud-chip"><span className="hud-label">Score</span><span className="hud-value">{score}</span></div>
        <div className="hud-chip"><span className="hud-label">Lives</span><span className="hud-value">{"●".repeat(Math.max(lives, 0))}</span></div>
        <div className="hud-chip"><span className="hud-label">Best</span><span className="hud-value">{best}</span></div>
      </div>

      {(phase === "playing" || phase === "paused") && (
        <div className="pointer-events-none fixed inset-x-0 top-24 z-30 flex justify-center gap-2 md:top-6">
          <button className="ctrl-btn" onClick={() => setPhase(phase === "playing" ? "paused" : "playing")}>{phase === "playing" ? "Pause" : "Resume"}</button>
          <button className="ctrl-btn" onClick={start}>Restart</button>
          <button className="ctrl-btn" onClick={openCoach}>Ask coach</button>
        </div>
      )}

      {phase === "paused" && !coachOpen && (
        <div className="fixed inset-0 z-20 flex items-center justify-center overlay-bg p-6">
          <div className="text-center">
            <h1 className="title-text">Paused</h1>
            <button className="play-btn mt-8" onClick={() => setPhase("playing")}>Resume</button>
            <p className="mt-6 text-sm text-muted-foreground">Press P or Esc to resume</p>
          </div>
        </div>
      )}

      {coachOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center overlay-bg p-6">
          <div className="coach-panel w-full max-w-md">
            <h2 className="text-xl font-extrabold text-gold">AI Coach</h2>
            <p className="mt-1 text-sm text-muted-foreground">The coach sees your current maze. Tell it what's bugging you.</p>
            <textarea className="coach-input mt-4" rows={3} maxLength={500} value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.stopPropagation()}
              placeholder="e.g. Red ghost is behind me, which way to the nearest orb?" />
            <button className="play-btn mt-3 w-full" disabled={asking} onClick={ask}>{asking ? "Thinking…" : "Get a tip"}</button>
            {tip && <p className="coach-tip mt-4">{tip}</p>}
            {coachErr && <p className="mt-4 text-sm text-destructive">{coachErr}</p>}
            <button className="ctrl-btn mt-4 w-full" onClick={() => { setCoachOpen(false); setPhase("playing"); }}>Back to game</button>
          </div>
        </div>
      )}

      {phase === "playing" && (
        <div className="fixed bottom-6 right-6 grid grid-cols-3 gap-2 md:hidden">
          <span /><button className="pad-btn" onPointerDown={press([0, -1])}>▲</button><span />
          <button className="pad-btn" onPointerDown={press([-1, 0])}>◀</button><span /><button className="pad-btn" onPointerDown={press([1, 0])}>▶</button>
          <span /><button className="pad-btn" onPointerDown={press([0, 1])}>▼</button><span />
        </div>
      )}

      {(phase === "ready" || phase === "over" || phase === "won") && (
        <div className="fixed inset-0 z-20 flex items-center justify-center overlay-bg p-6">
          <div className="text-center">
            <h1 className="title-text">{phase === "over" ? "Game Over" : phase === "won" ? "You Win!" : "CHOMP 3D"}</h1>
            <p className="mt-3 text-muted-foreground">
              {phase === "ready" ? "Eat every pellet. Grab a glowing orb to turn the tables on the ghosts." : `Final score: ${score}`}
            </p>
            <div className="mt-6 flex justify-center gap-2">
              {(Object.keys(DIFFICULTY) as Difficulty[]).map((d) => (
                <button key={d} className="ctrl-btn capitalize" data-active={difficulty === d} onClick={() => setDifficulty(d)}>{d}</button>
              ))}
            </div>
            <button className="play-btn mt-6" onClick={start}>{phase === "ready" ? "Play" : "Play again"}</button>
            <p className="mt-6 text-sm text-muted-foreground">Arrow keys / WASD · Swipe on phone</p>
          </div>
        </div>
      )}
    </div>
  );
}
